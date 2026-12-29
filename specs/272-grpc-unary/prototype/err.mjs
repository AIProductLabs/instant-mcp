import http2 from 'node:http2';
const why=await new Promise(r=>{const out=[];const s=http2.connect('http://localhost:50551',{lookup:(h,o,cb)=>cb(Object.assign(new Error('blocked'),{code:'BLOCKED'}))});s.on('error',e=>out.push('session '+e.code));const q=s.request({':method':'POST',':path':'/'});q.on('error',e=>out.push('stream '+e.code));q.end();setTimeout(()=>r(out),300)});console.log(why);
// redirects, refused compression, oversized frame length
const srv=http2.createServer();srv.on('stream',(s,h)=>{const p=h[':path'];s.on('error',()=>{});if(p==='/r'){s.respond({':status':307,location:'https://example.com/'});s.end()}else{s.respond({':status':200,'content-type':'application/grpc'},{waitForTrailers:true});s.on('wantTrailers',()=>s.sendTrailers({'grpc-status':'0'}));s.end(Buffer.concat([Buffer.from(p==='/z'?[1,0,0,0,2]:[0,255,255,255,255]),Buffer.from([1,2])]))}});
await new Promise(r=>srv.listen(50552,'127.0.0.1',r));const {unary}=await import('./h2.mjs');
for(const p of ['/r','/z','/len'])try{const r=await unary({url:new URL('http://127.0.0.1:50552'),allowPrivate:true,path:p,body:Buffer.alloc(0)});console.log(p,'accepted',r.status,r.body.length)}catch(e){console.log(p,'REJECT',e.message??e)}
process.exit()
