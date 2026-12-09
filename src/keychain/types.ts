// The operating system's keychain, as Instant MCP uses it (see
// specs/049-os-keychain): one secret per name, read when a tool is called
// and written only by `instant-mcp secret`.

/** `<service>/<account>`: both parts start with a letter or digit. */
export const SECRET_NAME_PATTERN =
  /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\/[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** The two parts of a name, as each keychain files them. */
export interface SecretName {
  readonly service: string;
  readonly account: string;
}

/** True when `credentials.keychain` and `secret set` accept this name. */
export function isSecretName(value: string): boolean {
  return SECRET_NAME_PATTERN.test(value);
}

/**
 * The parts of a name. The pattern leaves no character a command line, a
 * script or a keychain's own query syntax would read as anything but text.
 */
export function parseSecretName(value: string): SecretName | undefined {
  if (!isSecretName(value)) return undefined;
  const slash = value.indexOf("/");
  return { service: value.slice(0, slash), account: value.slice(slash + 1) };
}

export function formatSecretName(name: SecretName): string {
  return `${name.service}/${name.account}`;
}

/** The longest value `secret set` stores: what every keychain here can hold. */
export const MAX_SECRET_LENGTH = 2048;

/**
 * Why a value cannot be stored, or undefined when it can. A value is what
 * an HTTP header can carry and every keychain returns unchanged: printable
 * ASCII, with no space at either end. The reason never quotes the value.
 */
export function secretValueProblem(value: string): string | undefined {
  if (value === "") return "the value is empty";
  if (value.length > MAX_SECRET_LENGTH)
    return `the value is longer than ${MAX_SECRET_LENGTH} characters`;
  if (!/^[\x20-\x7E]*$/.test(value))
    return "the value has a character other than printable ASCII (a line break, a control character, or a character outside ASCII), which an HTTP header cannot carry";
  if (value.startsWith(" ") || value.endsWith(" "))
    return "the value begins or ends with a space";
  return undefined;
}

export type KeychainErrorCode =
  /** There is no keychain to use here: no tool, no service, no session. */
  | "unavailable"
  /** The keychain is there and refused or failed. */
  | "failed";

/**
 * A keychain that could not be used. The message names the keychain and
 * what its tool reported, and never holds a secret: a tool's own output is
 * not copied into it.
 */
export class KeychainError extends Error {
  override readonly name = "KeychainError";
  constructor(
    readonly code: KeychainErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface KeychainReadOptions {
  /** Stops the read: the tool is ended and the read rejects. */
  readonly signal?: AbortSignal;
}

/**
 * One keychain. Every method rejects with {@link KeychainError} when the
 * keychain cannot be used.
 */
export interface Keychain {
  /** What to call it in a message: "the macOS Keychain". */
  readonly label: string;
  /** The secret, or undefined when the keychain has none under this name. */
  get(
    name: SecretName,
    options?: KeychainReadOptions,
  ): Promise<string | undefined>;
  /** Stores the secret, in place of any the name already had. */
  set(name: SecretName, value: string): Promise<void>;
  /** Removes the secret. False when there was none. */
  delete(name: SecretName): Promise<boolean>;
  /** The names `set` stored, sorted. Never a value. */
  list(): Promise<readonly string[]>;
}
