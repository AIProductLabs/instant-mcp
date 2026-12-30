/** Why a Bruno collection cannot be read. The message never quotes a file. */
export class BrunoImportError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "BrunoImportError";
  }
}
