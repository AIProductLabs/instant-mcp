/** A tool argument that cannot be turned into a safe request. */
export class ArgumentError extends Error {
  override readonly name = "ArgumentError";
}
