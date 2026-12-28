import { load, index, operations, kid } from "./wsdl.mjs";
import { Model, ToSchema, Unsupported } from "./xsd.mjs";
const urls = {
 calculator:"http://www.dneonline.com/calculator.asmx?WSDL", country:"http://webservices.oorsprong.org/websamples.countryinfo/CountryInfoService.wso?WSDL",
 vies:"https://ec.europa.eu/taxation_customs/vies/checkVatService.wsdl", ebay:"https://developer.ebay.com/webservices/latest/ebaySvc.wsdl",
 paypal:"https://www.paypalobjects.com/wsdl/PayPalSvc.wsdl", netsuite:"https://webservices.netsuite.com/wsdl/v2023_1_0/netsuite.wsdl",
 workday:"https://community.workday.com/sites/default/files/file-hosting/productionapi/Human_Resources/v43.0/Human_Resources.wsdl",
 onvif:"https://www.onvif.org/ver10/device/wsdl/devicemgmt.wsdl", ndfd:"https://graphical.weather.gov/xml/DWMLgen/wsdl/ndfdXML.wsdl",
 bing:"https://campaign.api.bingads.microsoft.com/Api/Advertiser/CampaignManagement/v13/CampaignManagementService.svc?wsdl"};
const only = process.argv[2];
for (const [name, url] of Object.entries(urls)) { if (only && only !== name) continue;
  const t0 = performance.now(); const w = load(url); const t1 = performance.now(); const m = index(w), model = new Model(m);
  const ports = operations(w);
  const hosts = [...new Set([...w.files.keys()].map((k) => new URL(k.split("|")[0]).host))];
  console.log(`\n== ${name}: files ${w.files.size}, ${[...w.files.values()].reduce((a,b)=>a+b,0)} chars, hosts ${hosts}, read ${Math.round(t1-t0)} ms`);
  if (w.problems.length) console.log("  problems", w.problems);
  const c = {}; const cnt = (n) => { if (["choice","any","extension","anyAttribute","list","union","redefine","restriction","all","group"].includes(n.name)) c[n.name]=(c[n.name]??0)+1; if (n.attrs.abstract==="true") c["abstract "+n.name]=(c["abstract "+n.name]??0)+1; if(n.attrs.substitutionGroup) c.subst=(c.subst??0)+1; if(n.attrs.mixed==="true") c.mixed=(c.mixed??0)+1; if(n.attrs.nillable==="true") c.nillable=(c.nillable??0)+1; n.kids.forEach(cnt); }; w.schemas.forEach(cnt); console.log("  constructs", JSON.stringify(c));
  for (const p of ports) {
    if (!p.ops.length) { console.log("  port", p.name, p.version); continue; }
    const styles = {}, sizes = [], bad = {}, left = {}, hdr = {}; let rec = 0, twoParts = 0, choice = 0, derived = 0;
    for (const o of p.ops) {
      styles[`${o.style}/${o.use}`] = (styles[`${o.style}/${o.use}`] ?? 0) + 1;
      o.headers.forEach((h) => hdr[h?.replace(/^\{.*\}/, "")] = (hdr[h?.replace(/^\{.*\}/, "")] ?? 0) + 1);
      const part = o.input?.[0]; if (o.input?.length !== 1) twoParts++;
      if (!part?.element) { bad["no element part"] = (bad["no element part"] ?? 0) + 1; continue; }
      const ts = new ToSchema(model);
      try {
        const s = ts.type(model.elementRef(part.element).type);
        const bytes = JSON.stringify({ ...s, $defs: Object.fromEntries(ts.defs) }).length; sizes.push([bytes, o.name]);
        if (ts.uses.choice) choice++; if (ts.uses.hasDerived) derived++;
        for (const [k, v] of ts.left) left[k] = (left[k] ?? 0) + 1;
      } catch (e) { if (!(e instanceof Unsupported)) throw e; bad[e.message] = (bad[e.message] ?? 0) + 1; }
    }
    sizes.sort((a, b) => a[0] - b[0]);
    console.log(`  port ${p.name} SOAP ${p.version} ${p.address} ops ${p.ops.length}`, JSON.stringify(styles), "refused", JSON.stringify(bad), "ops with left-out", JSON.stringify(left));
    console.log(`    sizes median ${sizes[sizes.length >> 1]?.[0]} max ${sizes.at(-1)} over256K ${sizes.filter((s) => s[0] > 262144).length} over20K ${sizes.filter((s)=>s[0]>20000).length}; choice in ${choice}; derived in ${derived}; multi-part ${twoParts}; headers`, JSON.stringify(hdr));
  }
}
