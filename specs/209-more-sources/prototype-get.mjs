// Throwaway: downloads every Discovery document. node get.mjs <dir>/disc
import fs from 'node:fs';
const out=process.argv[2];
const d=await (await fetch('https://www.googleapis.com/discovery/v1/apis')).json();
fs.writeFileSync(out+'/_dir.json',JSON.stringify(d));
const items=d.items; let i=0; const fail=[];
await Promise.all(Array.from({length:12},async()=>{while(i<items.length){const a=items[i++];try{const r=await fetch(a.discoveryRestUrl,{signal:AbortSignal.timeout(30000)});const t=await r.text();if(!r.ok){fail.push([a.id,r.status]);continue}fs.writeFileSync(out+'/'+a.id.replace(/[^\w.-]/g,'_')+'.json',t)}catch(e){fail.push([a.id,String(e).slice(0,80)])}}}));
console.log(items.length,'listed; preferred',items.filter(x=>x.preferred).length,'fail',JSON.stringify(fail));
