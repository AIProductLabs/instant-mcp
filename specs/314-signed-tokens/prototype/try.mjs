// Throwaway prototype for #314. Run: npm run build && node specs/314-signed-tokens/prototype/try.mjs
import crypto from "node:crypto";
import http from "node:http";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Provider from "oidc-provider";
import { SignJWT, jwtVerify, createLocalJWKSet } from "jose";
import { secretValueProblem } from "../../../dist/keychain/index.js";

const say = (...a) => console.log(...a);
const MARK = "SECRETMARKER";
const attempt = (f) => {
  try {
    return ["ok", f()];
  } catch (e) {
    return ["error", e];
  }
};
const pair = (t, o) => crypto.generateKeyPairSync(t, o);
const rsa = pair("rsa", { modulusLength: 2048 });
const rsa4 = pair("rsa", { modulusLength: 4096 });
const weak = pair("rsa", { modulusLength: 1024 });
const p256 = pair("ec", { namedCurve: "P-256" });
const p384 = pair("ec", { namedCurve: "P-384" });
const k1 = pair("ec", { namedCurve: "secp256k1" });
const ed = pair("ed25519");
const pem = (k, type = "pkcs8") => k.export({ type, format: "pem" });
const body = (k) =>
  k.export({ type: "pkcs8", format: "der" }).toString("base64");

say("P1 forms createPrivateKey reads");
const forms = {
  "PKCS#8 RSA": pem(rsa.privateKey),
  "PKCS#1 RSA": pem(rsa.privateKey, "pkcs1"),
  "PKCS#8 P-256": pem(p256.privateKey),
  "SEC1 P-256": pem(p256.privateKey, "sec1"),
  "PKCS#8 Ed25519": pem(ed.privateKey),
  encrypted: rsa.privateKey.export({
    type: "pkcs8",
    format: "pem",
    cipher: "aes-256-cbc",
    passphrase: "x",
  }),
  "public key": rsa.publicKey.export({ type: "spki", format: "pem" }),
  "\\n written as two characters": pem(rsa.privateKey).replaceAll("\n", "\\n"),
  "lines joined with spaces": pem(rsa.privateKey).replaceAll("\n", " "),
  "a shared secret": "a-long-shared-secret-" + MARK,
};
for (const [n, t] of Object.entries(forms)) {
  const [r, v] = attempt(() => crypto.createPrivateKey(t));
  say(" ", n, "->", r, r === "ok" ? v.asymmetricKeyType : v.code);
}
for (const [n, k] of Object.entries({
  "JWK RSA": rsa,
  "JWK P-256": p256,
  "JWK Ed25519": ed,
})) {
  const [r, v] = attempt(() =>
    crypto.createPrivateKey({
      key: k.privateKey.export({ format: "jwk" }),
      format: "jwk",
    }),
  );
  say(" ", n, "->", r, r === "ok" ? v.asymmetricKeyType : v.code);
}
{
  const [r, v] = attempt(() =>
    crypto.createPrivateKey({ key: { kty: "oct", k: "AAAA" }, format: "jwk" }),
  );
  say("  JWK oct ->", r, v.code ?? v.type);
}
{
  const [r, v] = attempt(() =>
    crypto.createPrivateKey({
      key: rsa.publicKey.export({ format: "jwk" }),
      format: "jwk",
    }),
  );
  say("  JWK public ->", r, v.code ?? v.type);
}

say("P2 what jose signs");
const sign = (key, alg, claims, header = {}) =>
  new SignJWT(claims)
    .setProtectedHeader({ alg, typ: "JWT", ...header })
    .sign(key);
for (const [n, k, alg] of [
  ["RSA 1024", weak, "RS256"],
  ["secp256k1 as ES256", k1, "ES256"],
  ["P-384 as ES256", p384, "ES256"],
  ["RSA as HS256", rsa, "HS256"],
  ["RSA as none", rsa, "none"],
  ["RSA PS256", rsa, "PS256"],
  ["Ed25519 EdDSA", ed, "EdDSA"],
  ["P-384 ES384", p384, "ES384"],
]) {
  let out;
  try {
    await sign(k.privateKey, alg, { a: 1 });
    out = "signed";
  } catch (e) {
    out = "refused: " + e.name;
  }
  say(" ", n, "->", out);
}

say("P3 keychain (at most 2048 printable characters, one line)");
for (const [n, k] of Object.entries({
  "RSA 2048": rsa,
  "RSA 3072": pair("rsa", { modulusLength: 3072 }),
  "RSA 4096": rsa4,
  "P-256": p256,
  Ed25519: ed,
})) {
  const b = body(k.privateKey),
    j = JSON.stringify(k.privateKey.export({ format: "jwk" }));
  say(
    " ",
    n,
    "PEM:",
    secretValueProblem(pem(k.privateKey)) ? "refused" : "fits",
    "| one-line base64:",
    b.length,
    secretValueProblem(b) ? "refused" : "fits",
    "| JWK:",
    j.length,
    secretValueProblem(j) ? "refused" : "fits",
  );
}

say("P4 does an error quote the key?");
for (const [n, f] of Object.entries({
  "JSON.parse of a broken JWK": () => JSON.parse(`{"kty":"RSA","d":${MARK}}`),
  "createPrivateKey of a broken PEM": () =>
    crypto.createPrivateKey(
      `-----BEGIN PRIVATE KEY-----\n${MARK}\n-----END PRIVATE KEY-----`,
    ),
  "createPrivateKey of a JWK with a wrong kty": () =>
    crypto.createPrivateKey({ key: { kty: MARK }, format: "jwk" }),
})) {
  const [r, e] = attempt(f);
  say(
    " ",
    n,
    "->",
    r,
    String(e.stack ?? e).includes(MARK.slice(0, 8)) ? "QUOTES IT" : "does not",
    "|",
    e.code ?? e.name,
  );
}

say("P5 time to sign");
for (const [n, k, alg] of [
  ["RSA 2048", rsa, "RS256"],
  ["RSA 4096", rsa4, "RS256"],
  ["P-256", p256, "ES256"],
]) {
  const t = performance.now();
  for (let i = 0; i < 50; i++) await sign(k.privateKey, alg, { i });
  say(" ", n, ((performance.now() - t) / 50).toFixed(2), "ms");
}

say("P6 openssl verifies the signature");
{
  const d = mkdtempSync(join(tmpdir(), "p314-"));
  try {
    const t = await sign(rsa.privateKey, "RS256", { iss: "x" });
    const [h, c, s] = t.split(".");
    writeFileSync(join(d, "in"), `${h}.${c}`);
    writeFileSync(join(d, "sig"), Buffer.from(s, "base64url"));
    writeFileSync(
      join(d, "pub"),
      rsa.publicKey.export({ type: "spki", format: "pem" }),
    );
    say(
      " ",
      execFileSync("openssl", [
        "dgst",
        "-sha256",
        "-verify",
        join(d, "pub"),
        "-signature",
        join(d, "sig"),
        join(d, "in"),
      ])
        .toString()
        .trim(),
    );
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
}

const listen = (h) =>
  new Promise((ok) => {
    const s = http.createServer(h);
    s.listen(0, "127.0.0.1", () => ok(s));
  });
const now = () => Math.floor(Date.now() / 1000);
const post = async (url, form) => {
  const r = await fetch(url, {
    method: "POST",
    redirect: "manual",
    body: new URLSearchParams(form),
  });
  const j = await r.json();
  return `${r.status} ${j.error ?? (j.access_token ? "token" : "?")}`;
};

say("P7 private_key_jwt at oidc-provider");
{
  const jwk = {
    ...rsa.publicKey.export({ format: "jwk" }),
    kid: "k1",
    use: "sig",
  };
  let handler;
  const s = await listen((q, r) => handler(q, r));
  const issuer = `http://127.0.0.1:${s.address().port}`;
  const err = console.error,
    warn = console.warn;
  console.warn = () => {};
  console.error = () => {};
  const p = new Provider(issuer, {
    clients: [
      {
        client_id: "c1",
        token_endpoint_auth_method: "private_key_jwt",
        grant_types: ["client_credentials"],
        redirect_uris: [],
        response_types: [],
        jwks: { keys: [jwk] },
      },
    ],
    features: {
      clientCredentials: { enabled: true },
      devInteractions: { enabled: false },
    },
  });
  handler = p.callback();
  const token = `${issuer}/token`;
  const claims = (o = {}) => ({
    iss: "c1",
    sub: "c1",
    aud: issuer,
    iat: now() - 30,
    nbf: now() - 30,
    exp: now() + 270,
    jti: crypto.randomUUID(),
    ...o,
  });
  const ask = async (
    c,
    { key = rsa.privateKey, header = {}, alg = "RS256", send = true } = {},
  ) =>
    post(token, {
      grant_type: "client_credentials",
      ...(send && { client_id: "c1" }),
      client_assertion_type:
        "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
      client_assertion:
        typeof c === "string"
          ? c
          : await sign(key, alg, c, { kid: "k1", ...header }),
    });
  const out = [];
  out.push(
    ["audience: issuer", await ask(claims())],
    ["audience: token endpoint", await ask(claims({ aud: token }))],
  );
  out.push([
    "typ client-authentication+jwt",
    await ask(claims(), { header: { typ: "client-authentication+jwt" } }),
  ]);
  out.push(["without client_id", await ask(claims(), { send: false })]);
  const once = await sign(rsa.privateKey, "RS256", claims(), { kid: "k1" });
  out.push(
    ["one assertion, first", await ask(once)],
    ["the same again", await ask(once)],
  );
  out.push(
    ["no kid", await ask(claims(), { header: { kid: undefined } })],
    ["PS256", await ask(claims(), { alg: "PS256" })],
  );
  out.push(
    ["wrong key", await ask(claims(), { key: rsa4.privateKey })],
    ["wrong audience", await ask(claims({ aud: "https://other.example.com" }))],
    [
      "expired",
      await ask(
        claims({ iat: now() - 600, nbf: now() - 600, exp: now() - 300 }),
      ),
    ],
  );
  out.push(
    [
      "iat and nbf 20 s ahead",
      await ask(claims({ iat: now() + 20, nbf: now() + 20 })),
    ],
    [
      "iat and nbf now, own clock 20 s ahead, set back by 30",
      await ask(claims({ iat: now() - 10, nbf: now() - 10 })),
    ],
  );
  console.error = err;
  console.warn = warn;
  for (const o of out) say(" ", o.join(" -> "));
  s.close();
}

say("P8 JWT bearer grant at a local endpoint, checked with jose's jwtVerify");
{
  const keys = createLocalJWKSet({
    keys: [{ ...rsa.publicKey.export({ format: "jwk" }), kid: "k1" }],
  });
  let origin;
  const s = await listen(async (q, r) => {
    let b = "";
    for await (const c of q) b += c;
    const f = new URLSearchParams(b);
    let st = 200,
      a = { access_token: "at", token_type: "Bearer" };
    try {
      if (f.get("grant_type") !== "urn:ietf:params:oauth:grant-type:jwt-bearer")
        throw 0;
      await jwtVerify(f.get("assertion"), keys, {
        audience: `${origin}/token`,
        issuer: "svc",
        maxTokenAge: "1h",
        clockTolerance: 0,
      });
    } catch {
      st = 400;
      a = { error: "invalid_grant" };
    }
    r.writeHead(st, { "content-type": "application/json" }).end(
      JSON.stringify(a),
    );
  });
  origin = `http://127.0.0.1:${s.address().port}`;
  const ask = async (o = {}, key = rsa.privateKey) =>
    post(`${origin}/token`, {
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: await sign(
        key,
        "RS256",
        {
          iss: "svc",
          sub: "u",
          aud: `${origin}/token`,
          iat: now() - 30,
          exp: now() + 270,
          ...o,
        },
        { kid: "k1" },
      ),
    });
  say("  accepted ->", await ask());
  say("  wrong key ->", await ask({}, rsa4.privateKey));
  say("  wrong audience ->", await ask({ aud: "https://x.example.com" }));
  say("  expired ->", await ask({ iat: now() - 600, exp: now() - 1 }));
  s.close();
}

if (process.argv.includes("--real")) {
  say(
    "P9 real endpoints, with a new key nobody knows and an account that does not exist",
  );
  const g = "https://oauth2.googleapis.com/token";
  const ask = async (iss, o = {}) => {
    const r = await fetch(g, {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: await sign(rsa.privateKey, "RS256", {
          iss,
          aud: g,
          scope: "https://www.googleapis.com/auth/cloud-platform",
          iat: now() - 30,
          exp: now() + 270,
          ...o,
        }),
      }),
    });
    const j = await r.json();
    return `${r.status} ${j.error}: ${j.error_description}`;
  };
  say(
    "  Google, unknown account ->",
    await ask("nobody@no-such-project-314.iam.gserviceaccount.com"),
  );
  say(
    "  Google, two hours ->",
    await ask("nobody@no-such-project-314.iam.gserviceaccount.com", {
      exp: now() + 7200,
    }),
  );
  const h = async (t) => {
    const r = await fetch("https://api.github.com/app", {
      headers: {
        authorization: `Bearer ${t}`,
        "user-agent": "instant-mcp-test",
      },
    });
    return `${r.status} ${(await r.json()).message}`;
  };
  say(
    "  GitHub, unknown app ->",
    await h(
      await sign(rsa.privateKey, "RS256", {
        iss: "999999999",
        iat: now() - 30,
        exp: now() + 270,
      }),
    ),
  );
  say(
    "  GitHub, an hour ->",
    await h(
      await sign(rsa.privateKey, "RS256", {
        iss: "999999999",
        iat: now() - 30,
        exp: now() + 3570,
      }),
    ),
  );
  say("  GitHub, not a JWT ->", await h("nonsense"));
}
