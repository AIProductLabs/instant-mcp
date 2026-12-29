import http2 from 'node:http2'; import {lookup as dns} from 'node:dns'; import {isIP} from 'node:net';
import {isBlockedAddress} from '../../../dist/executor/address.js';
export function unary({url,path,headers={},body,timeoutMs=5000,max=1<<20,allowPrivate=false,maxHeader=65536,signal}){
 return new Promise((res,rej)=>{ let done=false,session; const t=setTimeout(()=>end(rej,'timeout'),timeoutMs);
  const end=(f,v)=>{if(done)return;done=true;clearTimeout(t);session?.destroy();f(v)};
  const host=url.hostname.replace(/^\[(.*)\]$/,'$1');
  if(isIP(host)&&!allowPrivate&&isBlockedAddress(host))return end(rej,'blocked-literal');
  const lookup=(h,o,cb)=>dns(h,{family:o.family??0,all:true},(e,a)=>{ if(e)return cb(e); if(!allowPrivate&&a.some(x=>isBlockedAddress(x.address)))return cb(new Error('blocked-lookup')); o.all?cb(null,a):cb(null,a[0].address,a[0].family)});
  session=http2.connect(url.origin,{lookup,settings:{enablePush:false,maxHeaderListSize:maxHeader},maxSessionMemory:10});
  session.on('error',e=>end(rej,e.code??e.message)); session.on('goaway',c=>c&&end(rej,'goaway '+c));
  signal?.addEventListener('abort',()=>end(rej,'cancelled'));
  const s=session.request({':method':'POST',':path':path,'content-type':'application/grpc+proto',te:'trailers','grpc-timeout':timeoutMs+'m',...headers});
  const f=Buffer.alloc(5); f.writeUInt32BE(body.length,1); s.end(Buffer.concat([f,body]));
  let h,tr,n=0; const c=[]; s.on('response',x=>{h=x}); s.on('trailers',x=>{tr=x});
  s.on('data',d=>{n+=d.length; if(n>max+5)return end(rej,'response-too-large after '+n+' bytes'); c.push(d)});
  s.on('error',e=>end(rej,e.code??e.message));
  s.on('close',()=>{ const b=Buffer.concat(c); const st=tr?.['grpc-status']??h?.['grpc-status'];
   if(st===undefined)return end(rej,'no grpc-status, http '+h?.[':status']+' rst '+s.rstCode);
   if(b.length&&b[0]&1)return end(rej,'compressed answer refused');
   end(res,{http:h[':status'],status:+st,trailersOnly:tr===undefined,message:decodeURIComponent((tr??h)['grpc-message']??''),body:b.subarray(5)})});
 })}
