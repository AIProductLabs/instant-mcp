// Throwaway: converts each to OpenAPI and loads it with a build in <dir>/dist. node conv.mjs <dir>
import fs from 'node:fs';
const S=process.argv[2];const {loadOpenApiBytes}=await import(S+'/dist/openapi/index.js');const {toolForOperation}=await import(S+'/dist/catalog/index.js');
const V=new Set(['get','put','post','delete','patch']);
const num=(s)=>{const o={};for(const[k,v]of Object.entries(s)){if(['id','required','annotations','repeated','location','enumDescriptions','enumDeprecated','readOnly','deprecated'].includes(k)&&!(k==='required'&&Array.isArray(v)))continue;
 if(k==='$ref')o.$ref='#/components/schemas/'+v;else if(k==='properties'){o.properties=Object.fromEntries(Object.entries(v).map(([n,x])=>[n,num(x)]))}else if(k==='items'||k==='additionalProperties')o[k]=num(v);
 else if(k==='type'&&v==='any'){}else if(k==='default'){o.default=s.type==='boolean'?v==='true':(s.type==='integer'||s.type==='number')?Number(v):v}
 else if(k==='minimum'||k==='maximum'){if(s.type!=='string')o[k]=Number(v)}else o[k]=v}return o};
export const t={docs:0,methods:0,loaded:0,flat:0,noFlat:0,wild:0,skips:{},tool:0,fail:[],warn:{},bigBody:0,reqRecursive:0};
for(const f of fs.readdirSync(S+'/disc').filter(f=>!f.startsWith('_'))){const d=JSON.parse(fs.readFileSync(S+'/disc/'+f));t.docs++;const paths={};let n=0,k=0;
 const walk=r=>{for(const m of Object.values(r.methods||{})){n++;let p=m.path;const ps=[];const src=m.parameters||{};const used=new Set();
  if(p.includes('{+')){if(!m.flatPath||m.flatPath.includes('{+')){t.noFlat++;}
   else{t.flat++;if([...p.matchAll(/\{\+([^}]+)\}/g)].some(x=>/\.\*|\/\]/.test(src[x[1]]?.pattern||'.*')))t.wild++;for(const x of p.matchAll(/\{\+?([^}]+)\}/g))used.add(x[1]);p=m.flatPath;for(const x of p.matchAll(/\{([^}]+)\}/g))ps.push({name:x[1],in:'path',required:true,schema:{type:'string'}})}}
  for(const[name,x]of Object.entries(src)){if(used.has(name))continue;const s=num(x);ps.push({name,in:x.location,required:x.location==='path'||!!x.required,description:x.description,schema:x.repeated?{type:'array',items:s}:s})}
  const base='/'+p.replace(/^\//,'');k++;const key=base+' '.repeat(0);const o={operationId:m.id,description:m.description,parameters:ps,responses:{200:{description:'ok'}}};
  if(m.request)o.requestBody={content:{'application/json':{schema:{$ref:'#/components/schemas/'+m.request.$ref}}}};
  (paths[key]??={});const verb=m.httpMethod.toLowerCase();if(paths[key][verb])t.dup=(t.dup||0)+1;else paths[key][verb]=o;
 }for(const x of Object.values(r.resources||{}))walk(x)};walk(d);t.methods+=n;
 const doc={openapi:'3.1.0',info:{title:d.title||d.name,version:d.version},paths,components:{schemas:Object.fromEntries(Object.entries(d.schemas||{}).map(([a,b])=>[a,num(b)]))}};
 try{const r=loadOpenApiBytes(Buffer.from(JSON.stringify(doc)),'json');t.loaded+=r.operations.length;for(const w of r.warnings){const g=w.code+': '+w.message.replace(/"[^"]*"/g,'"…"').replace(/^[A-Z]+ \S+/,'').replace(/\d+/g,'N').slice(0,90);t.warn[g]=(t.warn[g]||0)+1}
  for(const o of r.operations)if('tool'in toolForOperation(o))t.tool++;
  if(['calendar_v3','drive_v3','gmail_v1','sheets_v4','docs_v1','tasks_v1','people_v1'].includes(f.replace('.json','')))console.log(f,n,'->',r.operations.length, r.warnings.map(w=>w.message.slice(0,120)).slice(0,3));
 }catch(e){t.fail.push([f,n,e.message.slice(0,90)])}
}
t.failMethods=t.fail.reduce((a,b)=>a+b[1],0);console.log(JSON.stringify(t,null,1));
