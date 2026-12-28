// What the hand-written format cannot say: lists of records, and optional records.
import { load, index, operations } from "./wsdl.mjs"; import { Model, ToSchema, Unsupported } from "./xsd.mjs";
const [, , name, url] = process.argv; const w = load(url), m = index(w), model = new Model(m);
let ops = 0, listRec = 0, optRec = 0, either = 0, choice = 0, abs = 0;
for (const o of operations(w).filter((p) => p.ops.length).slice(0, name === "paypal" ? 2 : 1).flatMap((p) => p.ops)) { const e = o.input[0]?.element; if (!e) continue; ops++; const ts = new ToSchema(model); let r; try { r = ts.type(model.elementRef(e).type); } catch (x) { if (!(x instanceof Unsupported)) throw x; abs++; continue; }
  let L = false, O = false, C = false; const obj = (s) => s?.$ref; const top = ts.defs.get(r.$ref?.slice(8)); for (const d of ts.defs.values()) { if (d.choices) C = true; for (const [k, v] of Object.entries(d.properties ?? {})) { if (v.type === "array" && obj(v.items)) L = true; if (obj(v) && !d.required?.includes(k)) O = true; } }
  if (L) listRec++; if (O) optRec++; if (L || O) either++; if (C) choice++; }
console.log(name, JSON.stringify({ ops, refusedAbstract: abs, listOfRecords: listRec, optionalRecord: optRec, either, choice }));
if (name === "netsuite") { const all = (q) => (m.derived.get(q) ?? []).flatMap((d) => [d, ...all(d)]); for (const [q, t] of m.complexType) if (t.attrs.abstract === "true") { const ds = all(q).filter((d) => m.complexType.get(d).attrs.abstract !== "true"); const ts = new ToSchema(model); let ok = 0; for (const d of ds) try { ts.type(d); ok++; } catch {} if (ds.length > 20) console.log("  abstract", q.replace(/^\{.*\}/, ""), "concrete", ds.length, "ok", ok, "schema bytes", JSON.stringify(Object.fromEntries(ts.defs)).length); } }
