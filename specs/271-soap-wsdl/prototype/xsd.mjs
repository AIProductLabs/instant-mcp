// XSD to a small model, then to JSON Schema and to XML.
import { XS, ref, kid, kidsOf } from "./wsdl.mjs";
export class Unsupported extends Error {}
const INT = new Set("integer int long short byte nonNegativeInteger positiveInteger nonPositiveInteger negativeInteger unsignedInt unsignedLong unsignedShort unsignedByte".split(" "));
const occ = (n) => ({ min: Number(n.attrs.minOccurs ?? 1), max: n.attrs.maxOccurs === "unbounded" ? Infinity : Number(n.attrs.maxOccurs ?? 1) });
export class Model {
  constructor(m) { this.m = m; this.types = new Map(); }
  elementRef(q) { const e = this.m.element.get(q); if (!e) throw new Unsupported(`unknown element ${q}`); return this.element(e, true); }
  element(n, global) {
    if (n.attrs.ref) { const q = ref(n, n.attrs.ref); return { ...this.elementRef(q), ...occ(n) }; }
    const s = n.schema;
    const qualified = global || (n.attrs.form ?? s.attrs.elementFormDefault) === "qualified";
    const q = `{${s.tns}}${n.attrs.name}`;
    return { kind: "el", name: n.attrs.name, ns: qualified ? s.tns : "", ...(global ? { min: 1, max: 1 } : occ(n)), nillable: n.attrs.nillable === "true", fixed: n.attrs.fixed, abstract: n.attrs.abstract === "true", subst: global && this.m.subst.has(q), type: this.typeOf(n) };
  }
  typeOf(n) {
    if (n.attrs.type) return ref(n, n.attrs.type);
    const c = kid(n, "complexType") ?? kid(n, "simpleType");
    if (!c) return `{${XS}}anyType`;
    if (!c.anon) { c.anon = `{}anon${this.types.size}-${Math.random()}`; this.types.set(c.anon, c); }
    return c.anon;
  }
  node(q) { return this.types.get(q) ?? this.m.complexType.get(q) ?? this.m.simpleType.get(q); }
  // {simple} or {content:[particles], attrs:[], text?}
  type(q) {
    if (q.startsWith(`{${XS}}`)) { const n = q.slice(XS.length + 2); if (n === "anyType") throw new Unsupported("anyType"); return { simple: { xs: n } }; }
    if (q.startsWith("{http://schemas.xmlsoap.org/soap/encoding/}")) throw new Unsupported("soap encoding");
    const n = this.node(q); if (!n) throw new Unsupported(`unknown type`);
    if (n.name === "simpleType") return { simple: this.simple(n) };
    if (n.attrs.abstract === "true") throw new Unsupported("abstract type");
    return this.complex(n);
  }
  simple(n, d = 0) {
    if (kid(n, "union")) return { xs: "string" };
    const l = kid(n, "list"); if (l) { const q = l.attrs.itemType && ref(l, l.attrs.itemType); const it = kid(l, "simpleType") ?? this.m.simpleType.get(q); return { xs: "string", list: true, item: it ? this.simple(it) : { xs: q?.startsWith(`{${XS}}`) ? q.slice(XS.length + 2) : "string" } }; }
    const r = kid(n, "restriction"); const facets = {};
    let base;
    if (r.attrs.base) { const b = ref(r, r.attrs.base); base = b.startsWith(`{${XS}}`) ? { xs: b.slice(XS.length + 2) } : this.simple(this.m.simpleType.get(b), d + 1); } else base = this.simple(kid(r, "simpleType"), d + 1);
    const en = kidsOf(r, "enumeration").map((e) => e.attrs.value); if (en.length) facets.enum = en;
    for (const f of ["maxLength", "minLength", "pattern", "minInclusive", "maxInclusive", "length", "fractionDigits"]) { const k = kid(r, f); if (k) facets[f] = k.attrs.value; }
    return { ...base, ...facets };
  }
  complex(n) {
    const cc = kid(n, "complexContent"), sc = kid(n, "simpleContent");
    if (sc) { const e = kid(sc, "extension") ?? kid(sc, "restriction"); const b = this.type(ref(e, e.attrs.base)); return { text: b.simple ?? b.text, content: [], attrs: [...(b.attrs ?? []), ...this.attrs(e)] }; }
    if (cc) {
      const e = kid(cc, "extension");
      if (!e) { const r = kid(cc, "restriction"); if (r.attrs.base?.endsWith(":Array")) throw new Unsupported("soap encoding"); return { content: this.content(r), attrs: this.attrs(r) }; }
      const bn = this.node(ref(e, e.attrs.base)); if (!bn) throw new Unsupported("unknown base");
      const b = this.complex(bn); return { content: [...b.content, ...this.content(e)], attrs: [...b.attrs, ...this.attrs(e)] };
    }
    if (n.attrs.mixed === "true") throw new Unsupported("mixed content");
    return { content: this.content(n), attrs: this.attrs(n) };
  }
  attrs(n) {
    const out = [];
    for (const k of n.kids) {
      if (k.name === "attribute") {
        if (k.attrs.use === "prohibited") continue;
        const g = k.attrs.ref ? this.m.attribute.get(ref(k, k.attrs.ref)) : k;
        const q = k.attrs.ref || (k.attrs.form ?? k.schema.attrs.attributeFormDefault) === "qualified";
        if (!g) { if (k.attrs.use === "required") throw new Unsupported("unknown attribute"); continue; }
        out.push({ name: g.attrs.name, ns: q ? g.schema.tns : "", required: k.attrs.use === "required", fixed: k.attrs.fixed ?? g.attrs.fixed, simple: g.attrs.type || kid(g, "simpleType") ? this.type(this.typeOf(g)).simple : { xs: "string" } });
      } else if (k.name === "attributeGroup") out.push(...this.attrs(this.m.attributeGroup.get(ref(k, k.attrs.ref))));
    }
    return out;
  }
  content(n) { const g = n.kids.find((k) => ["sequence", "all", "choice", "group"].includes(k.name)); return g ? [this.particle(g)] : []; }
  particle(n) {
    if (n.name === "element") return this.element(n, false);
    if (n.name === "any") return { kind: "any", ...occ(n) };
    if (n.name === "group") { const g = this.m.group.get(ref(n, n.attrs.ref)); return { ...this.content(g)[0], ...occ(n) }; }
    return { kind: n.name, ...occ(n), items: n.kids.filter((k) => ["element", "any", "sequence", "choice", "group", "all"].includes(k.name)).map((k) => this.particle(k)) };
  }
}
export function simpleSchema(s) {
  if (s.list) return { type: "array", items: simpleSchema(s.item) };
  const o = INT.has(s.xs) || (s.xs === "decimal" && s.fractionDigits === "0") ? { type: "integer" } : s.xs === "boolean" ? { type: "boolean" } : ["decimal", "float", "double"].includes(s.xs) ? { type: "number" } : { type: "string" };
  if (s.xs === "date") o.format = "date"; if (s.xs === "dateTime") o.format = "date-time"; if (s.xs === "base64Binary") o.contentEncoding = "base64";
  if (s.enum) { o.enum = s.enum; }
  if (s.pattern) o.pattern = s.pattern; o.xs = s; if (s.maxLength) o.maxLength = Number(s.maxLength); if (s.minLength) o.minLength = Number(s.minLength);
  return o;
}
// JSON Schema of a type; shared types go to $defs.
export class ToSchema {
  constructor(model) { this.model = model; this.defs = new Map(); this.left = new Map(); this.state = new Map(); this.uses = {}; }
  note(why) { this.left.set(why, (this.left.get(why) ?? 0) + 1); }
  type(q) {
    const st = this.state.get(q);
    if (st === "bad") throw new Unsupported("contains a required part that is not supported");
    if (st) return { $ref: `#/$defs/${st}` };
    if (q.startsWith(`{${XS}}`)) return simpleSchema(this.model.type(q).simple);
    const t = this.model.type(q);
    if (t.simple) return simpleSchema(t.simple);
    let name = q.replace(/^\{.*?\}/, "").replace(/[^A-Za-z0-9_]/g, "_"); while (this.defs.has(name)) name += "_";
    this.defs.set(name, {}); this.state.set(q, name);
    try { this.defs.set(name, this.object(t)); } catch (e) { this.state.set(q, "bad"); this.defs.delete(name); throw e; }
    if ((this.model.m.derived.get(q) ?? []).length) this.uses.hasDerived = (this.uses.hasDerived ?? 0) + 1;
    return { $ref: `#/$defs/${name}` };
  }
  object(t) {
    const properties = {}, required = [], choices = [];
    const add = (k, v, req) => { if (Object.hasOwn(properties, k)) throw new Unsupported("two elements with one name"); properties[k] = v; if (req) required.push(k); };
    for (const a of t.attrs ?? []) { if (a.fixed !== undefined) continue; add("@" + a.name, simpleSchema(a.simple), a.required); }
    if (t.text) add("#text", simpleSchema(t.text), true);
    const walk = (p, req) => {
      req = req && p.min > 0;
      if (p.kind === "any") { if (req) throw new Unsupported("required any"); this.note("any"); return; }
      if (p.kind !== "el") {
        if (p.max > 1 && !(p.items.length === 1 && p.items[0].kind === "el")) { this.uses.repeatedGroup = (this.uses.repeatedGroup ?? 0) + 1; if (req) throw new Unsupported("repeated group"); this.note("repeated group"); return; }
        if (p.kind === "choice") { this.uses.choice = (this.uses.choice ?? 0) + 1;
          let kept = 0; const br = []; for (const i of p.items) { const before = Object.keys(properties); try { walk(p.max > 1 ? { ...i, max: Infinity } : i, false); kept++; br.push([Object.keys(properties).filter((k) => !before.includes(k)), i, req]); } catch (e) { if (!(e instanceof Unsupported)) throw e; this.note(e.message); } }
          choices.push(br); if (req && !kept) throw new Unsupported("choice with no supported branch"); return; }
        for (const i of p.items) walk(p.max > 1 ? { ...i, max: Infinity } : i, req); return;
      }
      if (p.max === 0) return;
      try {
        if (p.abstract) throw new Unsupported("abstract element (substitution group)");
        if (p.subst) this.uses.substitutionHead = (this.uses.substitutionHead ?? 0) + 1;
        const s = this.type(p.type); add(p.name, p.max > 1 ? { type: "array", items: s } : s, req);
      } catch (e) { if (!(e instanceof Unsupported) || req) throw e; this.note(e.message); }
    };
    for (const p of t.content) walk(p, true);
    return { type: "object", properties, ...(required.length && { required }), additionalProperties: false, ...(choices.length && { choices }) };
  }
}
// Args to XML in schema order. `ns` gives each namespace a prefix.
const esc = (s) => String(s).replace(/[&<>"'\t\n\r]/g, (c) => `&#${c.charCodeAt(0)};`);
export function write(model, el, value, ns) {
  const tag = (e) => (e.ns ? `${ns(e.ns)}:${e.name}` : e.name);
  if (Array.isArray(value) && el.max > 1) return value.map((v) => write(model, { ...el, max: 1 }, v, ns)).join("");
  const t = model.type(el.type);
  if (t.simple) return `<${tag(el)}>${esc(Array.isArray(value) ? value.join(" ") : value)}</${tag(el)}>`;
  let attrs = ""; for (const a of t.attrs) { const v = a.fixed ?? value["@" + a.name]; if (v !== undefined && (a.fixed === undefined || a.required)) attrs += ` ${a.ns ? ns(a.ns) + ":" : ""}${a.name}="${esc(v)}"`; }
  if (t.text) return `<${tag(el)}${attrs}>${esc(value["#text"])}</${tag(el)}>`;
  let out = "";
  const walk = (p, many) => { if (p.kind === "any") return; if (p.kind === "el") { if (Object.hasOwn(value, p.name)) out += write(model, many ? { ...p, max: Infinity } : p, value[p.name], ns); } else p.items.forEach((i) => walk(i, many || p.max > 1)); };
  t.content.forEach((p) => walk(p, false));
  return `<${tag(el)}${attrs}>${out}</${tag(el)}>`;
}
