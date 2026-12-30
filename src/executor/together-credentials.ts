import type {
  AppliedCredential,
  CredentialContext,
  CredentialProvider,
  CredentialRequest,
  CredentialUnavailable,
  RefusedCredentialRequest,
} from "./types.js";

/**
 * Several credentials that go on one request, each from a provider of its
 * own. Nothing is sent unless every one of them is there: a request with
 * some of its credentials would be refused, and says less about why.
 *
 * The configuration has checked that no two go in the same place, so what
 * the providers give is put together without one replacing another.
 */
export class TogetherCredentialProvider implements CredentialProvider {
  /** What each provider gave for a credential handed out, in their order. */
  readonly #parts = new WeakMap<
    AppliedCredential,
    readonly AppliedCredential[]
  >();

  constructor(private readonly providers: readonly CredentialProvider[]) {}

  async resolve(
    context: CredentialRequest,
  ): Promise<AppliedCredential | CredentialUnavailable> {
    const answers = await Promise.all(
      this.providers.map((provider) => provider.resolve(context)),
    );
    const parts: AppliedCredential[] = [];
    for (const answer of answers) {
      // The first one missing, in the order of the file, is the one named.
      if ("unavailable" in answer) return answer;
      parts.push(answer);
    }
    const query = parts.flatMap((part) => Object.entries(part.query ?? {}));
    const cookies = parts.flatMap((part) => Object.entries(part.cookies ?? {}));
    const soap = parts.flatMap((part) =>
      Object.entries(part.soapHeaders ?? {}),
    );
    const applied: AppliedCredential = {
      headers: Object.fromEntries(
        parts.flatMap((part) => Object.entries(part.headers)),
      ),
      ...(query.length > 0 && { query: Object.fromEntries(query) }),
      ...(cookies.length > 0 && { cookies: Object.fromEntries(cookies) }),
      ...(soap.length > 0 && { soapHeaders: Object.fromEntries(soap) }),
    };
    this.#parts.set(applied, parts);
    return applied;
  }

  /**
   * The API does not say which credential it refused, so each provider is
   * told of its own. One that has a new value is reason enough to try again.
   */
  async invalidate(context: RefusedCredentialRequest): Promise<boolean> {
    const { refused, ...request } = context;
    const parts = refused === undefined ? undefined : this.#parts.get(refused);
    const changed = await Promise.all(
      this.providers.map((provider, index) => {
        const part = parts?.[index];
        return (
          provider.invalidate?.({
            ...request,
            ...(part !== undefined && { refused: part }),
          }) ?? false
        );
      }),
    );
    return changed.includes(true);
  }

  secrets(context: CredentialContext): readonly string[] {
    return this.providers.flatMap((provider) => provider.secrets(context));
  }
}
