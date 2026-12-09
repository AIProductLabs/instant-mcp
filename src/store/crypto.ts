import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
} from "node:crypto";
import { StoreError } from "./types.js";

type Env = Readonly<Record<string, string | undefined>>;

const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
// 32 bytes in unpadded base64url.
const KEY_TEXT = /^[A-Za-z0-9_-]{43}$/;
const BASE64URL = /^[A-Za-z0-9_-]*$/;

/** One key of the store. `id` is safe to print: it does not reveal the key. */
export interface StoreKey {
  readonly id: string;
  /** The variable the key was read from, for messages. */
  readonly env: string;
  readonly bytes: Buffer;
}

/** The keys of a store: the first encrypts, every one decrypts. */
export interface StoreKeys {
  readonly primary: StoreKey;
  readonly all: readonly StoreKey[];
}

/** A new key: 32 random bytes in base64url, as `store.keyEnv` expects it. */
export function generateStoreKey(): string {
  return randomBytes(KEY_BYTES).toString("base64url");
}

/**
 * The id a record carries for the key that encrypted it: the start of an
 * HMAC under the key, so that it says which key without saying anything
 * about it.
 */
export function keyId(key: Buffer): string {
  return createHmac("sha256", key)
    .update("instant-mcp store key id")
    .digest("hex")
    .slice(0, 16);
}

function ownValue(env: Env, name: string): string | undefined {
  if (!Object.hasOwn(env, name)) return undefined;
  const value: unknown = env[name];
  return typeof value === "string" && value !== "" ? value : undefined;
}

/**
 * Reads the keys the variables hold, in the order they are named. The first
 * variable must be set: it holds the key that encrypts. A later one may be
 * unset, which is how an old key is removed after `store rotate`. Messages
 * name the variable and never quote its value.
 */
export function readStoreKeys(names: readonly string[], env: Env): StoreKeys {
  const [first = "", ...rest] = names;
  const text = ownValue(env, first);
  if (text === undefined)
    throw new StoreError(
      "key-missing",
      `store.keyEnv: environment variable ${first} is not set; run \`instant-mcp store key\` to make a key`,
    );
  const primary = parseKey(first, text);
  const all = [primary];
  for (const name of rest) {
    const other = ownValue(env, name);
    if (other === undefined) continue;
    const key = parseKey(name, other);
    // The same key under two names is one key.
    if (!all.some((known) => known.id === key.id)) all.push(key);
  }
  return { primary, all };
}

function parseKey(name: string, text: string): StoreKey {
  const bytes = KEY_TEXT.test(text)
    ? Buffer.from(text, "base64url")
    : undefined;
  if (bytes?.length !== KEY_BYTES)
    throw new StoreError(
      "key-invalid",
      `store.keyEnv: environment variable ${name} does not hold a store key: ` +
        "a key is 32 random bytes in base64url (43 characters); run `instant-mcp store key` to make one",
    );
  return { id: keyId(bytes), env: name, bytes };
}

/** An encrypted value as the file keeps it. */
export interface Sealed {
  readonly keyId: string;
  /** base64url, 12 bytes. */
  readonly nonce: string;
  /** base64url: the ciphertext followed by the 16-byte tag. */
  readonly data: string;
}

/** Encrypts `value` with AES-256-GCM under `key`, bound to `aad`. */
export function seal(key: StoreKey, value: string, aad: Buffer): Sealed {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key.bytes, nonce);
  cipher.setAAD(aad);
  const data = Buffer.concat([
    cipher.update(value, "utf8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return {
    keyId: key.id,
    nonce: nonce.toString("base64url"),
    data: data.toString("base64url"),
  };
}

/**
 * The value, or undefined when it does not authenticate: the ciphertext, the
 * nonce or `aad` is not what was sealed, or `key` is another key. Nothing of
 * the plaintext is returned in that case.
 */
export function unseal(
  key: StoreKey,
  sealed: Sealed,
  aad: Buffer,
): string | undefined {
  if (!BASE64URL.test(sealed.nonce) || !BASE64URL.test(sealed.data))
    return undefined;
  const nonce = Buffer.from(sealed.nonce, "base64url");
  const data = Buffer.from(sealed.data, "base64url");
  if (nonce.length !== NONCE_BYTES || data.length < TAG_BYTES) return undefined;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key.bytes, nonce, {
      authTagLength: TAG_BYTES,
    });
    decipher.setAAD(aad);
    decipher.setAuthTag(data.subarray(data.length - TAG_BYTES));
    const plain = Buffer.concat([
      decipher.update(data.subarray(0, data.length - TAG_BYTES)),
      // Throws when the tag does not match; nothing above is used then.
      decipher.final(),
    ]);
    return plain.toString("utf8");
  } catch {
    return undefined;
  }
}
