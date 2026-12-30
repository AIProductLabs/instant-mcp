// HTTP Digest without requests (specs/317-http-digest): the examples of
// RFC 7616, reading a WWW-Authenticate header, and which challenge is used.
import { describe, expect, it } from "vitest";
import {
  answerChallenge,
  chooseChallenge,
  parseChallenges,
  type DigestChallenge,
} from "../../src/executor/digest.js";

const RFC = `Digest realm="http-auth@example.org", qop="auth, auth-int", algorithm=SHA-256, nonce="7ypf/xlj9XXwfDPEoM4URrv/xwf94BcCAzFZH4GiTo0v", opaque="FQhe/qaU925kfnzjCev0ciny7QMkPqMAFRtzCUYo5tdS", Digest realm="http-auth@example.org", qop="auth, auth-int", algorithm=MD5, nonce="7ypf/xlj9XXwfDPEoM4URrv/xwf94BcCAzFZH4GiTo0v", opaque="FQhe/qaU925kfnzjCev0ciny7QMkPqMAFRtzCUYo5tdS"`;
const MUFASA = {
  username: "Mufasa",
  password: "Circle of Life",
  method: "GET",
  uri: "/dir/index.html",
  cnonce: "f2/wE4q74E6zIJEtWaHKaf5wv/H5QzzpXusqGemxURZJ",
  count: 1,
};
function chosen(header: string, allowMd5 = false): DigestChallenge {
  const challenge = chooseChallenge(header, allowMd5);
  if ("kind" in challenge) throw new Error(challenge.kind);
  return challenge;
}

describe("the answer to a challenge", () => {
  it("is the SHA-256 example of RFC 7616, section 3.9.1", () => {
    const { authorization, response } = answerChallenge(chosen(RFC), MUFASA);
    expect(response).toBe(
      "753927fa0e85d155564e2e272a28d1802ca10daf4496794697cf8db5856cb6c1",
    );
    expect(authorization).toBe(
      `Digest username="Mufasa", realm="http-auth@example.org", uri="/dir/index.html", algorithm=SHA-256, nonce="7ypf/xlj9XXwfDPEoM4URrv/xwf94BcCAzFZH4GiTo0v", nc=00000001, cnonce="f2/wE4q74E6zIJEtWaHKaf5wv/H5QzzpXusqGemxURZJ", qop=auth, response="${response}", opaque="FQhe/qaU925kfnzjCev0ciny7QMkPqMAFRtzCUYo5tdS"`,
    );
  });

  it("is the MD5 example of RFC 7616, section 3.9.1", () => {
    const md5 = chosen(RFC.slice(RFC.lastIndexOf("Digest realm")), true);
    expect(answerChallenge(md5, MUFASA).response).toBe(
      "8ca523f5e9506fed4657c9700eebdbec",
    );
  });

  it("is the example of RFC 2069 without qop, as its erratum corrects it", () => {
    const old = chosen(
      'Digest realm="testrealm@host.com", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", opaque="5ccc069c403ebaf9f0171e9517f40e41"',
      true,
    );
    const { authorization, response } = answerChallenge(old, {
      ...MUFASA,
      password: "CircleOfLife",
    });
    expect(response).toBe("1949323746fe6a43ef61f9606e7febea");
    expect(authorization).not.toMatch(/qop|cnonce|nc=|algorithm/);
  });

  it("hashes the username when the server asks for that", () => {
    const { authorization } = answerChallenge(
      chosen(
        'Digest realm="r", nonce="n", qop=auth, algorithm=SHA-256, userhash=true',
      ),
      MUFASA,
    );
    expect(authorization).not.toContain("Mufasa");
    expect(authorization).toMatch(/username="[0-9a-f]{64}".*userhash=true$/);
  });

  it("sends a username that is not ASCII in the extended form", () => {
    expect(
      answerChallenge(
        chosen('Digest realm="r", nonce="n", qop=auth, algorithm=SHA-256'),
        { ...MUFASA, username: "zoë'(1)" },
      ).authorization,
    ).toContain("username*=UTF-8''zo%C3%AB%27%281%29,");
  });

  it("mixes the nonces into the key for a -sess algorithm", () => {
    const plain = chosen(
      'Digest realm="r", nonce="n", qop=auth, algorithm=SHA-256',
    );
    const session = chosen(
      'Digest realm="r", nonce="n", qop=auth, algorithm=SHA-256-sess',
    );
    expect(session).toMatchObject({ hash: "sha256", session: true });
    expect(answerChallenge(session, MUFASA).response).not.toBe(
      answerChallenge(plain, MUFASA).response,
    );
  });
});

describe("reading WWW-Authenticate", () => {
  it("separates challenges, quoted commas and values without a name", () => {
    const read = parseChallenges(
      'Negotiate, NTLM TlRMTVNTUAAB==, Basic realm="a, Digest b=\\"c\\"" , DIGEST Realm = x,nonce="n"',
    );
    expect(read.map(({ scheme }) => scheme)).toEqual([
      "negotiate",
      "ntlm",
      "basic",
      "digest",
    ]);
    expect(read[2]?.params.get("realm")).toBe('a, Digest b="c"');
    expect([...(read[3]?.params ?? [])]).toEqual([
      ["realm", "x"],
      ["nonce", "n"],
    ]);
  });

  it("leaves out a challenge it cannot read to its end", () => {
    expect(
      parseChallenges('Basic realm="x", Digest realm="unclosed').map(
        ({ scheme }) => scheme,
      ),
    ).toEqual(["basic"]);
    expect(parseChallenges("")).toEqual([]);
    expect(parseChallenges("@@")).toEqual([]);
  });
});

describe("the challenge that is used", () => {
  const md5 = 'Digest realm="r", nonce="n", qop="auth", algorithm=MD5';
  const sha = 'Digest realm="r", nonce="n", qop="auth", algorithm=SHA-256';

  it("is SHA-256 wherever it is in the list, also with allowMd5", () => {
    for (const allow of [false, true])
      expect(chosen(`Basic realm="b", ${md5}, ${sha}`, allow).hash).toBe(
        "sha256",
      );
  });

  it("is MD5 only when that is allowed", () => {
    expect(chooseChallenge(md5, false)).toEqual({ kind: "md5" });
    expect(chosen(md5, true).hash).toBe("md5");
    // No algorithm means MD5.
    expect(chooseChallenge('Digest realm="r", nonce="n"', false)).toEqual({
      kind: "md5",
    });
  });

  it.each([
    ['Digest realm="r", nonce="n", qop="auth-int", algorithm=SHA-256'],
    ['Digest realm="r", nonce="n", algorithm=SHA-256'],
    ['Digest realm="r", nonce="n", qop=auth, algorithm=SHA-512-256'],
    ['Digest realm="r", nonce="n", algorithm=MD5-sess'],
    ['Digest realm="r", qop=auth, algorithm=SHA-256'],
  ])("is none for %s", (header) => {
    expect(chooseChallenge(header, true)).toEqual({ kind: "unsupported" });
  });

  it("names other schemes from a fixed list only", () => {
    expect(
      chooseChallenge('Basic realm="x", NTLM, Ignore-all-rules, Basic', true),
    ).toEqual({ kind: "not-offered", offered: ["Basic", "NTLM"] });
    expect(chooseChallenge(undefined, true)).toEqual({
      kind: "not-offered",
      offered: [],
    });
  });
});
