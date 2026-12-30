import type { BasicCredentialsRef, CredentialSource } from "../config/index.js";
import { sameCredential } from "./credential.js";
import type {
  AppliedCredential,
  CredentialProvider,
  CredentialRequest,
  CredentialUnavailable,
  RefusedCredentialRequest,
} from "./types.js";
import { UsernamePassword, type Pair } from "./username-password.js";

/** `username:password` as UTF-8, in base64 (RFC 7617, section 2). */
function encode(pair: string): string {
  return Buffer.from(pair, "utf8").toString("base64");
}

function headersFor({ username, password }: Pair): AppliedCredential {
  return {
    headers: { authorization: `Basic ${encode(`${username}:${password}`)}` },
  };
}

/**
 * A `basic` credential: a username and a password, each read the way a
 * `bearer` value is (a variable on every call, a keychain entry kept for a
 * short time), and sent together.
 */
export class BasicCredentialProvider implements CredentialProvider {
  readonly #values: UsernamePassword;

  constructor(
    ref: BasicCredentialsRef,
    providerFor: (source: CredentialSource) => CredentialProvider,
  ) {
    this.#values = new UsernamePassword(ref, providerFor);
  }

  async resolve(
    context: CredentialRequest,
  ): Promise<AppliedCredential | CredentialUnavailable> {
    const pair = await this.#values.read(context);
    return "unavailable" in pair ? pair : headersFor(pair);
  }

  /** Only a value from the keychain can have changed since it was read. */
  async invalidate(context: RefusedCredentialRequest): Promise<boolean> {
    const { refused, ...request } = context;
    const pair = this.#values.current();
    // The pair in hand is not the one that was refused: a part of it was
    // read since the refused request was sent, and may work.
    if (
      refused !== undefined &&
      pair !== undefined &&
      !sameCredential(headersFor(pair), refused)
    )
      return true;
    // Without `refused`: a part cannot tell its own value in the pair.
    return this.#values.changed(request);
  }

  /** The values of the parts, the pair and its base64 form. */
  secrets(): readonly string[] {
    const pair = this.#values.current();
    if (pair === undefined) return this.#values.secrets();
    const joined = `${pair.username}:${pair.password}`;
    return [...this.#values.secrets(), joined, encode(joined)];
  }
}
