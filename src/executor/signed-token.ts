/**
 * Signed tokens (JWT) as a credential (specs/314-signed-tokens): the key read
 * from its place, the token made from the configuration, and the provider of
 * `credentials.type: signed-jwt`, which sends it as the bearer token.
 */
import { constants } from "node:fs";
import { randomUUID } from "node:crypto";
import { open } from "node:fs/promises";
import { SignJWT } from "jose";
import type { PrivateKeyRef, SignedTokenRef } from "../config/index.js";
import { parseSecretName, type Keychain } from "../keychain/index.js";
import { sameCredential, tokenTimes } from "./credential.js";
import {
  MAX_KEY_LENGTH,
  readSigningKey,
  type SigningKey,
} from "./private-key.js";
import type {
  AppliedCredential,
  CredentialProvider,
  CredentialUnavailable,
  RefusedCredentialRequest,
} from "./types.js";

type Env = Readonly<Record<string, string | undefined>>;
type Unavailable = Extract<CredentialUnavailable, { unavailable: string }>;

/**
 * How far back a token is dated, so that one made on a clock a little ahead
 * of the server's is not refused as not valid yet.
 */
export const ISSUED_BACK_SECONDS = 30;

/** A refused token this new is not replaced: the next would be refused too. */
const MIN_SIGN_INTERVAL_MS = 5_000;

/**
 * The permission bits that expose a key: any for users outside the owner and
 * the group, and writing for the group. The group may read it, which is how
 * Kubernetes gives a mounted secret to a container that is not root.
 */
const EXPOSED_MODE = 0o027;

export type KeyFile =
  | {
      readonly ok: true;
      readonly text: string;
      /** The mode, as `644`, when users other than the owner's can reach it. */
      readonly exposed?: string;
    }
  | { readonly ok: false; readonly problem: string };

/**
 * The text of a key file. A symbolic link is followed, since mounted secrets
 * are links, and what is checked is the file that was opened.
 */
export async function readKeyFile(
  path: string,
  platform: NodeJS.Platform = process.platform,
): Promise<KeyFile> {
  // Opening a pipe would wait until something writes to it. Windows has
  // neither the flag nor such pipes.
  const noWait = (constants.O_NONBLOCK as number | undefined) ?? 0;
  try {
    const handle = await open(path, constants.O_RDONLY | noWait);
    try {
      const stat = await handle.stat();
      if (!stat.isFile())
        return { ok: false, problem: "is not a regular file" };
      if (stat.size > MAX_KEY_LENGTH)
        return { ok: false, problem: "is too long to be a private key" };
      const text = await handle.readFile("utf8");
      const mode = stat.mode & 0o777;
      return {
        ok: true,
        text,
        // Windows has no such bits: see docs/configuration.md.
        ...(platform !== "win32" &&
          (mode & EXPOSED_MODE) !== 0 && {
            exposed: mode.toString(8).padStart(3, "0"),
          }),
      };
    } finally {
      await handle.close();
    }
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    return {
      ok: false,
      problem:
        code === "ENOENT"
          ? "is not there"
          : code === "EACCES" || code === "EPERM"
            ? "cannot be read (permission denied)"
            : "cannot be read",
    };
  }
}

/** Reads the key from the place the configuration names, each time it is asked. */
export async function readKeyFrom(
  ref: PrivateKeyRef,
  env: Env,
  keychain: Keychain | undefined,
): Promise<{ readonly key: SigningKey } | Unavailable> {
  let text: string;
  let where: string;
  if (ref.file !== undefined) {
    // The path is not named: the message reaches the agent.
    where = "the file named by credentials.jwt.key.file";
    const file = await readKeyFile(ref.file);
    if (!file.ok)
      return { unavailable: "key-unusable", where, problem: file.problem };
    text = file.text;
  } else if (ref.env !== undefined) {
    where = `environment variable ${ref.env}`;
    // Own keys only, as the config loader reads the environment.
    const value = Object.hasOwn(env, ref.env) ? env[ref.env] : undefined;
    if (value === undefined || value === "")
      return { unavailable: "env-unset", env: ref.env };
    text = value;
  } else {
    where = `the keychain entry ${ref.keychain}`;
    const name = parseSecretName(ref.keychain);
    if (keychain === undefined || name === undefined)
      return { unavailable: "not-obtained" };
    let value: string | undefined;
    try {
      value = await keychain.get(name);
    } catch {
      // What the keychain's tool said stays out of the result.
      return { unavailable: "not-obtained" };
    }
    if (value === undefined || value === "")
      return { unavailable: "keychain-missing", keychain: ref.keychain };
    text = value;
  }
  const read = readSigningKey(text, ref.algorithm);
  return read.ok
    ? { key: read.value }
    : { unavailable: "key-unusable", where, problem: read.problem };
}

export interface SignedToken {
  readonly value: string;
  /** `iat` and `exp`, in seconds. */
  readonly issuedAt: number;
  readonly expiresAt: number;
}

/**
 * Signs a token with the configured claims, dated from `now` (milliseconds).
 * One that is used `once`, as an assertion is, also has `nbf` and a `jti` of
 * its own: some servers accept each `jti` a single time.
 */
export async function signToken(
  ref: SignedTokenRef,
  key: SigningKey,
  now: number,
  { once = false }: { readonly once?: boolean } = {},
): Promise<SignedToken> {
  const issuedAt = Math.floor(now / 1000) - ISSUED_BACK_SECONDS;
  const expiresAt = issuedAt + ref.lifetimeSeconds;
  const id = ref.key.id ?? key.id;
  const value = await new SignJWT({
    ...ref.claims,
    ...(ref.issuer !== undefined && { iss: ref.issuer }),
    ...(ref.subject !== undefined && { sub: ref.subject }),
    ...(ref.audience !== undefined && { aud: ref.audience }),
    iat: issuedAt,
    ...(once && { nbf: issuedAt, jti: randomUUID() }),
    exp: expiresAt,
  })
    .setProtectedHeader({
      alg: key.algorithm,
      typ: ref.type,
      ...(id !== undefined && { kid: id }),
      ...(ref.key.certificateSha256 !== undefined && {
        "x5t#S256": ref.key.certificateSha256,
      }),
    })
    .sign(key.key);
  return { value, issuedAt, expiresAt };
}

interface Held {
  readonly value: string;
  readonly signedAt: number;
  readonly renewAt: number;
  readonly expiresAt: number;
}

/**
 * A `signed-jwt` credential: a token signed here, sent as the bearer token.
 * It is the same for every caller, is kept in memory, and is signed again
 * shortly before it expires. The key is read each time a token is signed, so
 * one that was replaced is used from the next token on.
 */
export class SignedJwtProvider implements CredentialProvider {
  readonly #ref: SignedTokenRef;
  readonly #env: Env;
  readonly #keychain: Keychain | undefined;
  readonly #now: () => number;
  #held: Held | undefined;
  #signing: Promise<Held | Unavailable> | undefined;
  #keySecrets: readonly string[] = [];

  constructor(
    ref: SignedTokenRef,
    env: Env,
    keychain?: Keychain,
    /** The time, in milliseconds. */
    now: () => number = Date.now,
  ) {
    this.#ref = ref;
    this.#env = env;
    this.#keychain = keychain;
    this.#now = now;
  }

  async resolve(): Promise<AppliedCredential | CredentialUnavailable> {
    const held = this.#held;
    if (held !== undefined && this.#now() < held.renewAt) return applied(held);
    const signed = await this.#sign();
    if (!("unavailable" in signed)) return applied(signed);
    // The token being replaced is still good until it expires.
    return held !== undefined &&
      this.#held === held &&
      this.#now() < held.expiresAt
      ? applied(held)
      : signed;
  }

  async invalidate(
    context?: Pick<RefusedCredentialRequest, "refused">,
  ): Promise<boolean> {
    const held = this.#held;
    if (held !== undefined) {
      const refused = context?.refused;
      // Another token was refused: it has been replaced already.
      if (refused !== undefined && !sameCredential(applied(held), refused))
        return true;
      if (this.#now() - held.signedAt < MIN_SIGN_INTERVAL_MS) return false;
      this.#held = undefined;
    }
    return "headers" in (await this.resolve());
  }

  secrets(): readonly string[] {
    return [
      ...this.#keySecrets,
      ...(this.#held === undefined ? [] : [this.#held.value]),
    ];
  }

  /** One at a time: concurrent calls share the token that is being signed. */
  #sign(): Promise<Held | Unavailable> {
    this.#signing ??= this.#make().finally(() => {
      this.#signing = undefined;
    });
    return this.#signing;
  }

  async #make(): Promise<Held | Unavailable> {
    const read = await readKeyFrom(this.#ref.key, this.#env, this.#keychain);
    if ("unavailable" in read) return read;
    this.#keySecrets = read.key.secrets;
    const now = this.#now();
    const token = await signToken(this.#ref, read.key, now);
    const held = {
      value: token.value,
      signedAt: now,
      ...tokenTimes(
        token.issuedAt * 1000,
        (token.expiresAt - token.issuedAt) * 1000,
      ),
    };
    this.#held = held;
    return held;
  }
}

function applied(token: Held): AppliedCredential {
  return { headers: { authorization: `Bearer ${token.value}` } };
}
