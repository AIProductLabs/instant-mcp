/**
 * Reads a private key from its text, for signing tokens
 * (specs/314-signed-tokens). Nothing here does I/O or knows where the text
 * came from.
 *
 * Every reason given is fixed text. The errors of `JSON.parse` and
 * `createPrivateKey` are never passed on: some quote a part of what they were
 * given, which here is a key.
 */
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  type JsonWebKey,
  type KeyObject,
} from "node:crypto";

/** The longest text a key is read from. */
export const MAX_KEY_LENGTH = 64 * 1024;
const MIN_RSA_BITS = 2048;

const RSA_ALGORITHMS = [
  "RS256",
  "RS384",
  "RS512",
  "PS256",
  "PS384",
  "PS512",
] as const;

/**
 * The algorithms a token is signed with. All of them need a private key:
 * `none` and the shared-secret algorithms (`HS256` and so on) are not here.
 */
export const SIGNING_ALGORITHMS = [
  ...RSA_ALGORITHMS,
  "ES256",
  "ES384",
  "ES512",
  "EdDSA",
] as const;

export type SigningAlgorithm = (typeof SIGNING_ALGORITHMS)[number];

export interface SigningKey {
  readonly key: KeyObject;
  readonly algorithm: SigningAlgorithm;
  /** Its kind, for a person: `RSA, 2048 bits`. */
  readonly kind: string;
  /** SHA-256 of the public key (SubjectPublicKeyInfo) in base64. Not secret. */
  readonly fingerprint: string;
  /** The key id the text states, if any. */
  readonly id?: string;
  /** The key in the forms it could be repeated in, for redaction. */
  readonly secrets: readonly string[];
}

/** `problem` completes a sentence about the place the text was read from. */
export type ReadKey =
  | { readonly ok: true; readonly value: SigningKey }
  | { readonly ok: false; readonly problem: string };

type Parsed =
  | {
      readonly key: KeyObject;
      readonly id?: string | undefined;
      /** The `alg` of a JWK. */
      readonly stated?: unknown;
    }
  | { readonly problem: string };

const NEEDS_PRIVATE = "the private key is needed";

/** Reads the key and settles the algorithm: `algorithm`, or the key's usual one. */
export function readSigningKey(
  source: string,
  algorithm?: SigningAlgorithm,
): ReadKey {
  const refuse = (problem: string): ReadKey => ({ ok: false, problem });
  if (source.length > MAX_KEY_LENGTH)
    return refuse("is too long to be a private key");
  const text = source.replace(/^\ufeff/, "").trim();
  if (text === "") return refuse("is empty");
  const parsed = parse(text);
  if ("problem" in parsed) return refuse(parsed.problem);
  const { key, id, stated } = parsed;
  const kind = kindOf(key);
  if ("problem" in kind) return refuse(kind.problem);
  const used = algorithm ?? kind.algorithms[0];
  if (!kind.algorithms.includes(used))
    return refuse(
      `holds a key (${kind.name}) that cannot sign with ${used}; use ${kind.algorithms.join(", ")}`,
    );
  if (stated !== undefined && stated !== used)
    return refuse(
      `holds a JWK whose alg is not ${used}, the algorithm that would be used`,
    );
  return {
    ok: true,
    value: {
      key,
      algorithm: used,
      kind: kind.name,
      fingerprint: createHash("sha256")
        .update(createPublicKey(key).export({ type: "spki", format: "der" }))
        .digest("base64"),
      ...(id !== undefined && { id }),
      secrets: formsOf(key, text),
    },
  };
}

/** A key as one line, and what the line no longer says. */
export interface KeyLine {
  readonly key: SigningKey;
  /** The PKCS#8 key in base64, without the PEM lines. */
  readonly line: string;
  /** The algorithm a JWK states, when it is not the key's usual one. */
  readonly algorithm?: SigningAlgorithm;
}

/**
 * The key as the one line a keychain entry can hold. A key id and an
 * algorithm that its text states are not part of that line, so they are
 * given beside it.
 */
export function signingKeyLineOf(
  source: string,
):
  | { readonly ok: true; readonly value: KeyLine }
  | Extract<ReadKey, { ok: false }> {
  let read = readSigningKey(source);
  let algorithm: SigningAlgorithm | undefined;
  if (!read.ok) {
    // A JWK whose alg is another one that its key can sign with.
    algorithm = RSA_ALGORITHMS.find((one) => readSigningKey(source, one).ok);
    if (algorithm === undefined) return read;
    read = readSigningKey(source, algorithm);
    if (!read.ok) return read;
  }
  const { key } = read.value;
  return {
    ok: true,
    value: {
      key: read.value,
      line: key.export({ type: "pkcs8", format: "der" }).toString("base64"),
      ...(algorithm !== undefined && { algorithm }),
    },
  };
}

function parse(text: string): Parsed {
  if (text.startsWith("{")) return parseJson(text);
  if (text.includes("-----BEGIN ")) return parsePem(text);
  // A PKCS#8 key without the PEM lines: what one line of a keychain holds.
  if (/^[A-Za-z0-9+/\s]+={0,2}$/.test(text)) {
    try {
      return {
        key: createPrivateKey({
          key: Buffer.from(text, "base64"),
          format: "der",
          type: "pkcs8",
        }),
      };
    } catch {
      // Any other text, a shared secret for example.
    }
  }
  return {
    problem:
      "holds no private key: a PEM file, a JWK, or a PKCS#8 key as one line of base64 is needed",
  };
}

function parsePem(text: string): Parsed {
  // Many hosts keep a variable on one line, with \n written out. A PEM has
  // no backslash of its own.
  const pem = text.replaceAll("\\r", "").replaceAll("\\n", "\n");
  const blocks = [
    ...pem.matchAll(
      /-----BEGIN ([A-Z0-9 ]+)-----[^-]*(?:-(?!----END )[^-]*)*-----END \1-----/g,
    ),
  ];
  const labels = [...pem.matchAll(/-----BEGIN ([A-Z0-9 ]+)-----/g)].map(
    ([, label]) => label ?? "",
  );
  if (labels.includes("OPENSSH PRIVATE KEY"))
    return {
      problem:
        "holds a key in OpenSSH's own format; a PEM of PKCS#8 is needed (ssh-keygen -p -m PKCS8 converts a copy)",
    };
  if (
    labels.includes("ENCRYPTED PRIVATE KEY") ||
    /^Proc-Type:.*ENCRYPTED/m.test(pem)
  )
    return {
      problem:
        "holds a private key with a passphrase, which is not supported; a key without one is needed",
    };
  const keys = blocks.filter(([, label]) => label?.endsWith("PRIVATE KEY"));
  const [found] = keys;
  if (found === undefined) {
    if (labels.some((label) => label.endsWith("PRIVATE KEY")))
      return { problem: "holds a private key that is cut off" };
    if (labels.some((label) => label.endsWith("PUBLIC KEY")))
      return { problem: `holds a public key; ${NEEDS_PRIVATE}` };
    if (labels.includes("CERTIFICATE"))
      return { problem: `holds a certificate; ${NEEDS_PRIVATE}` };
    return { problem: "holds a PEM without a private key" };
  }
  if (keys.length > 1)
    return { problem: "holds more than one private key; one is needed" };
  try {
    return { key: createPrivateKey(found[0]) };
  } catch {
    return { problem: "holds a PEM private key that cannot be read" };
  }
}

function parseJson(text: string): Parsed {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { problem: "holds JSON that cannot be read" };
  }
  const own = (name: string): unknown =>
    Object.hasOwn(json as object, name)
      ? (json as Record<string, unknown>)[name]
      : undefined;
  const textOf = (name: string) => {
    const value = own(name);
    return typeof value === "string" && value !== "" ? value : undefined;
  };
  if (own("kty") !== undefined) {
    if (own("kty") === "oct")
      return { problem: `holds a shared secret (oct); ${NEEDS_PRIVATE}` };
    if (own("d") === undefined)
      return { problem: `holds a public key; ${NEEDS_PRIVATE}` };
    try {
      return {
        key: createPrivateKey({ key: json as JsonWebKey, format: "jwk" }),
        id: textOf("kid"),
        stated: own("alg"),
      };
    } catch {
      return { problem: "holds a JWK that is not a private key that works" };
    }
  }
  if (own("keys") !== undefined)
    return { problem: "holds a set of keys; one private key is needed" };
  // Google's key file. Only these two members are read: where a token goes
  // is in the configuration, never in a file that came with the key.
  const pem = textOf("private_key");
  if (pem === undefined)
    return {
      problem: "holds JSON that is neither a JWK nor a Google key file",
    };
  const inner = parse(pem.trim());
  return "problem" in inner
    ? inner
    : { key: inner.key, id: textOf("private_key_id") };
}

interface Kind {
  readonly name: string;
  /** The first is used unless another is asked for. */
  readonly algorithms: readonly [SigningAlgorithm, ...SigningAlgorithm[]];
}

const CURVES: Readonly<Record<string, Kind>> = {
  prime256v1: { name: "P-256", algorithms: ["ES256"] },
  secp384r1: { name: "P-384", algorithms: ["ES384"] },
  secp521r1: { name: "P-521", algorithms: ["ES512"] },
};

function kindOf(key: KeyObject): Kind | { readonly problem: string } {
  if (key.asymmetricKeyType === "rsa") {
    const bits = key.asymmetricKeyDetails?.modulusLength ?? 0;
    return bits < MIN_RSA_BITS
      ? {
          problem: `holds an RSA key of ${bits} bits; at least ${MIN_RSA_BITS} are needed`,
        }
      : { name: `RSA, ${bits} bits`, algorithms: RSA_ALGORITHMS };
  }
  if (key.asymmetricKeyType === "ed25519")
    return { name: "Ed25519", algorithms: ["EdDSA"] };
  const curve = key.asymmetricKeyDetails?.namedCurve ?? "";
  return (
    (Object.hasOwn(CURVES, curve) ? CURVES[curve] : undefined) ?? {
      problem:
        "holds a key of a kind that is not supported; use RSA, P-256, P-384, P-521 or Ed25519",
    }
  );
}

/** The text as it is, the key as one line of base64, and a JWK's private members. */
function formsOf(key: KeyObject, text: string): string[] {
  const der = key.export({ type: "pkcs8", format: "der" });
  const jwk = key.export({ format: "jwk" });
  return [
    ...new Set([
      text,
      key.export({ type: "pkcs8", format: "pem" }).toString().trim(),
      der.toString("base64"),
      der.toString("base64url"),
      ...[jwk.d, jwk.p, jwk.q, jwk.dp, jwk.dq, jwk.qi].filter(
        (value) => value !== undefined,
      ),
    ]),
  ];
}
