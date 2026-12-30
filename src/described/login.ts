// The `request` and the `logout` of `credentials.type: login`
// (specs/315-login-call): read as the `request` of an operation is, with the
// names under `secrets` where that has inputs. They are no operations, and
// nothing makes a tool of them.
import type {
  CredentialsRef,
  LoginCredentialsRef,
  RequestInput,
} from "../config/schema.js";
import { LOGIN_CREDENTIALS } from "../config/schema.js";
import type { DescribedCall, HttpMethod, Operation } from "../openapi/types.js";
import { isHttpOperation } from "../openapi/types.js";
import {
  readBody,
  HEADER_VALUE,
  isBroken,
  type DescribeIssue,
} from "./describe.js";
import { readText } from "./reference.js";

/** A value of the login: a secret by its name, or fixed text. */
export type LoginText =
  { readonly secret: string } | { readonly fixed: string };

/** The login, ready to be filled in. */
export interface DescribedLogin {
  readonly method: HttpMethod;
  /** With its fixed query. It never has a secret. */
  readonly url: URL;
  /** By lower-case name. */
  readonly headers: readonly (readonly [string, LoginText])[];
  readonly basic?: {
    readonly username: LoginText;
    readonly password: LoginText;
  };
  readonly body?: NonNullable<DescribedCall["body"]>;
  readonly logout?: DescribedLogout;
}

/** The logout, ready to be sent with the tokens. All of it is fixed. */
export interface DescribedLogout {
  readonly method: HttpMethod;
  /** With its fixed query. */
  readonly url: URL;
  /** By lower-case name. */
  readonly headers: readonly (readonly [string, string])[];
  readonly body?: NonNullable<DescribedCall["body"]>;
}

type Path = readonly (string | number)[];

/** Names under which a secret is written by mistake. */
const SECRET_FIELD = /^(?:password|passwd|pwd|pass|secret|token)$/i;
const WRITTEN_SECRET =
  'must not be written in this file: put it under secrets and write its name here, as "{password}"';

/**
 * Reads the login of a configuration, or gives every mistake found in it.
 * No message quotes a value of the file.
 */
export function describeLogin(
  ref: LoginCredentialsRef,
  baseUrl: string,
):
  | { readonly ok: true; readonly login: DescribedLogin }
  | { readonly ok: false; readonly issues: readonly DescribeIssue[] } {
  const { request, secrets } = ref;
  const issues: DescribeIssue[] = [];
  const problem = (path: Path, message: string) => {
    issues.push({ path: ["request", ...path], message });
  };
  const used = new Set<string>();
  const use = (name: string, path: Path) => {
    if (secrets.has(name)) used.add(name);
    else problem(path, `the value {${name}} is not declared under secrets`);
  };
  const read = (text: string, path: Path): LoginText => {
    const value = readText(text);
    if (value.kind === "refused") problem(path, value.problem);
    if (value.kind === "text") return { fixed: value.value };
    if (value.kind === "input") use(value.name, path);
    return { secret: value.kind === "input" ? value.name : "" };
  };

  const address = request.url ?? `${baseUrl}${request.path ?? ""}`;
  const where = request.url === undefined ? "path" : "url";
  // A brace is in no address: it is a secret, or an input, in the wrong place.
  if (/[{}]|%7b|%7d/i.test(request.url ?? request.path ?? ""))
    problem(
      [where],
      "must not have a value in braces: an address is written to logs, so a secret goes in body, headers or basic",
    );
  let url: URL | undefined;
  try {
    url = new URL(address);
  } catch {
    problem([where], "is not a valid address");
  }

  // What the address has of its own, before `query` is added to it.
  for (const [name, value] of url?.searchParams ?? [])
    if (SECRET_FIELD.test(name) && value !== "")
      problem(
        [where],
        `must not have a secret in the query parameter ${name}: an address is written to logs`,
      );

  for (const [name, text] of Object.entries(request.query ?? {})) {
    const path = ["query", name];
    const value = readText(text);
    if (value.kind !== "text")
      problem(
        path,
        "must be fixed text: a query is written to logs, so a secret goes in body, headers or basic",
      );
    else if (isBroken(value.value) || isBroken(name))
      problem(path, "is not valid Unicode text");
    else if (SECRET_FIELD.test(name) && value.value !== "")
      problem(path, "must not be a secret: a query is written to logs");
    else url?.searchParams.append(name, value.value);
  }

  const headers = Object.entries(request.headers ?? {}).map(([name, text]) => {
    const value = read(text, ["headers", name]);
    if ("fixed" in value) {
      if (SECRET_FIELD.test(name)) problem(["headers", name], WRITTEN_SECRET);
      else if (!HEADER_VALUE.test(value.fixed))
        problem(
          ["headers", name],
          "must be printable ASCII without line breaks, not empty, and with no space at either end",
        );
    }
    return [name.toLowerCase(), value] as const;
  });

  let basic: DescribedLogin["basic"];
  if (request.basic !== undefined) {
    const username = read(request.basic.username, ["basic", "username"]);
    const password = read(request.basic.password, ["basic", "password"]);
    if ("fixed" in password) problem(["basic", "password"], WRITTEN_SECRET);
    // eslint-disable-next-line no-control-regex
    if ("fixed" in username && /[:\u0000-\u001f\u007f]/.test(username.fixed))
      problem(
        ["basic", "username"],
        "must not contain ':' or a control character, which HTTP Basic does not allow there",
      );
    if (headers.some(([name]) => name === "authorization"))
      problem(["basic"], "is not used with an Authorization header");
    basic = { username, password };
  }

  let body: DescribedLogin["body"];
  if (request.body !== undefined) {
    if (request.method === "GET") problem(["body"], "is not sent with GET");
    const inputs = new Map<string, RequestInput>(
      [...secrets.keys()].map((name) => [name, { type: "string" }]),
    );
    body = readBody(
      request.body.form !== undefined
        ? { form: request.body.form }
        : { json: request.body.json },
      inputs,
      (name, { path }) => use(name, path),
      problem,
    );
    writtenSecrets(
      request.body.form ?? request.body.json,
      ["body", request.body.form !== undefined ? "form" : "json"],
      problem,
    );
  }

  const logout = describeLogout(ref, baseUrl, issues);

  // One that is written wrongly where it goes is not also called unused.
  if (issues.length === 0)
    for (const name of secrets.keys())
      if (!used.has(name))
        issues.push({
          path: ["secrets", name],
          message: `is not used: write "{${name}}" in request where it goes, or remove it`,
        });
  if (issues.length > 0 || url === undefined) return { ok: false, issues };
  return {
    ok: true,
    login: {
      method: request.method,
      url,
      headers,
      ...(basic !== undefined && { basic }),
      ...(body !== undefined && { body }),
      ...(logout !== undefined && { logout }),
    },
  };
}

const LOGOUT_TEXT =
  "must be fixed text: a logout carries the tokens, and is given no secret";

/** Reads `logout`, and adds every mistake found in it to `issues`. */
function describeLogout(
  { logout, tokens }: LoginCredentialsRef,
  baseUrl: string,
  issues: DescribeIssue[],
): DescribedLogout | undefined {
  if (logout === undefined) return undefined;
  const problem = (path: Path, message: string) => {
    issues.push({ path: ["logout", ...path], message });
  };
  const taken = (type: "header" | "query", name: string) =>
    tokens.some(
      ({ to }) =>
        (type === "header" &&
          to.type === "header" &&
          to.header.toLowerCase() === name.toLowerCase()) ||
        (type === "query" && to.type === "query" && to.parameter === name),
    );
  const read = (name: string, text: string, path: Path): string => {
    const value = readText(text);
    if (value.kind !== "text") problem(path, LOGOUT_TEXT);
    else if (SECRET_FIELD.test(name) && value.value !== "")
      problem(path, "must not be a secret: a logout carries the tokens only");
    return value.kind === "text" ? value.value : "";
  };

  if (/[{}]|%7b|%7d/i.test(logout.path))
    problem(["path"], "must not have a value in braces: it is fixed text");
  let url: URL | undefined;
  try {
    url = new URL(`${baseUrl}${logout.path}`);
  } catch {
    problem(["path"], "is not a valid address");
  }
  for (const [name, text] of Object.entries(logout.query ?? {})) {
    const path = ["query", name];
    const value = read(name, text, path);
    if (isBroken(name) || isBroken(value))
      problem(path, "is not valid Unicode text");
    else if (taken("query", name)) problem(path, "is where a token is sent");
    else url?.searchParams.append(name, value);
  }
  const headers = Object.entries(logout.headers ?? {}).map(([name, text]) => {
    const path = ["headers", name];
    const before = issues.length;
    const value = read(name, text, path);
    if (issues.length === before && !HEADER_VALUE.test(value))
      problem(
        path,
        "must be printable ASCII without line breaks, not empty, and with no space at either end",
      );
    if (taken("header", name)) problem(path, "is where a token is sent");
    return [name.toLowerCase(), value] as const;
  });
  let body: DescribedLogout["body"];
  if (logout.body !== undefined) {
    if (logout.method === "GET") problem(["body"], "is not sent with GET");
    const { form, json } = logout.body;
    body = readBody(
      form !== undefined ? { form } : { json },
      new Map(),
      (_name, { path }) => problem(path, LOGOUT_TEXT),
      problem,
    );
    writtenSecrets(
      form ?? json,
      ["body", form !== undefined ? "form" : "json"],
      (path) => problem(path, "must not be a secret"),
    );
  }
  return url === undefined
    ? undefined
    : {
        method: logout.method,
        url,
        headers,
        ...(body !== undefined && { body }),
      };
}

/** Finds a field called `password`, or the like, with a value of its own. */
function writtenSecrets(
  value: unknown,
  path: Path,
  problem: (path: Path, message: string) => void,
  depth = 0,
): void {
  if (typeof value !== "object" || value === null || depth > 32) return;
  for (const [key, member] of Object.entries(value)) {
    const at = [...path, Array.isArray(value) ? Number(key) : key];
    const written =
      typeof member === "number" ||
      (typeof member === "string" &&
        member !== "" &&
        readText(member).kind === "text");
    if (written && SECRET_FIELD.test(key)) problem(at, WRITTEN_SECRET);
    writtenSecrets(member, at, problem, depth + 1);
  }
}

/** A method and an address that no operation may have. */
export interface LoginAddress {
  readonly method: HttpMethod;
  readonly url: URL;
}

/** The calls the server makes itself. */
export interface LoginAddresses {
  readonly login: LoginAddress;
  readonly logout?: LoginAddress;
}

/** The addresses of login and logout, for a configuration that has a login. */
export function loginAddresses(
  ref: CredentialsRef | undefined,
  baseUrl: string | undefined,
): LoginAddresses | undefined {
  if (ref?.type !== LOGIN_CREDENTIALS || baseUrl === undefined)
    return undefined;
  const described = describeLogin(ref, baseUrl);
  if (!described.ok) return undefined;
  const { method, url, logout } = described.login;
  return {
    login: { method, url },
    ...(logout !== undefined && {
      logout: { method: logout.method, url: logout.url },
    }),
  };
}

/** The same for {@link BuildToolCatalogOptions}, with nothing when there is none. */
export function catalogLogin(
  ref: CredentialsRef | undefined,
  baseUrl: string | undefined,
): { login?: { addresses: LoginAddresses; baseUrl: string } } {
  const addresses = loginAddresses(ref, baseUrl);
  return addresses === undefined || baseUrl === undefined
    ? {}
    : { login: { addresses, baseUrl } };
}

/** A path as a server is likely to read it. */
function plainPath(url: URL): string {
  let path = url.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    // Not percent-encoded text: compared as it is.
  }
  return path.replace(/\/{2,}/g, "/").replace(/(?<=.)\/$/, "");
}

/** Which of the server's own calls a request is, if it is one. */
export function ownCall(
  { login, logout }: LoginAddresses,
  method: HttpMethod,
  url: URL,
): "login" | "logout" | undefined {
  if (isLogin(login, method, url)) return "login";
  return logout !== undefined && isLogin(logout, method, url)
    ? "logout"
    : undefined;
}

/**
 * Whether a request is the one at `address`. Its fixed query is part of its address: an
 * API with one path for everything tells its calls apart there.
 */
export function isLogin(
  address: LoginAddress,
  method: HttpMethod,
  url: URL,
): boolean {
  return (
    method === address.method &&
    url.origin === address.url.origin &&
    plainPath(url) === plainPath(address.url) &&
    [...address.url.searchParams].every(([name, value]) =>
      url.searchParams.getAll(name).includes(value),
    )
  );
}

/**
 * Whether an operation is the login or the logout, as far as that is known before a call:
 * its path has no variables, and what its query says is fixed.
 */
export function ownOperation(
  addresses: LoginAddresses,
  operation: Operation,
  baseUrl: string,
): "login" | "logout" | undefined {
  if (!isHttpOperation(operation) || /[{}]/.test(operation.pathTemplate))
    return undefined;
  const url = new URL(`${baseUrl}${operation.pathTemplate}`);
  for (const { name, value } of operation.described?.query ?? [])
    if (value !== undefined) url.searchParams.append(name, value);
  return ownCall(addresses, operation.method, url);
}
