// Throwaway: an XML answer to a JSON value. Not merged.
import { createRequire } from "node:module";
const require = createRequire(process.env["SAX_DIR"] + "/x.js");
const { SaxesParser } = require("saxes");
interface Node {
  name: string;
  path: string;
  attrs: [string, string][];
  kids: Map<string, unknown[]>;
  text: string;
}
const local = (n: string) => n.slice(n.indexOf(":") + 1);
export function readXml(
  text: string,
  lists: ReadonlySet<string> = new Set(),
  maxDepth = 64,
): unknown {
  const p = new SaxesParser({ xmlns: false });
  const root: Node = {
    name: "",
    path: "",
    attrs: [],
    kids: new Map(),
    text: "",
  };
  const stack: Node[] = [root];
  p.on("error", (e: Error) => {
    throw e;
  });
  p.on("doctype", () => {
    throw new Error("DOCTYPE refused");
  });
  p.on("opentag", (t: { name: string; attributes: Record<string, string> }) => {
    if (stack.length > maxDepth) throw new Error("too deep");
    const parent = stack.at(-1) as Node;
    const name = local(t.name);
    stack.push({
      name,
      path: parent.path === "" ? name : `${parent.path}.${name}`,
      attrs: Object.entries(t.attributes)
        .filter(([k]) => k !== "xmlns" && !k.startsWith("xmlns:"))
        .map(([k, v]) => [`@${local(k)}`, v]),
      kids: new Map(),
      text: "",
    });
  });
  const add = (s: string) => {
    (stack.at(-1) as Node).text += s;
  };
  p.on("text", add);
  p.on("cdata", add);
  const own = (o: object, key: string, value: unknown) =>
    Object.defineProperty(o, key, { value, enumerable: true });
  const value = (n: Node): unknown => {
    if (n.kids.size === 0 && n.attrs.length === 0) return n.text;
    const out = {};
    for (const [k, v] of n.attrs) own(out, k, v);
    for (const [k, v] of n.kids)
      own(
        out,
        k,
        v.length > 1 || lists.has(`${n.path === "" ? "" : n.path + "."}${k}`)
          ? v
          : v[0],
      );
    if (n.text.trim() !== "") own(out, "#text", n.text);
    return out;
  };
  p.on("closetag", () => {
    const n = stack.pop() as Node;
    const parent = stack.at(-1) as Node;
    const list = parent.kids.get(n.name);
    if (list) list.push(value(n));
    else parent.kids.set(n.name, [value(n)]);
  });
  p.write(text).close();
  return value(root);
}
