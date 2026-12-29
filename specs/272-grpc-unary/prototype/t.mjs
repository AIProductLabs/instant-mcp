import {unary} from './h2.mjs'; import {readFileSync} from 'fs';
import {fromBinary,toBinary,fromJson,toJson,createFileRegistry} from '@bufbuild/protobuf'; import {FileDescriptorSetSchema} from '@bufbuild/protobuf/wkt';
const reg=createFileRegistry(fromBinary(FileDescriptorSetSchema,readFileSync('../shop.binpb')));
const m=reg.getService('shop.v1.OrderService').method; const enc=(d,j)=>Buffer.from(toBinary(d,fromJson(d,j,{registry:reg})));
const L=new URL('http://127.0.0.1:50551'),G='/shop.v1.OrderService/GetOrder';
const run=async(n,o)=>{const t=Date.now();try{const r=await unary({url:L,path:G,allowPrivate:true,...o});const d=o.out??m.getOrder.output;console.log(n,'->',{...r,body:r.status===0?JSON.stringify(toJson(d,fromBinary(d,r.body),{registry:reg})).slice(0,160):r.body.length},Date.now()-t+'ms')}catch(e){console.log(n,'-> REJECT',e.message??e,Date.now()-t+'ms')}};
const q=(mode,id='9007199254740993')=>enc(m.getOrder.input,{id,mode});
const ac=new AbortController();setTimeout(()=>ac.abort(),500);
await Promise.all([run('ok',{body:q(''),headers:{authorization:'Bearer x'}}),run('missing',{body:q('missing')}),run('slow',{body:q('slow'),timeoutMs:1000}),run('abort',{body:q('slow'),signal:ac.signal}),run('big',{body:q('big')}),run('bomb',{body:q('bomb')}),run('bigtrailer',{body:q('headers')}),
 run('unknown method',{body:q(''),path:'/shop.v1.OrderService/Nope'}),
 run('blocked literal',{body:q(''),allowPrivate:false}),run('blocked name',{body:q(''),allowPrivate:false,url:new URL('http://localhost:50551')}),
 run('blocked v6 mapped',{body:q(''),allowPrivate:false,url:new URL('http://[::ffff:127.0.0.1]:50551')}),
 run('public TLS grpcb.in',{body:Buffer.alloc(0),allowPrivate:false,url:new URL('https://grpcb.in:9001'),path:'/hello.HelloService/SayHello',out:reg.getMessage('google.protobuf.StringValue')}),
 run('public TLS google',{body:Buffer.alloc(0),allowPrivate:false,url:new URL('https://pubsub.googleapis.com'),path:'/google.pubsub.v1.Publisher/ListTopics'})]);
for(const j of [{id:'1',person:'a',companyId:2},{id:1.5},{id:'9223372036854775808'},{status:'NOPE'},{status:7},{nope:1},{weight:'NaN'},{any:{'@type':'type.googleapis.com/shop.v1.Order',id:'3'}},{createdAt:'yesterday'},{amounts:{a:'x'}}])
 {let r;try{r=JSON.stringify(toJson(m.createOrder.input,fromJson(m.createOrder.input,j,{registry:reg}),{registry:reg}))}catch(e){r='REJECT '+e.message}console.log(JSON.stringify(j),'=>',r)}
