// Throwaway prototype for specs/271-soap-wsdl. Not runtime code.
import { SaxesParser } from "saxes";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
export const XS = "http://www.w3.org/2001/XMLSchema";
const WSDL = "http://schemas.xmlsoap.org/wsdl/";
export const S11 = "http://schemas.xmlsoap.org/wsdl/soap/", S12 = "http://schemas.xmlsoap.org/wsdl/soap12/";
export function parseXml(text) {
  const p = new SaxesParser({ xmlns: true, position: false });
  let root; const open = [];
  p.on("doctype", () => { throw new Error("doctype"); });
  p.on("opentag", (t) => {
    const n = { ns: t.uri, name: t.local, attrs: {}, kids: [], text: "", scope: Object.assign(Object.create(open.at(-1)?.scope ?? null), t.ns), parent: open.at(-1) };
    for (const a of Object.values(t.attributes)) if (a.prefix !== "xmlns" && a.name !== "xmlns") n.attrs[a.uri && a.uri !== "" ? `{${a.uri}}${a.local}` : a.local] = a.value;
    open.at(-1)?.kids.push(n); root ??= n; open.push(n);
    if (open.length > 64) throw new Error("depth");
  });
  p.on("text", (t) => { if (open.length) open.at(-1).text += t; });
  p.on("cdata", (t) => { if (open.length) open.at(-1).text += t; });
  p.on("closetag", () => open.pop());
  p.write(text).close();
  return root;
}
const kid = (n, name) => n?.kids.find((k) => k.name === name);
const kidsOf = (n, name) => n.kids.filter((k) => k.name === name);
export function qn(node, v, isRef) {
  const [a, b] = v.includes(":") ? v.split(":") : ["", v];
  return `{${node.scope[a] ?? ""}}${b}`;
}
export const cacheDir = new URL("./cache/", import.meta.url).pathname;
function get(url) {
  const f = cacheDir + createHash("sha256").update(url).digest("hex").slice(0, 16);
  if (!existsSync(f)) execFileSync("curl", ["-sSfL", "-m", "60", "-o", f, url]);
  return readFileSync(f, "utf8");
}
export function load(url) {
  const files = new Map(), schemas = [], defs = [], problems = [];
  const visit = (u, chameleon) => {
    const key = u + "|" + (chameleon ?? "");
    if (files.has(key)) return;
    let text, root;
    try { text = get(u); root = parseXml(text); } catch (e) { files.set(key, 0); problems.push(`${u}: ${String(e.message).split("\n")[0]}`); return; }
    files.set(key, text.length);
    if (root.name === "definitions") {
      defs.push(root);
      for (const i of kidsOf(root, "import")) if (i.attrs.location) visit(new URL(i.attrs.location, u).href);
      for (const t of kidsOf(root, "types")) for (const s of kidsOf(t, "schema")) schema(s, u);
    } else if (root.name === "schema") schema(root, u, chameleon);
    else problems.push(`${u}: root ${root.name}`);
  };
  const schema = (s, u, chameleon) => {
    s.tns = s.attrs.targetNamespace ?? chameleon ?? ""; s.url = u; schemas.push(s);
    for (const i of s.kids) if (["import", "include", "redefine"].includes(i.name) && i.attrs.schemaLocation)
      visit(new URL(i.attrs.schemaLocation, u).href, i.name === "import" ? undefined : s.tns);
  };
  visit(url);
  return { url, files, schemas, defs, problems };
}
export function index(w) {
  const m = { element: new Map(), complexType: new Map(), simpleType: new Map(), group: new Map(), attributeGroup: new Map(), attribute: new Map(), derived: new Map(), subst: new Map() };
  for (const s of w.schemas) for (const k of s.kids) {
    k.schema = s;
    if (m[k.name] instanceof Map && k.attrs.name) { const q = `{${s.tns}}${k.attrs.name}`; if (!m[k.name].has(q)) m[k.name].set(q, k); }
  }
  const tag = (n, s) => { n.schema = s; n.kids.forEach((k) => tag(k, s)); };
  w.schemas.forEach((s) => tag(s, s));
  for (const [q, t] of m.complexType) {
    const e = kid(kid(t, "complexContent") ?? kid(t, "simpleContent"), "extension") ?? kid(kid(t, "complexContent") ?? kid(t, "simpleContent"), "restriction");
    if (e) { const b = ref(e, e.attrs.base); m.derived.set(b, [...(m.derived.get(b) ?? []), q]); }
  }
  for (const [q, e] of m.element) if (e.attrs.substitutionGroup) { const h = ref(e, e.attrs.substitutionGroup); m.subst.set(h, [...(m.subst.get(h) ?? []), q]); }
  return m;
}
const ref = (n, v) => { const q = qn(n, v); return q.startsWith("{}") && !v.includes(":") && n.schema?.tns ? `{${n.scope[""] ?? n.schema.tns}}${v}` : q; };
export { ref, kid, kidsOf };
export function operations(w) {
  const idx = { message: new Map(), portType: new Map(), binding: new Map() };
  for (const d of w.defs) for (const k of d.kids) { k.schema = { tns: "" }; if (idx[k.name]) idx[k.name].set(`{${d.attrs.targetNamespace ?? ""}}${k.attrs.name}`, k); }
  const ports = [];
  for (const d of w.defs) for (const s of kidsOf(d, "service")) for (const p of kidsOf(s, "port")) {
    const addr = p.kids.find((k) => k.name === "address");
    const b = idx.binding.get(qn(p, p.attrs.binding));
    if (!addr || !b || ![S11, S12].includes(addr.ns)) { ports.push({ name: p.attrs.name, version: "not SOAP", ops: [] }); continue; }
    const sb = b.kids.find((k) => k.name === "binding");
    const pt = idx.portType.get(qn(b, b.attrs.type));
    const ops = kidsOf(b, "operation").map((o) => {
      const so = o.kids.find((k) => k.name === "operation");
      const io = kid(o, "input"), body = io?.kids.find((k) => k.name === "body");
      const po = kidsOf(pt, "operation").find((x) => x.attrs.name === o.attrs.name);
      const part = (dir) => { const x = kid(po, dir); if (!x) return; const msg = idx.message.get(qn(x, x.attrs.message)); const ps = msg ? kidsOf(msg, "part") : []; const names = dir === "input" ? body?.attrs.parts?.split(/\s+/) : undefined; return (names ? ps.filter((p) => names.includes(p.attrs.name)) : ps).map((p) => ({ name: p.attrs.name, element: p.attrs.element && qn(p, p.attrs.element), type: p.attrs.type && qn(p, p.attrs.type) })); };
      const headers = (io?.kids ?? []).filter((k) => k.name === "header").map((h) => { const msg = idx.message.get(qn(h, h.attrs.message)); const p = msg && kidsOf(msg, "part").find((p) => p.attrs.name === h.attrs.part); return p?.attrs.element && qn(p, p.attrs.element); });
      return { name: o.attrs.name, action: so?.attrs.soapAction, style: so?.attrs.style ?? sb?.attrs.style ?? "document", use: body?.attrs.use, input: part("input"), output: part("output"), headers };
    });
    ports.push({ name: p.attrs.name, version: addr.ns === S12 ? "1.2" : "1.1", address: addr.attrs.location, ops });
  }
  return ports;
}
