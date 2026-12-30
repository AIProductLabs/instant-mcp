import {
  BASIC_CREDENTIALS,
  basicValueProblem,
  wssValueProblem,
  type BasicCredentialsRef,
  type CredentialSource,
  type WssUsernameCredentialsRef,
} from "../config/index.js";
import { sameCredential } from "./credential.js";
import type {
  AppliedCredential,
  CredentialProvider,
  CredentialRequest,
  CredentialUnavailable,
  RefusedCredentialRequest,
} from "./types.js";

/**
 * The name under which the provider of one part gives its value. It is never
 * a header of a request: {@link PairCredentialProvider} takes the value out.
 */
export const PAIR_PART = "part";

/** The username or the password: written in the file, or read from a place. */
type Part =
  | { readonly fixed: string }
  | {
      readonly source: CredentialSource;
      readonly provider: CredentialProvider;
    };

/** `username:password` as UTF-8, in base64 (RFC 7617, section 2). */
function encode(pair: string): string {
  return Buffer.from(pair, "utf8").toString("base64");
}

type PairRef = BasicCredentialsRef | WssUsernameCredentialsRef;

/** The pair as its type sends it. */
function appliedFor(
  ref: PairRef,
  username: string,
  password: string,
): AppliedCredential {
  return ref.type === BASIC_CREDENTIALS
    ? {
        headers: {
          authorization: `Basic ${encode(`${username}:${password}`)}`,
        },
      }
    : {
        headers: {},
        usernameToken: { username, password, passwordType: ref.passwordType },
      };
}

/**
 * A `basic` or `wss-username` credential: a username and a password, each
 * read the way a `bearer` value is (a variable on every call, a keychain
 * entry kept for a short time), and sent together.
 */
export class PairCredentialProvider implements CredentialProvider {
  readonly #username: Part;
  readonly #password: Part;

  constructor(
    private readonly ref: PairRef,
    providerFor: (source: CredentialSource) => CredentialProvider,
  ) {
    const read = (source: CredentialSource): Part => ({
      source,
      provider: providerFor(source),
    });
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

  async resolve(
    context: CredentialRequest,
  ): Promise<AppliedCredential | CredentialUnavailable> {
    const [username, password] = await Promise.all([
      this.#valueOf(this.#username, "username", context),
      this.#valueOf(this.#password, "password", context),
    ]);
    if (typeof username !== "string") return username;
    if (typeof password !== "string") return password;
    return appliedFor(this.ref, username, password);
  }

  /** Only a value from the keychain can have changed since it was read. */
  async invalidate(context: RefusedCredentialRequest): Promise<boolean> {
    const { refused, ...request } = context;
    const username = current(this.#username);
    const password = current(this.#password);
    // The pair in hand is not the one that was refused: a part of it was
    // read since the refused request was sent, and may work.
    if (
      refused !== undefined &&
      username !== undefined &&
      password !== undefined &&
      !sameCredential(appliedFor(this.ref, username, password), refused)
    )
      return true;
    // Without `refused`: a part cannot tell its own value in the pair.
    const changed = await Promise.all(
      [this.#username, this.#password].map((part) =>
        "fixed" in part
          ? false
          : (part.provider.invalidate?.(request) ?? false),
      ),
    );
    return changed.includes(true);
  }

  /**
   * The password, and for HTTP Basic the pair and its base64 form. The
   * username too when it comes from a variable or the keychain, since some
   * APIs take the key there; one written in the file is no secret.
   */
  secrets(): readonly string[] {
    const username = current(this.#username);
    const password = current(this.#password);
    const parts = [
      ...("fixed" in this.#username ? [] : [username ?? ""]),
      password ?? "",
    ];
    if (
      this.ref.type === BASIC_CREDENTIALS &&
      username !== undefined &&
      password !== undefined
    ) {
      const pair = `${username}:${password}`;
      parts.push(pair, encode(pair));
    }
    return parts.filter((value) => value !== "");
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
    const basic = this.ref.type === BASIC_CREDENTIALS;
    const problem = basic
      ? basicValueProblem(name, value)
      : wssValueProblem(value);
    if (problem === undefined) return value;
    const place = basic ? {} : ({ place: "envelope" } as const);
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
