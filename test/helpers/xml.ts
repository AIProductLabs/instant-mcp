// Reads XML with a parser that shares no code with the writer under test. It
// checks namespaces, and fails on whatever a body must never have.
import { SaxesParser } from "saxes";

export interface ReadElement {
  readonly name: string;
  readonly attributes: Record<string, string>;
  readonly children: (ReadElement | string)[];
}

export function readXml(text: string): ReadElement {
  const parser = new SaxesParser({ xmlns: true });
  const top: ReadElement = { name: "", attributes: {}, children: [] };
  const open = [top];
  const never = (what: string) => () => {
    throw new Error(`the body has ${what}`);
  };
  parser.on("error", (error) => {
    throw error;
  });
  parser.on("doctype", never("a DOCTYPE"));
  parser.on("comment", never("a comment"));
  parser.on("processinginstruction", never("a processing instruction"));
  parser.on("cdata", never("CDATA"));
  parser.on("opentag", ({ name, attributes }) => {
    const element: ReadElement = {
      name,
      attributes: Object.fromEntries(
        Object.entries(attributes).map(([key, { value }]) => [key, value]),
      ),
      children: [],
    };
    open.at(-1)?.children.push(element);
    open.push(element);
  });
  parser.on("text", (value) => open.at(-1)?.children.push(value));
  parser.on("closetag", () => void open.pop());
  parser.write(text).close();
  const [root] = top.children;
  if (typeof root !== "object") throw new Error("the body has no root");
  return root;
}
