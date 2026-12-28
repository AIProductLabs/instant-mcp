import { writeFileSync, mkdirSync } from "node:fs"; import { createHash } from "node:crypto";
import { load, index, operations, cacheDir } from "./wsdl.mjs"; import { Model, ToSchema, Unsupported, write } from "./xsd.mjs";
const [, , name, url] = process.argv; const w = load(url), m = index(w), model = new Model(m);
let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const pick = (a) => a[Math.floor(rnd() * a.length)];
const NASTY = ["a", "</x><b>1</b>", "R&D \"q\" 'z'", "é\n\tx", "]]>", "<!-- -->"];
function str(s) { if (s.pattern?.startsWith("[A-Z]")) return "A-1"; const xs = s.xs?.xs; if (s.enum) return pick(s.enum); if (xs === "date") return "2026-12-28"; if (xs === "dateTime") return "2026-12-28T10:00:00Z"; if (xs === "time") return "10:00:00"; if (xs === "base64Binary") return "YWJj"; if (xs === "duration") return "P1D"; if (["gYear"].includes(xs)) return "2026"; if (xs === "gYearMonth") return "2026-12"; if (xs === "string" && !s.pattern) { let v = pick(NASTY); if (s.maxLength !== undefined) v = v.slice(0, s.maxLength); while (v.length < (s.minLength ?? 0)) v += "a"; return v; } return "a"; }
function sample(s, defs, d) {
  if (s.$ref) return sample(defs.get(s.$ref.slice(8)), defs, d + 1);
  if (s.type === "array") return Array.from({ length: 1 + Math.floor(rnd() * 2) }, () => sample(s.items, defs, d));
  if (s.type === "integer") { const lo = s.xs.minInclusive !== undefined ? Number(s.xs.minInclusive) : 1; return lo; }
  if (s.type === "number") return s.xs.minInclusive !== undefined ? Number(s.xs.minInclusive) : 1.5; if (s.type === "boolean") return rnd() < 0.5;
  if (s.type === "string") return str(s);
  const o = {}; const inChoice = new Map(); for (const br of s.choices ?? []) { const need = br[0]?.[2]; const c = need || rnd() < 0.3 ? pick(br) : undefined; for (const b of br) for (const k of b[0]) inChoice.set(k, b === c); }
  for (const [k, v] of Object.entries(s.properties)) { const want = inChoice.has(k) ? inChoice.get(k) : s.required?.includes(k) || rnd() < (d > 6 ? 0 : 0.35); if (want) o[k] = sample(v, defs, d); }
  return o;
}
const out = []; const N = Number(process.argv[4] ?? 5); const port = operations(w).find((p) => p.ops.length);
for (const o of port.ops) { const part = o.input[0]; if (!part?.element) continue; const el = model.elementRef(part.element); const ts = new ToSchema(model); let s; try { s = ts.type(el.type); } catch (e) { if (e instanceof Unsupported) continue; throw e; }
  for (let i = 0; i < N; i++) { const p = new Map(); const ns = (u) => { if (!p.has(u)) p.set(u, "n" + p.size); return p.get(u); }; let x = write(model, el, sample(s, ts.defs, 0), ns); x = x.replace(/^<([^\s/>]+)/, `<$1 ${[...p].map(([u, k]) => `xmlns:${k}="${u}"`).join(" ")}`); out.push({ op: o.name, xml: x }); } }
mkdirSync("out", { recursive: true });
writeFileSync(`out/${name}.json`, JSON.stringify({ url, out, files: [...new Set([...w.files.keys()].map((k) => k.split("|")[0]))].map((u) => [u, cacheDir + createHash("sha256").update(u).digest("hex").slice(0, 16)]) }));
