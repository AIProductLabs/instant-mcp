// Library entry: the operating system's keychain (see docs/library.md).
import { systemKeychain as platformKeychain } from "../keychain/index.js";
import type { Keychain } from "../keychain/index.js";

/**
 * The keychain of the operating system this process runs on: the macOS
 * Keychain, Windows Credential Manager, or the Secret Service on Linux.
 * Pass it to `createRuntime` as `keychain` for what the CLI does with
 * `credentials.keychain`. Calling this starts nothing; the platform's own
 * tool is started when an entry is read. On any other platform, and where
 * there is no keychain, every method rejects with `KeychainError`.
 */
export function systemKeychain(): Keychain {
  return platformKeychain();
}
