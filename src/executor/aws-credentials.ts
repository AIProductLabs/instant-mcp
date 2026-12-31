// The `aws-sigv4` credential (specs/276-signed-requests): where the keys come
// from, and that every request is signed as it leaves. The signature itself
// is in aws-sigv4.ts.
import {
  awsValueProblem,
  type AwsCredentialsRef,
  type AwsKeyPart,
  type CredentialSource,
} from "../config/index.js";
import { signRequest, type AwsKeys } from "./aws-sigv4.js";
import type {
  AppliedCredential,
  CredentialProvider,
  CredentialRequest,
  CredentialUnavailable,
  RefusedCredentialRequest,
} from "./types.js";
import { PAIR_PART } from "./username-password.js";

interface Part {
  readonly source: CredentialSource;
  readonly provider: CredentialProvider;
}

/**
 * An AWS access key that signs each request. The keys are read from the
 * places the configuration names and from nowhere else: a variable for every
 * call, a keychain entry kept for a short time.
 */
export class AwsCredentialProvider implements CredentialProvider {
  /** AWS mostly says 403, which also means "not allowed". */
  readonly refusedStatuses: ReadonlySet<number> = new Set([401, 403]);
  readonly #ref: AwsCredentialsRef;
  readonly #accessKeyId: Part | undefined;
  readonly #secret: Part;
  readonly #sessionToken: Part | undefined;
  readonly #now: () => number;
  /** The keys each credential handed out was made for. */
  readonly #keys = new WeakMap<AppliedCredential, AwsKeys>();

  constructor(
    ref: AwsCredentialsRef,
    providerFor: (source: CredentialSource) => CredentialProvider,
    now: () => number = Date.now,
  ) {
    const part = (source: CredentialSource): Part => ({
      source,
      provider: providerFor(source),
    });
    this.#ref = ref;
    this.#accessKeyId =
      ref.accessKeyIdEnv === undefined
        ? undefined
        : part({ env: ref.accessKeyIdEnv });
    this.#secret = part(
      ref.keychain === undefined
        ? { env: ref.env }
        : { keychain: ref.keychain },
    );
    this.#sessionToken =
      ref.sessionTokenEnv === undefined
        ? undefined
        : part({ env: ref.sessionTokenEnv });
    this.#now = now;
  }

  async resolve(
    context: CredentialRequest,
  ): Promise<AppliedCredential | CredentialUnavailable> {
    const keys = await this.#read(context);
    if ("unavailable" in keys) return keys;
    const applied: AppliedCredential = {
      headers: {},
      perRequest: {
        usesClock: true,
        send: (client, request, { secrets }) => {
          const signed = signRequest(request, keys, this.#ref, this.#now());
          secrets.push(
            keys.secretAccessKey,
            keys.sessionToken ?? "",
            signed.authorization,
            signed.signature,
          );
          return client.send(signed.request);
        },
      },
    };
    this.#keys.set(applied, keys);
    return applied;
  }

  /** True only when the places now give other keys than the refused ones. */
  async invalidate(context: RefusedCredentialRequest): Promise<boolean> {
    const { refused, ...request } = context;
    const used = refused === undefined ? undefined : this.#keys.get(refused);
    await this.#secret.provider.invalidate?.(request);
    const now = await this.#read(request);
    return (
      used !== undefined &&
      !("unavailable" in now) &&
      (used.accessKeyId !== now.accessKeyId ||
        used.secretAccessKey !== now.secretAccessKey ||
        used.sessionToken !== now.sessionToken)
    );
  }

  /** Not the access key id, which AWS treats as a name. */
  secrets(): readonly string[] {
    return [this.#secret, this.#sessionToken].flatMap(
      (part) => part?.provider.secrets({}) ?? [],
    );
  }

  async #read(
    context: CredentialRequest,
  ): Promise<AwsKeys | CredentialUnavailable> {
    const accessKeyId =
      this.#accessKeyId === undefined
        ? (this.#ref.accessKeyId ?? "")
        : await valueOf(this.#accessKeyId, "accessKeyId", context);
    if (typeof accessKeyId !== "string") return accessKeyId;
    const secretAccessKey = await valueOf(
      this.#secret,
      "secretAccessKey",
      context,
    );
    if (typeof secretAccessKey !== "string") return secretAccessKey;
    if (this.#sessionToken === undefined)
      return { accessKeyId, secretAccessKey };
    const sessionToken = await valueOf(
      this.#sessionToken,
      "sessionToken",
      context,
    );
    if (typeof sessionToken !== "string") return sessionToken;
    return { accessKeyId, secretAccessKey, sessionToken };
  }
}

async function valueOf(
  { source, provider }: Part,
  part: AwsKeyPart,
  context: CredentialRequest,
): Promise<string | CredentialUnavailable> {
  const answer = await provider.resolve(context);
  if ("unavailable" in answer) return answer;
  const value = answer.headers[PAIR_PART] ?? "";
  if (awsValueProblem(part, value) === undefined) return value;
  return source.env !== undefined
    ? { unavailable: "env-invalid", env: source.env, place: "aws-key" }
    : {
        unavailable: "keychain-invalid",
        keychain: source.keychain,
        place: "aws-key",
      };
}
