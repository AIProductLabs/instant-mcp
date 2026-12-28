// The body of a call described by hand: the operator's template with the
// arguments in it. An argument is put in as a value and the result is given
// to the serializer of the body, so nothing in an argument can reach the
// text around it (specs/269-describe-by-hand).
import type { BodyTemplate, DescribedCall } from "../openapi/index.js";
import { quote } from "../openapi/sanitize.js";
import { ArgumentError } from "./argument-error.js";
import { encodeForm } from "./form.js";
import { emptyRecord, setOwn } from "./own.js";
import { writeXml } from "./xml.js";

/** An optional input that was not given: its place is left out. */
const LEFT_OUT = Symbol("left out");

type Arguments = Readonly<Record<string, unknown>>;

function fill(template: BodyTemplate, args: Arguments): unknown {
  switch (template.kind) {
    case "fixed":
      return template.value;
    case "input":
      if (Object.hasOwn(args, template.name)) return args[template.name];
      if (template.optional) return LEFT_OUT;
      throw new ArgumentError(`body ${quote(template.name)} is required`);
    case "list":
      return template.items
        .map((item) => fill(item, args))
        .filter((value) => value !== LEFT_OUT);
    case "object": {
      const out = emptyRecord<unknown>();
      for (const [name, member] of template.members) {
        const value = fill(member, args);
        if (value !== LEFT_OUT) setOwn(out, name, value);
      }
      return out;
    }
  }
}

function form(template: BodyTemplate, args: Arguments): string {
  const members = template.kind === "object" ? template.members : [];
  const fields = emptyRecord<unknown>();
  for (const [name, member] of members) {
    const value = fill(member, args);
    if (value === LEFT_OUT) continue;
    // A list whose entries were all left out is a field that was left out.
    // An empty list the agent gave is refused by the encoder.
    if (member.kind === "list" && (value as unknown[]).length === 0) continue;
    // The encoder would write each key of an object as a field of its own.
    if (typeof value === "object" && value !== null && !Array.isArray(value))
      throw new ArgumentError(
        `form field ${quote(name)} must be a plain value or a list of them`,
      );
    setOwn(fields, name, value);
  }
  return encodeForm(
    fields,
    members.map(([name]) => ({ name, style: "form", explode: true })),
  );
}

/** The bytes of the body. `args` is the checked `body` argument, if any. */
export function describedBody(
  body: NonNullable<DescribedCall["body"]>,
  args: unknown,
): Uint8Array {
  const given = (args ?? {}) as Arguments;
  return new TextEncoder().encode(
    body.format === "xml"
      ? writeXml(body.root, given)
      : body.format === "form"
        ? form(body.template, given)
        : JSON.stringify(fill(body.template, given)),
  );
}
