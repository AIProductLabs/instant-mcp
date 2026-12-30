// The username and the password of a `basic`, `digest` or `wss-username` section, each read
// the way a `bearer` value is.
import {
  BASIC_CREDENTIALS,
  DIGEST_CREDENTIALS,
  WSS_USERNAME_CREDENTIALS,
  basicValueProblem,
  wssValueProblem,
  type BasicCredentialsRef,
  type CredentialSource,
  type DigestCredentialsRef,
  type WssUsernameCredentialsRef,
} from "../config/index.js";
import type {
  CredentialProvider,
  CredentialRequest,
  CredentialUnavailable,
} from "./types.js";

/**
 * The name under which the provider of one part gives its value. It is never
 * a header of a request: {@link UsernamePassword} takes the value out.
 */
export const PAIR_PART = "part";

type PairRef =
  BasicCredentialsRef | DigestCredentialsRef | WssUsernameCredentialsRef;

export interface Pair {
  readonly username: string;
  readonly password: string;
}

/** The username or the password: written in the file, or read from a place. */
type Part =
  | { readonly fixed: string }
  | {
      readonly source: CredentialSource;
      readonly provider: CredentialProvider;
    };

/**
 * Reads the two values: a variable on every call, a keychain entry kept for
 * a short time.
 */
export class UsernamePassword {
  readonly #username: Part;
  readonly #password: Part;
  readonly #type: PairRef["type"];

  constructor(
    ref: PairRef,
    providerFor: (source: CredentialSource) => CredentialProvider,
  ) {
    const read = (source: CredentialSource): Part => ({
      source,
      provider: providerFor(source),
    });
    this.#type = ref.type;
    this.#username =
      ref.usernameEnv !== undefined
        ? read({ env: ref.usernameEnv })
        : ref.usernameKeychain !== undefined
          ? read({ keychain: ref.usernameKeychain })
          : { fixed: ref.username };
    this.#password =
      ref.type === BASIC_CREDENTIALS && ref.emptyPassword === true
        ? { fixed: "" }
        : ref.env !== undefined
          ? read({ env: ref.env })
          : read({ keychain: ref.keychain });
  }

  async read(
    context: CredentialRequest,
  ): Promise<Pair | CredentialUnavailable> {
    const [username, password] = await Promise.all([
      this.#valueOf(this.#username, "username", context),
      this.#valueOf(this.#password, "password", context),
    ]);
    if (typeof username !== "string") return username;
    if (typeof password !== "string") return password;
    return { username, password };
  }

  /** The pair in hand, without reading it again. */
  current(): Pair | undefined {
    const username = current(this.#username);
    const password = current(this.#password);
    return username === undefined || password === undefined
      ? undefined
      : { username, password };
  }

  /**
   * Whether a part has a new value, after the upstream refused the pair.
   * Only a value from the keychain can have changed since it was read.
   */
  async changed(context: CredentialRequest): Promise<boolean> {
    const changed = await Promise.all(
      [this.#username, this.#password].map((part) =>
        "fixed" in part
          ? false
          : (part.provider.invalidate?.(context) ?? false),
      ),
    );
    return changed.includes(true);
  }

  /**
   * The password, and the username when it comes from a variable or the
   * keychain, since some APIs take the key there; one written in the file is
   * no secret.
   */
  secrets(): readonly string[] {
    return [
      ...("fixed" in this.#username ? [] : [current(this.#username) ?? ""]),
      current(this.#password) ?? "",
    ].filter((value) => value !== "");
  }

  async #valueOf(
    part: Part,
    name: "username" | "password",
    context: CredentialRequest,
  ): Promise<string | CredentialUnavailable> {
    if ("fixed" in part) return part.fixed;
    const answer = await part.provider.resolve(context);
    if ("unavailable" in answer) return answer;
    const value = answer.headers[PAIR_PART] ?? "";
    const envelope = this.#type === WSS_USERNAME_CREDENTIALS;
    const problem = envelope
      ? wssValueProblem(value)
      : basicValueProblem(name, value);
    if (problem === undefined) return value;
    const place: { readonly place?: "digest" | "envelope" } = envelope
      ? { place: "envelope" }
      : this.#type === DIGEST_CREDENTIALS
        ? { place: "digest" }
        : {};
    return part.source.env !== undefined
      ? { unavailable: "env-invalid", env: part.source.env, ...place }
      : {
          unavailable: "keychain-invalid",
          keychain: part.source.keychain,
          ...place,
        };
  }
}

/** The value a part has now, without reading it again. */
function current(part: Part): string | undefined {
  return "fixed" in part ? part.fixed : part.provider.secrets({})[0];
}
