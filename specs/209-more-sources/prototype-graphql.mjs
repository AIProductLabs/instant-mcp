// Throwaway: needs graphql@16; <dir> holds gh.graphql and linear.graphql.
import fs from 'node:fs';import {buildSchema,parse,validate,typeFromAST,isInputObjectType,isNonNullType,isListType,isEnumType,getNamedType,isScalarType,introspectionFromSchema}from'graphql';
const D=process.argv[2];
const docs={gh:[`query IssueList($owner:String!,$name:String!,$first:Int=20,$states:[IssueState!]){repository(owner:$owner,name:$name){issues(first:$first,states:$states){nodes{number title}}}}`,`mutation AddComment($input:AddCommentInput!){addComment(input:$input){clientMutationId}}`],
linear:[`query Issues($filter:IssueFilter,$first:Int){issues(filter:$filter,first:$first){nodes{id title}}}`,`mutation Create($input:IssueCreateInput!){issueCreate(input:$input){success}}`]};
for(const n of ['gh','linear']){const sdl=fs.readFileSync(D+'/'+n+'.graphql','utf8');const t0=Date.now();const s=buildSchema(sdl);const t1=Date.now();
const intro=JSON.stringify(introspectionFromSchema(s)).length;
const q=Object.keys(s.getQueryType().getFields()).length,m=Object.keys(s.getMutationType().getFields()).length;
const ins=Object.values(s.getTypeMap()).filter(isInputObjectType);const rec=ins.filter(t=>{const seen=new Set(),st=[t];while(st.length){for(const f of Object.values(st.pop().getFields())){const x=getNamedType(f.type);if(x===t)return true;if(isInputObjectType(x)&&!seen.has(x)){seen.add(x);st.push(x)}}}return false});
console.log(n,{sdlBytes:sdl.length,introBytes:intro,buildMs:t1-t0,queries:q,mutations:m,inputs:ins.length,recursiveInputs:rec.length,recNames:rec.slice(0,6).map(String),scalars:Object.values(s.getTypeMap()).filter(isScalarType).length});
for(const d of docs[n]){const a=parse(d);console.log(a.definitions[0].name.value,validate(s,a).map(e=>e.message));}
console.log('bad',validate(s,parse('query X{nope}')).map(e=>e.message));
// field-args usage: mutations with recursive input
}
