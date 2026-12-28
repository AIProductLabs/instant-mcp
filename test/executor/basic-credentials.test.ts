// `credentials.type: basic` in the executor (specs/265-basic-credentials):
// what is sent, what is redacted, and when a changed value is used.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BasicCredentialsRef } from "../../src/config/index.js";
import {
  ApiExecutor,
  credentialProviderFor,
  echoedForms,
  KEYCHAIN_REREAD_MS,
  type ExecutionLogEntry,
} from "../../src/executor/index.js";
import { MemoryKeychain } from "../helpers/keychain.js";
import {
  httpSettings,
  operation,
  startServer,
  textOf,
  type TestServer,
} from "./helpers.js";

const signal = new AbortController().signal;
const servers: TestServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});
async function server(...args: Parameters<typeof startServer>) {
  const s = await startServer(...args);
  servers.push(s);
  return s;
}

const ACCOUNT: BasicCredentialsRef = {
  type: "basic",
  username: "account-7",
  env: "PASSWORD",
};
const KEY_ONLY: BasicCredentialsRef = {
  type: "basic",
  usernameEnv: "KEY",
  emptyPassword: true,
};

async function sent(ref: BasicCredentialsRef, env: Record<string, string>) {
  const answer = await credentialProviderFor(ref, env).resolve({ signal });
  return "headers" in answer ? answer.headers["authorization"] : answer;
}

describe("what a basic credential sends", () => {
  it("is the example of RFC 7617", async () => {
    expect(
      await sent({ ...ACCOUNT, username: "Aladdin" } as BasicCredentialsRef, {
        PASSWORD: "open sesame",
      }),
    ).toBe("Basic QWxhZGRpbjpvcGVuIHNlc2FtZQ==");
  });

  it("encodes as UTF-8, as the RFC's second example", async () => {
    expect(
      await sent({ ...ACCOUNT, username: "test" } as BasicCredentialsRef, {
        PASSWORD: "123£",
      }),
    ).toBe("Basic dGVzdDoxMjPCow==");
    expect(
      await sent(
        { type: "basic", usernameEnv: "U", env: "P" },
        { U: "zoë", P: "пароль🔑" },
      ),
    ).toBe(`Basic ${Buffer.from("zoë:пароль🔑", "utf8").toString("base64")}`);
  });

  it("keeps a colon in the password", async () => {
    expect(await sent(ACCOUNT, { PASSWORD: "a:b" })).toBe(
      `Basic ${Buffer.from("account-7:a:b").toString("base64")}`,
    );
  });

  it("sends an empty password or username only when that is stated", async () => {
    expect(await sent(KEY_ONLY, { KEY: "k-1" })).toBe(
      `Basic ${Buffer.from("k-1:").toString("base64")}`,
    );
    expect(
      await sent({ ...ACCOUNT, username: "" } as BasicCredentialsRef, {
        PASSWORD: "p-1",
      }),
    ).toBe(`Basic ${Buffer.from(":p-1").toString("base64")}`);
    expect(await sent(ACCOUNT, { PASSWORD: "" })).toEqual({
      unavailable: "env-unset",
      env: "PASSWORD",
    });
    expect(await sent(KEY_ONLY, {})).toEqual({
      unavailable: "env-unset",
      env: "KEY",
    });
  });

  it("refuses a value that became one HTTP Basic cannot carry", async () => {
    expect(await sent(KEY_ONLY, { KEY: "a:b" })).toEqual({
      unavailable: "env-invalid",
      env: "KEY",
    });
    expect(await sent(ACCOUNT, { PASSWORD: "line\n" })).toEqual({
      unavailable: "env-invalid",
      env: "PASSWORD",
    });
    const keychain = new MemoryKeychain({ "a/user": "a:b", "a/pass": "p" });
    expect(
      await credentialProviderFor(
        { type: "basic", usernameKeychain: "a/user", keychain: "a/pass" },
        {},
        keychain,
      ).resolve({ signal }),
    ).toEqual({ unavailable: "keychain-invalid", keychain: "a/user" });
  });
});

describe("calls with a basic credential", () => {
  const run = async (
    ref: BasicCredentialsRef,
    env: Record<string, string>,
    body: (authorization: string) => unknown,
    status = 200,
  ) => {
    const api = await server((req, res) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body(req.headers.authorization ?? "")));
    });
    const log: ExecutionLogEntry[] = [];
    const executor = new ApiExecutor({
      baseUrl: api.origin,
      http: httpSettings(),
      credentialProvider: credentialProviderFor(ref, env),
      logger: { log: (entry) => void log.push(entry) },
    });
    const result = await executor.execute(operation(), {});
    return { api, text: textOf(result), log: JSON.stringify(log) };
  };
  const echo = (authorization: string) => {
    const encoded = authorization.slice("Basic ".length);
    const pair = Buffer.from(encoded, "base64").toString("utf8");
    return {
      header: authorization,
      encoded,
      urlEncoded: encodeURIComponent(encoded),
      pair,
      username: pair.slice(0, pair.indexOf(":")),
      password: pair.slice(pair.indexOf(":") + 1),
    };
  };

  it.each([
    ["ASCII", "s3cret-pass-41"],
    ["non-ASCII", "pässwörd-🔑-41"],
    ['a quote and "\\"', 'pa"ss\\word-41'],
  ])(
    "redacts the password, the pair and its base64 form: %s",
    async (_name, password) => {
      for (const status of [200, 403]) {
        const { api, text, log } = await run(
          ACCOUNT,
          { PASSWORD: password },
          echo,
          status,
        );
        const pair = `account-7:${password}`;
        const encoded = Buffer.from(pair).toString("base64");
        expect(api.requests[0]?.headers.authorization).toBe(`Basic ${encoded}`);
        for (const form of [
          password,
          JSON.stringify(password).slice(1, -1),
          pair,
          encoded,
          encodeURIComponent(encoded),
        ]) {
          expect(text).not.toContain(form);
          expect(log).not.toContain(form);
        }
        expect(text).toContain('"password":"[REDACTED]"');
        // Written in the file, so not a secret.
        expect(text).toContain('"username":"account-7"');
      }
    },
  );

  it("redacts a username that came from a variable", async () => {
    const { text } = await run(KEY_ONLY, { KEY: "key-as-user-52" }, echo);
    expect(text).not.toContain("key-as-user-52");
    expect(text).not.toContain(
      Buffer.from("key-as-user-52:").toString("base64"),
    );
    expect(text).toContain('"username":"[REDACTED]"');
  });

  it("does not follow a redirect to another origin with it", async () => {
    const other = await server((_req, res) => res.end("{}"));
    const api = await server((_req, res) => {
      res.writeHead(302, { location: `${other.origin}/pets` });
      res.end();
    });
    const result = await new ApiExecutor({
      baseUrl: api.origin,
      http: httpSettings(),
      credentialProvider: credentialProviderFor(ACCOUNT, { PASSWORD: "p-1" }),
    }).execute(operation(), {});
    expect(result.errorCode).toBe("redirect-refused");
    expect(other.requests).toHaveLength(0);
  });

  it("says which variable cannot be sent, and not its value", async () => {
    const { api, text } = await run(KEY_ONLY, { KEY: "user:pass-9" }, echo);
    expect(api.requests).toHaveLength(0);
    expect(text).toContain("credential-unavailable");
    expect(text).toContain("KEY");
    expect(text).not.toContain("pass-9");
  });
});

describe("a basic credential from the keychain", () => {
  const REF: BasicCredentialsRef = {
    type: "basic",
    usernameKeychain: "api/user",
    keychain: "api/pass",
  };

  it("lists nothing before it is read, then every form", async () => {
    const provider = credentialProviderFor(
      REF,
      {},
      new MemoryKeychain({ "api/user": "u-1", "api/pass": "p-1" }),
    );
    expect(provider.secrets({})).toEqual([]);
    await provider.resolve({ signal });
    expect(provider.secrets({})).toEqual([
      "u-1",
      "p-1",
      "u-1:p-1",
      Buffer.from("u-1:p-1").toString("base64"),
    ]);
  });

  it("is read again after a 401, and says whether it changed", async () => {
    const keychain = new MemoryKeychain({
      "api/user": "u-1",
      "api/pass": "p-1",
    });
    // The provider keeps the clock it was made with.
    const clock = { ahead: 0 };
    const now = Date.now;
    const spy = vi
      .spyOn(Date, "now")
      .mockImplementation(() => now() + clock.ahead);
    const provider = credentialProviderFor(REF, {}, keychain);
    const refused = await provider.resolve({ signal });
    if (!("headers" in refused)) throw new Error("expected a credential");
    keychain.entries.set("api/pass", "p-2");
    // Read a moment ago: not read again for every refused call.
    expect(await provider.invalidate?.({ signal, refused })).toBe(false);

    clock.ahead = KEYCHAIN_REREAD_MS;
    try {
      expect(await provider.invalidate?.({ signal, refused })).toBe(true);
      const reads = keychain.reads;
      // A second call refused with the old pair: it was replaced already.
      expect(await provider.invalidate?.({ signal, refused })).toBe(true);
      expect(keychain.reads).toBe(reads);
      expect(await provider.resolve({ signal })).toEqual({
        headers: {
          authorization: `Basic ${Buffer.from("u-1:p-2").toString("base64")}`,
        },
      });
    } finally {
      spy.mockRestore();
    }
  });

  it("has nothing to replace when it comes from variables", async () => {
    const provider = credentialProviderFor(ACCOUNT, { PASSWORD: "p" });
    const refused = await provider.resolve({ signal });
    if (!("headers" in refused)) throw new Error("expected a credential");
    expect(await provider.invalidate?.({ signal, refused })).toBe(false);
  });
});

describe("echoedForms", () => {
  it("takes the scheme off, and HTTP Basic apart", () => {
    expect(echoedForms("plain-key")).toEqual(["plain-key"]);
    expect(echoedForms("Bearer t-1")).toEqual(["Bearer t-1", "t-1"]);
    expect(echoedForms("Basic dTpwOjE=")).toEqual([
      "Basic dTpwOjE=",
      "dTpwOjE=",
      "u:p:1",
      "p:1",
    ]);
  });
});
