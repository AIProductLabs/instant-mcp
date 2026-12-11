// The package ships no types. These are the parts of oidc-provider 9.16.1
// that src/auth-server uses, and nothing more: the version is pinned
// exactly, and test/auth-server holds what this mode relies on.
declare module "oidc-provider" {
  import type { IncomingMessage, ServerResponse } from "node:http";

  /** What an adapter stores for one model instance. */
  export type AdapterPayload = Record<string, unknown>;

  export interface Adapter {
    upsert(
      id: string,
      payload: AdapterPayload,
      expiresIn: number,
    ): Promise<void>;
    find(id: string): Promise<AdapterPayload | undefined>;
    findByUid(uid: string): Promise<AdapterPayload | undefined>;
    findByUserCode(userCode: string): Promise<AdapterPayload | undefined>;
    consume(id: string): Promise<void>;
    destroy(id: string): Promise<void>;
    revokeByGrantId(grantId: string): Promise<void>;
  }

  export interface Interaction {
    readonly uid: string;
    readonly returnTo: string;
    readonly exp: number;
    readonly params: Readonly<Record<string, unknown>>;
    result?: Record<string, unknown>;
    save(ttl: number): Promise<string>;
    destroy(): Promise<void>;
  }

  export interface Grant {
    addResourceScope(resource: string, scope: string): void;
    save(): Promise<string>;
  }

  export interface Client {
    readonly clientId: string;
    readonly clientName?: string;
    readonly redirectUris: readonly string[];
    grantTypeAllowed(type: string): boolean;
  }

  export interface Token {
    readonly kind: string;
    readonly grantId?: string;
  }

  export interface KoaContext {
    path: string;
    method: string;
    query: Record<string, string | string[] | undefined>;
    type: string;
    status: number;
    body: unknown;
    set(name: string, value: string | string[]): void;
    get(name: string): string;
    response: { get(name: string): string | string[] };
    oidc?: {
      readonly result?: Record<string, unknown>;
      readonly route?: string;
    };
  }

  export default class Provider {
    constructor(issuer: string, configuration: Record<string, unknown>);
    proxy: boolean;
    callback(): (
      req: IncomingMessage,
      res: ServerResponse,
    ) => Promise<void> | void;
    use(
      middleware: (ctx: KoaContext, next: () => Promise<void>) => Promise<void>,
    ): void;
    on(event: string, listener: (...args: unknown[]) => void): this;
    readonly Interaction: {
      find(uid: string): Promise<Interaction | undefined>;
    };
    readonly Grant: new (payload: Record<string, unknown>) => Grant;
    readonly Client: { find(id: string): Promise<Client | undefined> };
    readonly RefreshToken: {
      prototype: { generateTokenId(this: Token): string };
    };
  }

  export namespace interactionPolicy {
    // eslint-disable-next-line @typescript-eslint/no-extraneous-class -- the library's own shape
    class Check {
      constructor(
        reason: string,
        description: string,
        error: string,
        check: (ctx: KoaContext) => boolean | Promise<boolean>,
      );
      static readonly REQUEST_PROMPT: true;
      static readonly NO_NEED_TO_PROMPT: false;
    }
    // eslint-disable-next-line @typescript-eslint/no-extraneous-class -- the library's own shape
    class Prompt {
      constructor(
        info: { name: string; requestable?: boolean },
        ...checks: Check[]
      );
    }
    interface Policy extends Array<Prompt> {
      clear(): void;
      add(prompt: Prompt, index?: number): void;
    }
    function base(): Policy;
  }

  export namespace errors {
    class OIDCProviderError extends Error {
      error: string;
      error_description?: string;
      status: number;
      statusCode: number;
      allow_redirect?: boolean;
    }
    class InvalidGrant extends OIDCProviderError {
      constructor(detail?: string);
    }
    class InvalidTarget extends OIDCProviderError {
      constructor(description?: string, detail?: string);
    }
  }
}
