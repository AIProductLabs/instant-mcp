// Every value a Bruno collection holds, in the form in which the converter's
// search for secrets (src/postman/secrets.ts) takes them. Environments, saved
// examples, certificates, variables and requests that are not imported are
// there too, and a name or a description can quote any of them.

import { OpenApiLoadError, parseDocumentText } from "../openapi/index.js";
import { isObject, type Json, type JsonObject } from "../openapi/refs.js";
import { isCredentialName } from "../postman/secrets.js";
import type { BruBlock } from "./bru.js";

/**
 * Members of an `auth` that say how to sign in, not with what. In lower case
 * without punctuation: Bruno writes `callback_url` in one format, and
 * `callbackUrl` in the other.
 */
const AUTH_SETTINGS: ReadonlySet<string> = new Set([
  "algorithm",
  "autofetchtoken",
  "autorefreshtoken",
  "credentialsid",
  "credentialsplacement",
  "domain",
  "flow",
  "granttype",
  "header",
  "headerstosign",
  "id",
  "includebodyhash",
  "maxbodysize",
  "method",
  "mode",
  "placement",
  "pkce",
  "profilename",
  "query",
  "realm",
  "region",
  "scope",
  "service",
  "signatureencoding",
  "signaturemethod",
  "tokenheaderprefix",
  "tokenplacement",
  "tokenquerykey",
  "tokensource",
  "tokentype",
  "type",
  "version",
]);

/** `{{ name }}` as `{{name}}`; `{{?name}}`, which Bruno asks for, too. */
export const plainVariables = (text: string): string =>
  text.replace(
    /\{\{([^{}]*)\}\}/g,
    (_, name: string) => `{{${name.trim().replace(/^\?\s*/, "")}}}`,
  );

/** One attribute of a sign-in. The member says what it is, not its text. */
function attribute(member: string, value: string, type: string): JsonObject {
  const plain = member.toLowerCase().replace(/[^a-z0-9]/g, "");
  const setting =
    AUTH_SETTINGS.has(plain) ||
    plain.endsWith("url") ||
    // The name of the header.
    (type === "apikey" && plain === "key");
  const key = setting
    ? "accessTokenUrl"
    : plain === "username"
      ? "username"
      : "value";
  return { key, value: plainVariables(value) };
}

const signIn = (attributes: readonly JsonObject[]): JsonObject => ({
  auth: { type: "bruno", bruno: [...attributes] },
});

/** A field or a variable. As a body, it may be JSON. */
const named = (key: string, value: string, secret = false): JsonObject => ({
  key,
  value: plainVariables(value),
  ...(secret && { type: "secret" }),
});
const body = (raw: string): JsonObject => ({ raw: plainVariables(raw) });
const address = (url: string): JsonObject => ({ url: plainVariables(url) });

/**
 * What a value in a Bru file stands for, beside the text itself: a part of a
 * multipart body may end in `@contentType(...)`, which is not sent, and
 * `@file(a|b)` names files.
 */
function meanings(value: string): string[] {
  const at = value.lastIndexOf("@contentType(");
  const plain = at === -1 ? value : value.slice(0, at).trimEnd();
  const files =
    plain.startsWith("@file(") && plain.endsWith(")")
      ? plain.slice("@file(".length, -1).split("|")
      : [];
  return [...new Set([value, plain, ...files])];
}

/** With the line ends that `\n` and `\r` stand for in double quotes. */
const unescaped = (value: string): string =>
  value.replaceAll("\\n", "\n").replaceAll("\\r", "\r");

/** Members that are no value: text, or a word of the format such as `inherit`. */
const NO_VALUE =
  /^(?:auth|body|code|description|docs|method|mode|name|seq|title|type)$/i;

/**
 * The values in text that is not read further: a saved example, or a file
 * with a mistake. Every line with a colon counts as a pair, and every other
 * item of a list as a value.
 */
export function looseValues(text: string): JsonObject[] {
  const found: JsonObject[] = [];
  // Between two ''' is a body.
  text.split("'''").forEach((part, i) => {
    if (i % 2 === 1) found.push(body(part));
    for (const line of part.split(/\r\n|\r|\n/)) {
      const item = /^\s*-\s+(\S.*)$/.exec(line)?.[1];
      const colon = line.indexOf(":");
      // `- C:\file` is no pair either.
      if (item !== undefined && /^[^:]*$|^["']?[A-Za-z]:[\\/]/.test(item))
        found.push(named("", item.trim().replace(/^(["'])(.*)\1$/, "$2")));
      if (colon === -1) continue;
      const key = line
        .slice(0, colon)
        .replace(/^[\s~"-]+/, "")
        .replace(/["\s]+$/, "");
      const value = line
        .slice(colon + 1)
        .trim()
        .replace(/,$/, "");
      if (value === "" || NO_VALUE.test(key)) continue;
      // What is in quotes is a value without what is around it.
      const quoted = [...value.matchAll(/"([^"]*)"|'([^']*)'/g)].flatMap(
        ([, double, single]) =>
          double === undefined
            ? [single ?? ""]
            : [
                double,
                unescaped(double),
                unescaped(double).replaceAll("\\t", "\t"),
              ],
      );
      for (const it of [...meanings(value), ...quoted])
        found.push(/^url$/i.test(key) ? address(it) : named(key, it));
    }
  });
  return found;
}

/** Blocks whose `body` and `auth` are words of the format. */
const METHOD =
  /^(?:get|post|put|delete|patch|options|head|connect|trace|http|grpc|ws|auth)$/;

/** The values of a Bru file: of a request, a folder or an environment. */
export function bruValues(blocks: readonly BruBlock[]): JsonObject[] {
  const found: JsonObject[] = [];
  for (const { name, pairs, text } of blocks) {
    if (name.startsWith("body")) found.push(body(text));
    if (name === "example")
      for (const value of looseValues(text)) found.push(value);
    if (name === "meta" || name === "settings") continue;
    const type = /^auth:([^:]+)$/.exec(name)?.[1];
    if (type !== undefined)
      found.push(
        signIn(
          pairs.flatMap((pair) =>
            meanings(pair.value).map((it) => attribute(pair.name, it, type)),
          ),
        ),
      );
    else
      for (const pair of pairs)
        found.push(
          ...(pair.name === "url"
            ? [address(pair.value)]
            : NO_VALUE.test(pair.name) && METHOD.test(name)
              ? []
              : meanings(pair.value).map((it) => named(pair.name, it))),
          // A message of gRPC or a WebSocket, a variable that is an object.
          ...(/^\s*[[{]/.test(pair.value) ? [body(pair.value)] : []),
        );
  }
  return found;
}

const scalar = (value: Json | undefined): string | undefined =>
  typeof value === "string" || typeof value === "number"
    ? String(value)
    : undefined;

/**
 * YAML text as a tree. An alias inside the node that it stands for makes a
 * tree without an end, which nothing here could walk: that is a mistake too.
 */
export function yamlTree(source: string): Json {
  const root = parseDocumentText(source, "yaml");
  /** True while the walk is inside the node, false after it. */
  const inside = new Map<object, boolean>();
  const pending: { node: Json; leave?: true }[] = [{ node: root }];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const { node, leave } = next;
    if (typeof node !== "object" || node === null) continue;
    if (leave) {
      inside.set(node, false);
      continue;
    }
    const seen = inside.get(node);
    if (seen === true)
      throw new OpenApiLoadError("parse-error", "an alias refers to itself");
    if (seen === false) continue;
    inside.set(node, true);
    pending.push({ node, leave: true });
    for (const child of Object.values(node)) pending.push({ node: child });
  }
  return root;
}

/** The values of a file in YAML or JSON. Walks it without recursing. */
export function treeValues(source: Json): JsonObject[] {
  const found: JsonObject[] = [];
  /** `auth` is the type of the sign-in that the node is a part of. */
  const pending: { name: string; node: Json; auth?: string }[] = [
    { name: "", node: source },
  ];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const { name, node, auth } = next;
    const value = scalar(node);
    if (value !== undefined) {
      if (auth !== undefined)
        found.push(signIn([attribute(name, value, auth)]));
      else if (name === "url") found.push(address(value));
      else if (name === "data" || name === "variables" || name === "query")
        found.push(body(value));
      else found.push(...credential(name, value));
    } else if (Array.isArray(node))
      for (const child of node)
        pending.push({
          name,
          node: child,
          // Parameters that a sign-in adds are fields as any other.
          ...(auth !== undefined && !isObject(child) && { auth }),
        });
    else if (isObject(node)) {
      const of = node["value"];
      // `{ type: object, data: "..." }` is a value with its type, and the
      // files of a multipart body are a list.
      const held = isObject(of) ? of["data"] : of;
      if (auth === undefined)
        for (const it of Array.isArray(held) ? held : [held]) {
          const text = scalar(it);
          if (text !== undefined)
            found.push(
              named(scalar(node["name"]) ?? "", text, node["secret"] === true),
            );
        }
      for (const [member, child] of Object.entries(node)) {
        const type =
          member === "auth" && isObject(child)
            ? (scalar(child["type"]) ?? "")
            : auth;
        pending.push({
          name: member,
          node: child,
          ...(type !== undefined && { auth: type }),
        });
      }
    }
  }
  return found;
}

/** `filePath` of a body, `certificateFilePath`, `path` of a proto file. */
const FILE_PATH = /(?:^|file)path$/i;

/** A member on its own is only a value when its name says so. */
const credential = (name: string, value: string): JsonObject[] =>
  /^passphrase$/i.test(name)
    ? [named(name, value, true)]
    : FILE_PATH.test(name) || (isCredentialName(name) && !NO_VALUE.test(name))
      ? [named(name, value)]
      : [];

/**
 * The values of a `.env` file, which `{{process.env.NAME}}` stands for. Read
 * as the dotenv package does, which Bruno uses: in quotes a `#` is a part of
 * the value, and without them it starts a comment, also with no space before.
 */
export const dotenvValues = (text: string): JsonObject[] =>
  [
    ...text.matchAll(
      /^[ \t]*(?:export[ \t]+)?([\w.-]+)(?:[ \t]*=|:[ \t])[ \t]*(?:"((?:\\"|[^"])*)"|'((?:\\'|[^'])*)'|`((?:\\`|[^`])*)`|(.*))/gm,
    ),
  ].flatMap(([, key = "", double, single, back, plain = ""]) => {
    const quoted = double ?? single ?? back;
    const written =
      quoted === undefined
        ? // Another program may read the "#" as a part of the value.
          [plain.replace(/#.*$/, ""), plain]
        : [quoted, unescaped(quoted)];
    return [...new Set(written)].map((value) => named(key, value.trim()));
  });
