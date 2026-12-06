import { readFileSync } from "node:fs";

/** Reads the package version; resolves from both `src/cli` and `dist/cli`. */
export function readVersion(): string {
  const pkgUrl = new URL("../../package.json", import.meta.url);
  const pkg = JSON.parse(readFileSync(pkgUrl, "utf8")) as { version?: unknown };
  return typeof pkg.version === "string" ? pkg.version : "0.0.0";
}
