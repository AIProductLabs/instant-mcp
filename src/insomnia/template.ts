// The template syntax of Insomnia: `{{ _.name }}`, `{% tag 'argument' %}` and
// `{# comment #}`. Nothing is evaluated. Each becomes a `{{name}}` as Postman
// writes one, which the converter knows as a value that is filled in.

/** What a `{{ ... }}` refers to; "value" for more than a plain name. */
function reference(expression: string): string {
  const plain = /^\s*(?:_\.)?([A-Za-z_$][\w$.-]*)\s*(?:\||$)/.exec(expression);
  if (plain !== null) return plain[1] ?? "value";
  return (
    /^\s*_\[\s*(?:'([^'"]*)'|"([^'"]*)")\s*\]\s*(?:\||$)/
      .exec(expression)
      ?.slice(1)
      .find((name) => name !== undefined) ?? "value"
  );
}

/**
 * Replaces what is between `open` and `close`. An `open` that is not closed
 * ends the search, so the time depends on the length of the text alone.
 */
function replaceBetween(
  text: string,
  open: string,
  close: string,
  replace: (inside: string) => string,
): string {
  let out = "";
  let from = 0;
  for (;;) {
    const start = text.indexOf(open, from);
    const end = start === -1 ? -1 : text.indexOf(close, start + open.length);
    if (end === -1) return out + text.slice(from);
    out +=
      text.slice(from, start) + replace(text.slice(start + open.length, end));
    from = end + close.length;
  }
}

/** The text with every template written as `{{name}}`. */
export function plain(text: string): string {
  if (!text.includes("{")) return text;
  const tagged = replaceBetween(
    replaceBetween(text, "{#", "#}", () => ""),
    "{%",
    "%}",
    // The arguments may hold a secret, so only the tag's name stays.
    (tag) => `{{${/^-?\s*(\w+)/.exec(tag)?.[1] ?? "value"}}}`,
  );
  return replaceBetween(tagged, "{{", "}}", (it) => `{{${reference(it)}}}`);
}

/** The texts in quotes in the templates: arguments, which may be secrets. */
export function templateArguments(text: string): string[] {
  const found: string[] = [];
  const collect = (inside: string): string => {
    for (const [, single, double] of inside.matchAll(/'([^']*)'|"([^"]*)"/g))
      found.push(single ?? double ?? "");
    return "";
  };
  if (text.includes("{%")) replaceBetween(text, "{%", "%}", collect);
  if (text.includes("{{")) replaceBetween(text, "{{", "}}", collect);
  return found;
}
