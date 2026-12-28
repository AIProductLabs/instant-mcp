// List rule by path: is a name a list in one derived type and not in another?
import { load, index, operations } from "./wsdl.mjs"; import { Model } from "./xsd.mjs";
const url = process.argv[3]; const w = load(url), m = index(w), model = new Model(m);
let paths = 0, lists = 0, conflicts = new Set(), noOut = 0; const seenAll = new Set();
const els = (t) => { const out = []; const walk = (p, many) => { if (p.kind === "el") out.push({ ...p, list: many || p.max > 1 }); else if (p.kind !== "any") p.items?.forEach((i) => walk(i, many || p.max > 1)); }; (t.content ?? []).forEach((p) => walk(p, false)); return out; };
const all = (q) => { const out = [q]; for (const d of m.derived.get(q) ?? []) out.push(...all(d)); return out; };
const kidsOfType = new Map();
const kids = (q) => { if (kidsOfType.has(q)) return kidsOfType.get(q); const by = new Map(); for (const t of all(q)) { let ty; const n = model.node(t); try { ty = n?.name === "complexType" ? model.complex(n) : {}; } catch { ty = {}; } const own = new Map(); for (const e of els(ty)) own.set(e.name, { list: e.list || own.has(e.name), type: e.type }); for (const [k, v] of own) { const x = by.get(k) ?? { lists: new Set(), types: new Set() }; x.lists.add(v.list); x.types.add(v.type); by.set(k, x); } } kidsOfType.set(q, by); return by; };
const ops = operations(w).find((p) => p.ops.length)?.ops ?? [];
for (const o of ops) { const e = o.output?.[0]?.element; if (!e) { noOut++; continue; } const st = [model.elementRef(e).type]; while (st.length) { const q = st.pop(); if (seenAll.has(q)) continue; seenAll.add(q); for (const [k, v] of kids(q)) { paths++; if (v.lists.has(true)) lists++; if (v.lists.size > 1) conflicts.add(`${q}/${k}`); st.push(...v.types); } } }
console.log(process.argv[2], "types", seenAll.size, "members", paths, "lists", lists, "conflicting", conflicts.size, [...conflicts].slice(0, 4), "no element output", noOut);
