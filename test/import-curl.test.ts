// `instant-mcp import curl` (specs/319-more-imports): what is written, what is
// refused, and that no value of the command gets out.
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ajv } from "ajv";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run } from "../src/cli/run.js";
import { CurlImportError, parseCurl } from "../src/curl/index.js";
import { shellWords } from "../src/curl/words.js";
import { loadOpenApiBytes } from "../src/openapi/index.js";
import type { JsonObject } from "../src/openapi/refs.js";
import { convertCollection } from "../src/postman/index.js";

const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8");
const FIXTURE = read("./fixtures/curl/create-pet.sh");
const DOCS = read("../docs/json-output.md");
const matchesSchema = new Ajv({
  strict: true,
  strictRequired: false,
  allowUnionTypes: true,
}).compile(JSON.parse(read("../schema/cli-output.v1.schema.json")) as object);

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "import-curl-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function cli(args: readonly string[], stdin: string[] = []) {
  let out = "";
  let err = "";
  const status = await run(
    ["import", ...args],
    { stdout: (t) => void (out += t), stderr: (t) => void (err += t) },
    {
      cwd: dir,
      env: {},
      stdin: (async function* () {
        await Promise.resolve();
        yield* stdin;
      })(),
    },
  );
  return { status, out, err };
}
const save = (command: string) => writeFileSync(join(dir, "c.sh"), command);

/** The one operation of a command, as the loader accepts it. */
function convert(command: string) {
  const converted = convertCollection(parseCurl(command));
  const bytes = new TextEncoder().encode(JSON.stringify(converted.document));
  expect(loadOpenApiBytes(bytes, "json").warnings).toEqual([]);
  const [[path, item] = ["", {}]] = Object.entries(
    converted.document["paths"] as Record<string, JsonObject>,
  );
  const [[method, operation] = ["", {}]] = Object.entries(item);
  const { parameters = [], requestBody } = operation as {
    parameters?: { name: string; in: string }[];
    requestBody?: { content: Record<string, { schema: unknown }> };
  };
  return {
    ...converted,
    call: `${method} ${path}`,
    parameters: parameters.map((it) => `${it.in} ${it.name}`),
    body: requestBody?.content,
  };
}
function failure(command: string): CurlImportError {
  try {
    parseCurl(command);
  } catch (error) {
    if (error instanceof CurlImportError) return error;
    throw error;
  }
  throw new Error("the command was accepted");
}

describe("the fixture with a secret in every place", () => {
  const SECRET = /secret|login-ana|ana-the-owner|\/home\/ana|AbCd1234|cHJveHk/;

  it("puts none in the file or on the terminal", async () => {
    save(FIXTURE);
    const { status, out, err } = await cli(["curl", "c.sh"]);
    expect(err).toBe("");
    expect(status).toBe(0);
    const file = readFileSync(join(dir, "openapi.yaml"), "utf8");
    expect(file + out).not.toMatch(SECRET);
    expect(file).toContain("Imported from a curl command by instant-mcp.");
    expect(file + out).not.toMatch(/postman|collection/i);
    expect(out).toContain("the header X-Api-Key, which carries a credential");
    expect(out).toContain("the header Cookie, which carries a credential");
    expect(out).toContain("2 sign-in option(s)");
    expect(out).toContain("The request goes to api.example.com.");
    expect(readdirSync(dir).sort()).toEqual(["c.sh", "openapi.yaml"]);
  });

  it("puts none in the JSON output, which has the fields of postman", async () => {
    const { status, out } = await cli(
      ["curl", "-", "--json", "--out", "api.json"],
      [FIXTURE.slice(0, 50), FIXTURE.slice(50)],
    );
    expect(status).toBe(0);
    expect(out).not.toMatch(SECRET);
    const doc = JSON.parse(out) as Record<string, unknown>;
    expect(matchesSchema(doc)).toBe(true);
    expect(doc).toMatchObject({
      ok: true,
      operations: 1,
      hosts: [{ host: "api.example.com", requests: 1 }],
      leftOut: [],
      scripts: 0,
      authBlocks: 2,
    });
  });

  it("has the operation", () => {
    const { call, parameters, body } = convert(FIXTURE);
    expect(call).toBe("post /v1/owners/{OWNER_ID}/pets/{pets_value}");
    expect(parameters).toEqual([
      "path OWNER_ID",
      "path pets_value",
      "query notify",
      "query page",
      "header X-Trace",
    ]);
    expect(body).toEqual({
      "application/json": {
        schema: {
          type: "object",
          properties: {
            name: { type: "string" },
            age: { type: "number" },
            password: { type: "string" },
            tags: { type: "array", items: { type: "string" } },
            note: { type: "string" },
          },
        },
      },
    });
  });

  it("puts none in an error either", async () => {
    for (const more of [
      "--hunter-secret-1",
      "-!secret",
      "https://b.example.com/secret",
      "-d @/home/ana/secret",
      "-H @secret",
      "--request-target /secret",
      "'secret",
      "-T secret",
      "-F password=secret",
      "--next secret",
      "\ncurl secret",
    ]) {
      const { status, out, err } = await cli(
        ["curl", "-", "--json"],
        [`curl https://ana:pw-secret@a.example.com/a ${more}`],
      );
      expect(status, more).toBe(1);
      expect(out + err, more).not.toMatch(SECRET);
      const doc = JSON.parse(out) as { errors: { code: string }[] };
      expect(matchesSchema(doc)).toBe(true);
      expect(DOCS).toContain(`\`${doc.errors[0]?.code}\``);
    }
  });
});

describe("the words of a command", () => {
  it.each<[string, string[]]>([
    ["a 'b c' \"d e\" f\\ g", ["a", "b c", "d e", "f g"]],
    ["a \\\n  b\\\r\n c", ["a", "b", "c"]],
    ["a'b'\"c\"d ''", ["abcd", ""]],
    [`"a\\"b\\\\c\\d\\\ne"`, ['a"b\\c\\de']],
    ["$'a\\n\\'\\x41\\u00e9\\101\\q\\U110000'", ["a\n'A\u00e9Aq\ufffd"]],
    ["$'\\ud83d\\ude00\\ud83d'", ["\u{1f600}\ufffd"]],
    [
      '$A "x${B}y" $"c" \'$D\' a$ $1',
      [...["{{A}}", "x{{B}}y", "c", "$D", "a$", "{{1}}"]],
    ],
    ["# note\n\na b#c ^d # end\n", ["a", "b#c", "^d"]],
    ["a >out b 2>&1 &>x c2>y | jq '.a; .b' \"$Q\" |\n less", ["a", "b", "c2"]],
    ["a;\n # done", ["a"]],
    ["a\\", ["a"]],
    ["", []],
  ])("reads %j", (text, words) => {
    expect(shellWords(text)).toEqual(words);
  });

  it.each([
    ["curl 'a", "a quote is not closed"],
    ['curl "a', "a quote is not closed"],
    ["curl $'a", "a quote is not closed"],
    ["curl $(id)", "only a shell"],
    ['curl "${A:-b}"', "only a shell"],
    ["curl `id`", "backtick"],
    ['curl "`id`"', "backtick"],
    ['curl ^"h/a^"', "Windows command prompt"],
    ["curl h/<id>", "outside quotes"],
    ["curl -d @- <<EOF\n{}\nEOF", "outside quotes"],
    ["curl h/a -d", "needs a value"],
  ])("refuses %j", (command, message) => {
    const error = failure(command);
    expect(error.code).toBe("unsupported-syntax");
    expect(error.message).toContain(message);
  });

  it.each([
    ["A=1; curl h/a", "several-commands"],
    ["curl h/a && curl h/b", "several-commands"],
    ["curl h/a | jq .\ncurl h/b", "several-commands"],
    ["curl h/a?b=1&c=2", "several-commands"],
    ["curl h/a h/b", "several-commands"],
    ["curl h/a --next h/b", "several-commands"],
    ["wget h/a", "not-a-curl-command"],
    ["", "not-a-curl-command"],
    ["curl --colour h/a", "unknown-option"],
    ["curl --get=x h/a", "unknown-option"],
    ["curl -sW h/a", "unknown-option"],
    ["curl -K conf h/a", "request-in-file"],
    ["curl --json @f h/a", "request-in-file"],
    ["curl --data-urlencode a@f h/a", "request-in-file"],
    ["curl ftp://h/a", "unsupported-url"],
    ["curl h/a --request-target /b", "unsupported-option"],
    ["curl h/a -I --no-head", "unsupported-option"],
  ])("refuses %j as %s", (command, code) => {
    expect(failure(command).code).toBe(code);
  });
});

describe("the request", () => {
  it.each([
    ["curl h/a", "get /a"],
    ["/usr/bin/curl -- h/a", "get /a"],
    ["% curl.exe --url=http://h/a", "get /a"],
    ["curl -XDELETE h/a", "delete /a"],
    ["curl -sSLI h/a", "head /a"],
    ["curl -d a=1 h/a", "post /a"],
    ["curl -X PUT -d a=1 h/a", "put /a"],
    ["curl -Gd a=1 h/a", "get /a"],
    ["curl h/a --get --no-get -d a=1", "post /a"],
    ["curl h/a --no-get --get -d a=1", "get /a"],
    ["curl --no-progress-meter -m 5 -o x -w '%{http_code}' h/a", "get /a"],
    [
      'curl "$BASE_URL/pets/<pet id>/:part/{x}"',
      "get /pets/{pet_id}/{part}/{x}",
    ],
  ])("%j is %s", (command, call) => {
    expect(convert(command).call).toBe(call);
  });

  it("joins data as curl does, and guesses its type", () => {
    const form = "application/x-www-form-urlencoded";
    const properties = (command: string, type = form) => {
      const { schema } = convert(command).body?.[type] as {
        schema: { properties: object };
      };
      return Object.entries(schema.properties).map(
        ([name, { type: is }]) => `${name} ${is}`,
      );
    };
    expect(
      properties("curl h/a -d 'a=1&b=x' --data-urlencode 'c d=e&f' -d g=true"),
    ).toEqual(["a number", "b string", "c d string", "g boolean"]);
    expect(
      properties(`curl h/a -H 'content-type: ${form}; charset=utf-8' -d a=1`),
    ).toEqual(["a number"]);
    const json = "application/json";
    expect(properties(`curl h/a -d '{"a": 1}'`, json)).toEqual(["a number"]);
    expect(
      properties(`curl h/a --json '{"a":' --json "$A, \\"b\\": \\"\\"}"`, json),
    ).toEqual(["a undefined", "b string"]);
    const merge = "application/merge-patch+json";
    expect(
      properties(
        `curl h/a --json '{"a":1}' -H 'Content-Type: ${merge}'`,
        merge,
      ),
    ).toEqual(["a number"]);
    expect(convert("curl h/a -d ''").body).toBeUndefined();
  });

  it("puts data in the query with --get", () => {
    expect(
      convert(
        "curl -G 'h/a?z=1#top' -d a=1 -d 'b=#2' --data-urlencode 'c=d&e' --url-query f=1 --url-query +g=2",
      ).parameters,
    ).toEqual([
      "query z",
      "query f",
      "query g",
      "query a",
      "query b",
      "query c",
    ]);
    expect(convert("curl h/a --url-query b=1").parameters).toEqual(["query b"]);
  });

  it("leaves out what a browser or curl adds, and headers that are not sent", () => {
    const { parameters, dropped } = convert(
      `curl h/a -H 'sec-ch-ua: "x"' -H 'Origin: https://h' -H 'DNT: 1' -A me -e https://h -H 'X-None:' -H 'X-Empty;' -H 'no colon' -H 'X-One: 1' -b jar.txt`,
    );
    expect(parameters).toEqual(["header X-Empty", "header X-One"]);
    expect(dropped).toEqual([]);
  });

  it("looks for a key given as a username, and keeps a plain username in a path", () => {
    expect(
      convert("curl -u key-without-digits: h/key-without-digits").call,
    ).toBe("get /{value}");
    expect(convert("curl -u admin h/admin").call).toBe("get /admin");
  });

  it.each([
    "-u admin:super-private -u admin:replacement",
    "-u super-private: -u admin:replacement",
    "--oauth2-bearer super-private --oauth2-bearer replacement",
    "-b s=super-private -b s=replacement",
    "--pass super-private --pass replacement",
    "-H 'X-Api-Key: super-private' -H 'X-Api-Key: replacement'",
    "-H 'Authorization: Bearer super-private' -H 'Authorization: Bearer x'",
  ])("looks for a credential that a later one replaces: %s", (options) => {
    const command = `curl h/super-private ${options}`;
    const converted = convert(command);
    expect(converted.call).toBe("get /{value}");
    expect(JSON.stringify(converted)).not.toContain("super-private");
    expect(converted.authBlocks).toBeLessThan(2);
  });

  it.each([
    ["-F a=b", "multipart form"],
    ["-T a.bin", "its body is a file"],
    ["-H 'Content-Type: text/plain' -d x", "not JSON"],
    ["-X COPY", "its method"],
  ])("leaves out a request with %s", async (more, reason) => {
    const { status, err } = await cli(["curl", "-"], [`curl h/a ${more}`]);
    expect(status).toBe(1);
    expect(err).toContain('no request can be imported: "the curl command": ');
    expect(err).toContain(reason);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("says when there is no URL", async () => {
    const { err } = await cli(["curl", "-"], ["curl -s"]);
    expect(err).toContain("it has no URL");
  });
});

describe("the command", () => {
  it("limits what it reads, and never replaces its input", async () => {
    save("curl h/a");
    const small = ["--max-document-bytes", "5"];
    for (const file of ["-", "c.sh"]) {
      const { status, err } = await cli(
        ["curl", file, ...small],
        ["curl", " h/a"],
      );
      expect(status).toBe(1);
      expect(err).toContain("the curl command is larger than 5 bytes");
    }
    const self = await cli(["curl", "c.sh", "--out", "c.sh", "--force"]);
    expect(self.err).toContain("--out is the curl command itself");
    expect(readFileSync(join(dir, "c.sh"), "utf8")).toBe("curl h/a");
  });

  it("refuses --host", async () => {
    const { status, err } = await cli(["curl", "c.sh", "--host", "h"]);
    expect(status).toBe(2);
    expect(err).toContain("--host is not used with curl");
  });
});
