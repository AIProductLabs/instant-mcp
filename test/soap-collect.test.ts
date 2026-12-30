// Which files of a WSDL are read, and from where (#302): the allowed and the
// refused path of each rule. The servers are local.
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  downloadWsdl,
  readWsdlFolder,
  WsdlCollectError,
} from "../src/soap/collect.js";
import { MAX_WSDL_FILES, resolveLocation } from "../src/soap/files.js";
import { readWsdl } from "../src/soap/wsdl.js";
import {
  startWsdlServer,
  wsdl,
  type WsdlAnswer,
  type WsdlServer,
} from "./helpers/wsdl.js";

const servers: WsdlServer[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});
async function server(answers: Record<string, WsdlAnswer> = {}) {
  const started = await startWsdlServer(answers);
  servers.push(started);
  return started;
}

const xsd = (body: string) =>
  `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:t">${body}</xs:schema>`;
/** A WSDL whose operation needs a type that `location` defines. */
const naming = (location: string) =>
  wsdl({
    schemas: `<xs:schema targetNamespace="urn:t"><xs:include schemaLocation="${location}"/><xs:element name="Op" type="t:T"/></xs:schema>`,
  });
const TYPE = xsd(
  '<xs:simpleType name="T"><xs:restriction base="xs:string"/></xs:simpleType>',
);

const get = (
  url: string,
  options: Partial<Parameters<typeof downloadWsdl>[1]> = {},
) =>
  downloadWsdl(url, {
    importOrigins: [],
    maxBytes: 1_000_000,
    timeoutMs: 5000,
    allowPrivateNetwork: true,
    ...options,
  });
const refusal = async (made: Promise<unknown>) => {
  const error = await made.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(WsdlCollectError);
  return error as WsdlCollectError;
};

describe("downloading", () => {
  it("follows each import once, also in a cycle, without a credential", async () => {
    const main = await server({
      "/s?wsdl": { body: naming("a.xsd") },
      "/a.xsd": { body: xsd('<xs:include schemaLocation="b.xsd"/>') },
      "/b.xsd": {
        body: TYPE.replace(
          "<xs:simpleType",
          '<xs:include schemaLocation="a.xsd"/><xs:simpleType',
        ),
      },
    });
    const files = await get(`${main.origin}/s?wsdl#part`);
    expect(files.files.map((f) => f.address)).toEqual([
      `${main.origin}/s?wsdl`,
      `${main.origin}/a.xsd`,
      `${main.origin}/b.xsd`,
    ]);
    expect(files.missing).toEqual([]);
    expect(readWsdl(files).operations).toHaveLength(1);
    expect(main.requests).toHaveLength(3);
    for (const { headers } of main.requests)
      expect(headers.authorization).toBeUndefined();
  });

  it("asks nothing of an origin that is not listed, and names it", async () => {
    const other = await server({ "/t.xsd": { body: TYPE } });
    const main = await server({
      "/s": { body: naming(`${other.origin}/t.xsd`) },
    });
    const without = await get(`${main.origin}/s`);
    expect(other.requests).toEqual([]);
    expect(without.missing).toEqual([
      {
        address: `${other.origin}/t.xsd`,
        reason: `its origin ${other.origin} is not allowed; list it in api.soap.importOrigins (--import-origin) to read it`,
      },
    ]);
    const [unusable] = readWsdl(without).unusable;
    expect(unusable?.rule).toContain('"T" of "urn:t" is not in the files');
    expect(unusable?.rule).toContain(other.origin);

    const files = await get(`${main.origin}/s`, {
      importOrigins: [other.origin],
    });
    expect(files.missing).toEqual([]);
    expect(readWsdl(files).operations).toHaveLength(1);
  });

  it("refuses a redirect to an origin that is not listed", async () => {
    const other = await server({ "/t.xsd": { body: TYPE } });
    const main = await server({
      "/s": { body: naming("t.xsd") },
      "/t.xsd": { status: 302, location: `${other.origin}/t.xsd` },
      "/moved": { status: 302, location: `${other.origin}/s` },
    });
    const files = await get(`${main.origin}/s`);
    expect(files.missing).toEqual([
      {
        address: `${main.origin}/t.xsd`,
        reason: "it redirects to an address that is not allowed",
      },
    ]);
    expect((await refusal(get(`${main.origin}/moved`))).code).toBe(
      "redirect-refused",
    );
    expect(other.requests).toEqual([]);
  });

  it("resolves from where a redirect ended, and finds it again", async () => {
    const main = await server({
      "/s": { status: 302, location: "/deep/s" },
      "/deep/s": { body: naming("t.xsd") },
      "/deep/t.xsd": { body: TYPE },
    });
    const files = await get(`${main.origin}/s`);
    expect(files.files.map((f) => [f.address, f.base])).toEqual([
      [`${main.origin}/s`, `${main.origin}/deep/s`],
      [`${main.origin}/deep/t.xsd`, undefined],
    ]);
    expect(readWsdl(files).operations).toHaveLength(1);
  });

  it("refuses a private address and plain http without the flag", async () => {
    const main = await server({ "/s": { body: naming("t.xsd") } });
    for (const url of [`${main.origin}/s`, "https://127.0.0.1:9/s"])
      await refusal(get(url, { allowPrivateNetwork: false }));
    expect(main.requests).toEqual([]);
  });

  it("records a file that is not there, or that has a DOCTYPE, as a gap", async () => {
    const main = await server({
      "/s": { body: naming("t.xsd") },
    });
    expect((await get(`${main.origin}/s`)).missing).toEqual([
      {
        address: `${main.origin}/t.xsd`,
        reason: "the server did not answer with the file",
      },
    ]);
    main.answers["/t.xsd"] = {
      body: `<!DOCTYPE xs:schema [<!ENTITY x SYSTEM "file:///etc/passwd">]>${TYPE}`,
    };
    const { missing } = await get(`${main.origin}/s`);
    expect(missing[0]?.reason).toContain("DOCTYPE");
  });

  it("needs the WSDL itself", async () => {
    const main = await server({ "/bad": { body: "<html>" } });
    expect((await refusal(get(`${main.origin}/none`))).code).toBe(
      "http-status",
    );
    expect((await refusal(get(`${main.origin}/bad`))).code).toBe("parse-error");
    expect((await refusal(get("not a url"))).code).toBe("invalid-url");
  });

  it("stops at the size of all files together, and at the number of files", async () => {
    const body = naming("t.xsd");
    const main = await server({
      "/s": { body },
      "/t.xsd": { body: TYPE },
      "/many": {
        body: wsdl({
          schemas: xsd(
            Array.from(
              { length: MAX_WSDL_FILES },
              (_, i) => `<xs:include schemaLocation="${i}.xsd"/>`,
            ).join(""),
          ),
        }),
      },
    });
    const size = Buffer.byteLength(body) + Buffer.byteLength(TYPE);
    expect(
      (await get(`${main.origin}/s`, { maxBytes: size })).files,
    ).toHaveLength(2);
    expect(
      (await refusal(get(`${main.origin}/s`, { maxBytes: size - 1 }))).code,
    ).toBe("too-large");
    expect((await refusal(get(`${main.origin}/many`))).code).toBe(
      "limit-exceeded",
    );
  });

  it("reads the character set of the answer", async () => {
    const main = await server({
      "/s": {
        type: "text/xml; charset=iso-8859-1",
        body: Buffer.from(
          wsdl({ schemas: "", extra: "<!-- caf\u00e9 -->" }),
          "latin1",
        ),
      },
    });
    expect((await get(`${main.origin}/s`)).files[0]?.text).toContain(
      "caf\u00e9",
    );
  });
});

describe("xml:base", () => {
  /** `naming`, with a base on the schema and one on the include. */
  const based = (outer: string, inner: string, location: string) =>
    naming(location)
      .replace("<xs:schema ", `<xs:schema xml:base="${outer}" `)
      .replace("<xs:include ", `<xs:include xml:base="${inner}" `);

  it("moves where a reference starts, when collected and when read", async () => {
    const main = await server({
      "/s": { body: based("xsd/", "v1/", "t.xsd") },
      "/t.xsd": { body: xsd("") },
      // Its own reference starts from where it is, not from the bases above.
      "/xsd/v1/t.xsd": {
        body: xsd('<xs:include schemaLocation="more.xsd"/>'),
      },
      "/xsd/v1/more.xsd": { body: TYPE },
    });
    const files = await get(`${main.origin}/s`);
    expect(files.files.map((f) => f.address)).toEqual([
      `${main.origin}/s`,
      `${main.origin}/xsd/v1/t.xsd`,
      `${main.origin}/xsd/v1/more.xsd`,
    ]);
    expect(files.missing).toEqual([]);
    expect(readWsdl(files).operations).toHaveLength(1);
  });

  it("applies to the import of a WSDL, from the root element", async () => {
    const main = await server({
      "/s": {
        body: wsdl({
          schemas: "",
          extra: '<wsdl:import namespace="urn:t" location="a.wsdl"/>',
        }).replace("<wsdl:definitions ", '<wsdl:definitions xml:base="in/" '),
      },
      "/in/a.wsdl": { body: naming("t.xsd") },
      "/in/t.xsd": { body: TYPE },
    });
    const files = await get(`${main.origin}/s`);
    expect(files.missing).toEqual([]);
    expect(readWsdl(files).operations).toHaveLength(1);
  });

  it("asks nothing of another origin unless it is listed", async () => {
    const other = await server({ "/x/t.xsd": { body: TYPE } });
    const main = await server({
      "/s": { body: based(`${other.origin}/x/`, "", "t.xsd") },
      "/t.xsd": { body: TYPE },
    });
    const without = await get(`${main.origin}/s`);
    expect(other.requests).toEqual([]);
    expect(main.requests).toHaveLength(1);
    expect(without.missing[0]).toMatchObject({
      address: `${other.origin}/x/t.xsd`,
    });
    expect(without.missing[0]?.reason).toContain("is not allowed");
    expect(readWsdl(without).operations).toEqual([]);
    const files = await get(`${main.origin}/s`, {
      importOrigins: [other.origin],
    });
    expect(readWsdl(files).operations).toHaveLength(1);
  });

  it("does not leave the folder of a local WSDL", async () => {
    const dir = mkdtempSync(join(tmpdir(), "instant-mcp-soap-"));
    dirs.push(dir);
    mkdirSync(join(dir, "in", "xsd"), { recursive: true });
    writeFileSync(join(dir, "t.xsd"), TYPE);
    writeFileSync(join(dir, "in", "t.xsd"), TYPE);
    writeFileSync(join(dir, "in", "xsd", "t.xsd"), TYPE);
    const read = (outer: string, inner: string) => {
      writeFileSync(join(dir, "in", "s.wsdl"), based(outer, inner, "t.xsd"));
      return readWsdlFolder(join(dir, "in", "s.wsdl"), 1e5);
    };
    const files = await read("xsd/", "");
    expect(files.files.map((f) => f.address)).toEqual(["s.wsdl", "xsd/t.xsd"]);
    expect(readWsdl(files).operations).toHaveLength(1);
    for (const [outer, inner, why] of [
      ["xsd/", "../../", "leaves the folder"],
      ["/etc/", "", "its xml:base is not a relative path"],
      ["https://example.com/", "xsd/", "its xml:base is a URL"],
      ["%zz/", "", "its xml:base is not a valid path"],
    ] as const) {
      const { files, missing } = await read(outer, inner);
      expect(files).toHaveLength(1);
      expect(missing[0]?.reason).toContain(why);
      expect(readWsdl({ files, missing }).operations).toEqual([]);
    }
  });

  it.each([
    [["xsd/"], "t.xsd", "a/xsd/t.xsd"],
    [["xsd"], "t.xsd", "a/t.xsd"],
    [["xsd/x.xsd"], "t.xsd", "a/xsd/t.xsd"],
    [[".."], "t.xsd", "t.xsd"],
    [["b/c/", ".."], "t.xsd", "a/b/t.xsd"],
    [["."], "t.xsd", "a/t.xsd"],
    [["b/", ""], "../t.xsd", "a/t.xsd"],
  ])("resolves %j then %s as a path as it does as a URL", (bases, to, path) => {
    expect(resolveLocation("a/s.wsdl", to, bases)).toEqual({ address: path });
    expect(resolveLocation("https://h.example/a/s.wsdl", to, bases)).toEqual({
      address: `https://h.example/${path}`,
    });
  });

  it("refuses a base that is no URL, never as the address of another file", () => {
    const to = "https://h.example/t.xsd";
    const refused = resolveLocation("https://h.example/s", to, ["http://["]);
    expect(refused).toMatchObject({
      refused: "its xml:base is not a valid URL",
    });
    expect(refused.address).not.toBe(to);
    // The address of a file in a snapshot that something else wrote.
    expect(resolveLocation("http://[", "t.xsd")).toMatchObject({
      refused: "its address is not a valid URL",
    });
  });
});

describe("a local WSDL", () => {
  function folder(files: Record<string, string>) {
    const dir = mkdtempSync(join(tmpdir(), "instant-mcp-soap-"));
    dirs.push(dir);
    mkdirSync(join(dir, "in", "xsd"), { recursive: true });
    for (const [name, text] of Object.entries(files))
      writeFileSync(join(dir, name), text);
    return dir;
  }

  it("is read with the files of its folder", async () => {
    const dir = folder({
      "in/s.wsdl": naming("xsd/t.xsd"),
      "in/xsd/t.xsd": TYPE,
    });
    const files = await readWsdlFolder(join(dir, "in", "s.wsdl"), 100_000);
    expect(files.files.map((f) => f.address)).toEqual(["s.wsdl", "xsd/t.xsd"]);
    expect(files.missing).toEqual([]);
  });

  it("can import another WSDL, whose own files are read from where it is", async () => {
    const dir = folder({
      "in/s.wsdl": wsdl({
        schemas: "",
        extra:
          '<wsdl:import namespace="urn:t" location="xsd/a.wsdl"/><wsdl:import namespace="urn:n"/>',
      }),
      "in/xsd/a.wsdl": naming("t.xsd"),
      "in/xsd/t.xsd": TYPE,
    });
    const files = await readWsdlFolder(join(dir, "in", "s.wsdl"), 100_000);
    expect(files.files.map((f) => f.address)).toEqual([
      "s.wsdl",
      "xsd/a.wsdl",
      "xsd/t.xsd",
    ]);
    expect(readWsdl(files).operations).toHaveLength(1);
  });

  it("does not read what is not a regular file", async () => {
    const dir = join(folder({ "in/s.wsdl": naming("xsd") }), "in");
    const { missing } = await readWsdlFolder(join(dir, "s.wsdl"), 100_000);
    expect(missing).toEqual([{ address: "xsd", reason: "it is not a file" }]);
    expect((await refusal(readWsdlFolder(join(dir, "xsd"), 100))).code).toBe(
      "not-a-file",
    );
  });

  it("does not leave the folder, by its path or by a link", async () => {
    const dir = folder({
      "secret.xsd": TYPE,
      "in/s.wsdl": naming("../secret.xsd"),
    });
    const read = () => readWsdlFolder(join(dir, "in", "s.wsdl"), 100_000);
    const reason = "its path leaves the folder of the WSDL";
    expect(await read()).toMatchObject({
      files: [{ address: "s.wsdl" }],
      missing: [{ address: "../secret.xsd", reason }],
    });
    writeFileSync(join(dir, "in", "s.wsdl"), naming("link.xsd"));
    symlinkSync(join(dir, "secret.xsd"), join(dir, "in", "link.xsd"));
    expect((await read()).missing).toEqual([{ address: "link.xsd", reason }]);
  });

  it("downloads nothing, and says what to do", async () => {
    const other = await server({ "/t.xsd": { body: TYPE } });
    const dir = folder({ "in/s.wsdl": naming(`${other.origin}/t.xsd`) });
    const { missing } = await readWsdlFolder(join(dir, "in", "s.wsdl"), 1e5);
    expect(missing[0]?.reason).toContain("save it there");
    expect(other.requests).toEqual([]);
  });

  it("must be there and fit", async () => {
    const dir = folder({ "in/s.wsdl": naming("gone.xsd") });
    const path = join(dir, "in", "s.wsdl");
    expect((await readWsdlFolder(path, 1e5)).missing).toEqual([
      { address: "gone.xsd", reason: "the file does not exist" },
    ]);
    expect((await refusal(readWsdlFolder(path, 10))).code).toBe("too-large");
    for (const none of [
      join(dir, "in", "x"),
      join(dir, "no", "x"),
      join(dir, "in"),
    ])
      expect((await refusal(readWsdlFolder(none, 1e5))).message).toContain(
        "cannot read the WSDL",
      );
  });
});
