/**
 * The private key of a configuration, as `serve` and `validate` look at it
 * before anything else happens (specs/314-signed-tokens): whether it can be
 * used, what kind it is, and whether other users can read its file.
 */
import {
  ConfigError,
  SIGNED_JWT,
  type RuntimeConfig,
  type SignedTokenRef,
} from "../config/index.js";
import {
  readKeyFile,
  readKeyFrom,
  signToken,
  unavailableMessage,
  type SigningKey,
} from "../executor/index.js";
import type { Keychain } from "../keychain/index.js";

type Env = Readonly<Record<string, string | undefined>>;

export interface CheckedKey {
  readonly ref: SignedTokenRef;
  readonly key: SigningKey;
  /** One line, when users other than its owner can reach the key's file. */
  readonly exposed?: string;
}

/**
 * Reads the key the configuration signs with, or gives undefined when it
 * signs nothing. Throws {@link ConfigError} when the key cannot be used.
 */
export async function checkSigningKey(
  config: RuntimeConfig,
  env: Env,
  keychain: Keychain | undefined,
): Promise<CheckedKey | undefined> {
  if (config.credentials?.type !== SIGNED_JWT) return undefined;
  const ref = config.credentials.jwt;
  const { file } = ref.key;
  let exposed: string | undefined;
  if (file !== undefined) {
    // Read by itself first: here, unlike in a tool's result, the path is
    // named.
    const read = await readKeyFile(file);
    if (!read.ok) throw refused(config, "file", `${file} ${read.problem}`);
    if (read.exposed !== undefined)
      exposed = `the private key file ${file} can be read or changed by other users (mode ${read.exposed}); allow only its owner: chmod 600 ${file}`;
  }
  const answer = await readKeyFrom(ref.key, env, keychain);
  if ("unavailable" in answer) {
    const place =
      file !== undefined
        ? "file"
        : ref.key.env !== undefined
          ? "env"
          : "keychain";
    throw refused(
      config,
      place,
      answer.unavailable === "key-unusable"
        ? `${file ?? answer.where} ${answer.problem}`
        : unavailableMessage(answer),
    );
  }
  return {
    ref,
    key: answer.key,
    ...(exposed !== undefined && { exposed }),
  };
}

function refused(
  config: RuntimeConfig,
  place: string,
  message: string,
): ConfigError {
  return new ConfigError(config.source, [
    { path: `credentials.jwt.key.${place}`, message },
  ]);
}

/** What `validate` says of the key. The fingerprint is of the public key. */
export function signingKeyLine({ key }: CheckedKey): string {
  return `Signing key: ${key.kind}, signs with ${key.algorithm}, public key SHA256:${key.fingerprint}`;
}

export function signingKeyFields({ key }: CheckedKey) {
  return {
    kind: key.kind,
    algorithm: key.algorithm,
    publicKeySha256: key.fingerprint,
  };
}

/** Signs one token as a call would, and drops it. */
export async function trySigning({ ref, key }: CheckedKey): Promise<void> {
  await signToken(ref, key, Date.now());
}
