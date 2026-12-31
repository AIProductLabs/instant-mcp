// The signer alone (specs/276-signed-requests): AWS's own published cases,
// then special characters compared with botocore, AWS's Python library. Where
// both come from is in test/fixtures/aws-sigv4/README.md.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AwsCredentialProvider } from "../../src/executor/aws-credentials.js";
import {
  authorize,
  awsTime,
  canonicalPath,
  canonicalRequest,
  sha256Hex,
  signRequest,
} from "../../src/executor/aws-sigv4.js";
import {
  ApiExecutor,
  EnvCredentialProvider,
  type HttpRequest,
} from "../../src/executor/index.js";
import type { NormalizedOperation } from "../../src/openapi/index.js";
import { httpSettings, operation, param } from "./helpers.js";

function fixture<T>(name: string): T {
  const dir = join(import.meta.dirname, "..", "fixtures", "aws-sigv4");
  return JSON.parse(readFileSync(join(dir, name), "utf8")) as T;
}

interface SuiteCase {
  name: string;
  normalize: boolean;
  signBody: boolean;
  sessionToken?: string;
  omitSessionToken?: boolean;
  request: string;
  canonicalRequest: string;
  stringToSign: string;
  signature: string;
}

const KEYS = {
  accessKeyId: "AKIDEXAMPLE",
  secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
};

/** An HTTP request as a suite file writes it. */
function readRequest(text: string) {
  const [head = "", body = ""] = text.split(/\n\n/);
  const [first = "", ...lines] = head.split("\n");
  // A path may have a space: the method is the first word, the version the last.
  const [, method = "", target = ""] =
    /^(\S+) (.*) HTTP\/1\.1$/.exec(first) ?? [];
  const [path = "", query = ""] = target.split("?");
  const headers: [string, string][] = [];
  for (const line of lines.filter((l) => l !== "")) {
    const last = headers.at(-1);
    if (/^\s/.test(line) && last !== undefined) last[1] += ` ${line}`;
    else {
      const at = line.indexOf(":");
      headers.push([line.slice(0, at), line.slice(at + 1)]);
    }
  }
  return { method, path, query, headers, body };
}

describe("AWS's published test suite", () => {
  const suite = fixture<SuiteCase[]>("aws-suite.json");

  it("has all 38 cases", () => {
    expect(new Set(suite.map((c) => c.name)).size).toBe(38);
  });

  it.each(suite)("$name", (c) => {
    const time = "20150830T123600Z";
    const { method, path, query, headers, body } = readRequest(c.request);
    const bodyHash = sha256Hex(body);
    headers.push(["X-Amz-Date", time]);
    if (c.sessionToken !== undefined && c.omitSessionToken !== true)
      headers.push(["X-Amz-Security-Token", c.sessionToken]);
    if (c.signBody) headers.push(["X-Amz-Content-Sha256", bodyHash]);
    const request = {
      method,
      path: canonicalPath(path, { encodeAgain: true, normalize: c.normalize }),
      query,
      headers,
      bodyHash,
    };
    expect(canonicalRequest(request).text).toBe(c.canonicalRequest);
    const scope = { region: "us-east-1", service: "service" };
    const signed = authorize(request, KEYS, scope, time);
    expect(signed.stringToSign).toBe(c.stringToSign);
    expect(signed.signature).toBe(c.signature);
    expect(signed.authorization).toContain(`Signature=${c.signature}`);
  });
});

interface Compared {
  signedBy: string;
  time: string;
  baseUrl: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  cases: {
    name: string;
    service: string;
    key: string;
    query?: Record<string, string>;
    body?: string;
    contentType?: string;
    sessionToken?: string;
    authorization: string;
  }[];
}

describe("special characters, as botocore signs them", () => {
  const data = fixture<Compared>("special-characters.json");

  // From the arguments of a tool to the request the HTTP client is given, so
  // the encoding is the one that is sent.
  it.each(data.cases)("$name", async (c) => {
    const sent: HttpRequest[] = [];
    const env = {
      SECRET: data.secretAccessKey,
      ...(c.sessionToken !== undefined && { TOKEN: c.sessionToken }),
    };
    const executor = new ApiExecutor({
      baseUrl: data.baseUrl,
      http: httpSettings(),
      credentialProvider: new AwsCredentialProvider(
        {
          type: "aws-sigv4",
          region: data.region,
          service: c.service,
          accessKeyId: data.accessKeyId,
          env: "SECRET",
          ...(c.sessionToken !== undefined && { sessionTokenEnv: "TOKEN" }),
        },
        (source) =>
          new EnvCredentialProvider(
            { type: "header", header: "part", env: source.env ?? "" },
            env,
          ),
        () => Date.parse(data.time),
      ),
      httpClient: {
        send: (request) => {
          sent.push(request);
          return Promise.resolve({
            status: 200,
            statusText: "OK",
            headers: {},
            body: new Uint8Array(),
            truncated: false,
          });
        },
      },
    });
    const op = operation({
      pathTemplate: "/items/{key}",
      parameters: [
        param("key", "path"),
        ...Object.keys(c.query ?? {}).map((name) => param(name, "query")),
      ],
      ...(c.body !== undefined && {
        method: "POST",
        requestBody: {
          required: true,
          contentType: c.contentType,
          schema: { type: "object" },
        },
      }),
    } as Partial<NormalizedOperation>);
    const result = await executor.execute(op, {
      path: { key: c.key },
      ...(c.query !== undefined && { query: c.query }),
      ...(c.body !== undefined && { body: JSON.parse(c.body) as unknown }),
    });
    expect(result.ok, result.body).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.headers["authorization"]).toBe(c.authorization);
  });
});

describe("signRequest", () => {
  const request = (url: string, more: Partial<HttpRequest> = {}) => ({
    method: "GET" as const,
    url: new URL(url),
    headers: {},
    timeoutMs: 1,
    maxResponseBytes: 1,
    ...more,
  });
  const signed = (url: string, service = "sqs", more = {}) =>
    signRequest(request(url, more), KEYS, { region: "r", service }, 0).request;

  it("signs the type and every x-amz header, and no other", () => {
    const { headers } = signed("https://a.example/", "sqs", {
      headers: {
        accept: "*/*",
        "user-agent": "x",
        "content-type": "text/plain",
        "x-amz-target": "T.Do",
      },
    });
    expect(headers["authorization"]).toContain(
      "SignedHeaders=content-type;host;x-amz-date;x-amz-target,",
    );
    expect(headers["x-amz-date"]).toBe("19700101T000000Z");
    expect(headers["accept"]).toBe("*/*");
  });

  const hashHeader = (service: string, body?: string) =>
    signed("https://a.example/", service, {
      ...(body !== undefined && { body: new TextEncoder().encode(body) }),
    }).headers["x-amz-content-sha256"];

  it.each(["s3", "s3express", "s3-outposts", "s3-object-lambda", "aoss"])(
    "sends the hash of the body to %s, also without a body",
    (service) => {
      expect(hashHeader(service, "abc")).toBe(sha256Hex("abc"));
      expect(hashHeader(service)).toBe(sha256Hex(""));
      expect(
        signed("https://a.example/", service).headers["authorization"],
      ).toContain("SignedHeaders=host;x-amz-content-sha256;x-amz-date,");
    },
  );

  it("tells VPC Lattice that the body is not signed, and signs that text", () => {
    expect(hashHeader("vpc-lattice-svcs", "abc")).toBe("UNSIGNED-PAYLOAD");
    const authorization = (body: string) =>
      signed("https://a.example/", "vpc-lattice-svcs", {
        body: new TextEncoder().encode(body),
      }).headers["authorization"];
    expect(authorization("abc")).toBe(authorization("other"));
  });

  it("sends no hash to a service that does not ask for it", () => {
    for (const service of ["sqs", "es", "execute-api", "lambda"])
      expect(hashHeader(service, "abc")).toBeUndefined();
  });

  it("signs the path of OpenSearch Serverless by the common rule", () => {
    const url = "https://a.example/logs*%20a/_search";
    const headers = {
      host: "a.example",
      "x-amz-content-sha256": sha256Hex(""),
      "x-amz-date": "19700101T000000Z",
    };
    const expected = (path: string, service: string) =>
      authorize(
        {
          method: "GET",
          path,
          query: "",
          headers: Object.entries(headers),
          bodyHash: sha256Hex(""),
        },
        KEYS,
        { region: "r", service },
        "19700101T000000Z",
      ).authorization;
    expect(signed(url, "aoss").headers["authorization"]).toBe(
      expected("/logs%2A%2520a/_search", "aoss"),
    );
    expect(signed(url, "s3-outposts").headers["authorization"]).toBe(
      expected("/logs%2A%20a/_search", "s3-outposts"),
    );
  });

  it("changes neither the address nor the body that is sent", () => {
    const url = "https://a.example:8443/a%20(b)//c?b=2&a=(1)&&c";
    const body = new TextEncoder().encode("abc");
    const out = signed(url, "sqs", { body });
    expect(out.url.href).toBe(url);
    expect(out.body).toBe(body);
  });

  it("reads an address of a redirect that is not well encoded", () => {
    // "%" alone, bytes that are not UTF-8, a "+", and a "%2f" in a key.
    expect(
      canonicalPath("/a%2fb%zz%ff+", { encodeAgain: false, normalize: false }),
    ).toBe("/a/b%25zz%FF%2B");
    expect(
      canonicalRequest({
        method: "GET",
        path: "/",
        query: "b=%ff&b=%&a=1+2&a",
        headers: [],
        bodyHash: "",
      }).text.split("\n")[2],
    ).toBe("a=&a=1%2B2&b=%25&b=%FF");
  });

  it("writes the time without milliseconds", () => {
    expect(awsTime(Date.parse("2026-01-02T03:04:05.678Z"))).toBe(
      "20260102T030405Z",
    );
  });
});
