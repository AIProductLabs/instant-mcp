// Presets: maintained configurations for common APIs, one directory each
// under presets/ in the package (see specs/027-presets). A preset is a
// configuration file and a README. The OpenAPI description is not shipped:
// `instant-mcp init <name>` downloads it from the preset's `api.source.url`.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** What a preset's directory is named, and what `init` takes for one. */
export const PRESET_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

export const PRESET_CONFIG_FILE = "instant-mcp.yaml";
export const PRESET_README_FILE = "README.md";

/** The first line of a preset's configuration: its one-line description. */
const DESCRIPTION_LINE = /^# Preset: (.+)$/;

export interface PresetInfo {
  readonly name: string;
  /** One line, from the first line of the preset's configuration. */
  readonly description: string;
}

export interface Preset extends PresetInfo {
  /** The text of the preset's configuration file, as shipped. */
  readonly configText: string;
  /** Absolute path of the preset's README. */
  readonly readmePath: string;
}

/** The presets of this package; resolves from both `src/presets` and `dist/presets`. */
export function defaultPresetsDir(): string {
  return fileURLToPath(new URL("../../presets/", import.meta.url));
}

/** The description a preset's configuration states in its first line. */
export function presetDescription(configText: string): string | undefined {
  const first = configText.split(/\r?\n/, 1)[0] ?? "";
  return DESCRIPTION_LINE.exec(first)?.[1]?.trim() || undefined;
}

/** The preset with this name, or undefined when there is none. */
export function readPreset(dir: string, name: string): Preset | undefined {
  // The name becomes a path segment, so it is checked before it is used.
  if (!PRESET_NAME.test(name)) return undefined;
  let configText: string;
  try {
    configText = readFileSync(join(dir, name, PRESET_CONFIG_FILE), "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw error;
  }
  return {
    name,
    description: presetDescription(configText) ?? name,
    configText,
    readmePath: join(dir, name, PRESET_README_FILE),
  };
}

/** Every preset in the directory, by name. Empty when there is no directory. */
export function listPresets(dir: string): Preset[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return [];
    throw error;
  }
  return names
    .sort()
    .map((name) => readPreset(dir, name))
    .filter((preset) => preset !== undefined);
}
