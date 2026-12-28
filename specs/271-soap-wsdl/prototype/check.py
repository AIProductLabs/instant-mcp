import json,sys,os,re,copy
from urllib.parse import urljoin
import lxml.etree as E
XS='{http://www.w3.org/2001/XMLSchema}'
name=sys.argv[1]; d=json.load(open(f'out/{name}.json')); P=E.XMLParser(huge_tree=True,no_network=True,resolve_entities=False)
dir=f'out/{name}'; os.makedirs(dir,exist_ok=True); names={u:f'f{i}.xsd' for i,(u,_) in enumerate(d['files'])}; tops=[]
def fix(s,base):
    if name=='ebay':
        for a in list(s.iter(XS+'any')): a.getparent().remove(a)  # never sent; libxml2 calls it ambiguous
    for k in list(s):
        if k.tag in (XS+'import',XS+'include'):
            l=k.get('schemaLocation')
            if l: k.set('schemaLocation',names[urljoin(base,l)])
inline=[]
for u,f in d['files']:
    r=E.parse(f,P).getroot()
    if r.tag==XS+'schema': fix(r,u); open(f'{dir}/{names[u]}','wb').write(E.tostring(r)); tops.append((r.get('targetNamespace'),names[u]))
    else:
        for i,s in enumerate(r.iter(XS+'schema')): inline.append((s,u,f'inline{len(inline)}.xsd'))
nsf={}
for s,u,f in inline: nsf.setdefault(s.get('targetNamespace'),f)
for s,u,f in inline:
    s2=E.fromstring(E.tostring(s),P); fix(s2,u)
    for k in s2:
        if k.tag==XS+'import' and not k.get('schemaLocation') and k.get('namespace') in nsf: k.set('schemaLocation',nsf[k.get('namespace')])
    open(f'{dir}/{f}','wb').write(E.tostring(s2)); tops.insert(0,(s2.get('targetNamespace'),f))
seen=set(); drv='<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema">'
for ns,f in tops:
    if ns in seen or ns is None: continue
    seen.add(ns); drv+=f'<xs:import namespace="{ns}" schemaLocation="{f}"/>'
open(f'{dir}/driver.xsd','w').write(drv+'</xs:schema>')
try: S=E.XMLSchema(E.parse(f'{dir}/driver.xsd',P))
except Exception as e: print(name,'schema not compiled by libxml2:',str(e)[:200]); sys.exit()
ok=0; errs={}; badops=set()
for r in d['out']:
    if S.validate(E.fromstring(r['xml'].encode(),P)): ok+=1
    else:
        badops.add(r['op']); m=re.sub(r"\{[^}]*\}","",S.error_log[0].message)[:170]; k=re.sub(r"'[^']*'","'…'",m); errs.setdefault(k,[0,m]); errs[k][0]+=1
print(name,'envelopes',len(d['out']),'valid',ok,'ops with a failure',len(badops)); [print('   ',n,m) for n,m in sorted(errs.values(),reverse=True)[:6]]
