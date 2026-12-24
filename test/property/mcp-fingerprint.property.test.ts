// Properties of the canonical form and the fingerprint of a tool definition
// (specs/137-mcp-upstream, "Testing"): the same definition with its members
// in another order has the same fingerprint, and a change to any of the
// seven fields changes it.
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  canonicalJson,
  DEFINITION_FIELDS,
  definitionFingerprint,
  parseSnapshot,
  renderSnapshot,
  snapshotOf,
  type UpstreamToolDefinition,
} from "../../src/mcp-upstream/index.js";
import { check, TIMEOUT_MS } from "./support.js";

const json = fc.jsonValue({ maxDepth: 4 });

/** The same value with the members of every object in another order. */
function shuffled(value: unknown, seed: number): unknown {
  if (Array.isArray(value))
    return value.map((item) => shuffled(item, seed + 1));
  if (typeof value !== "object" || value === null) return value;
  const keys = Object.keys(value);
  const rotated = keys.map((_, i) => keys[(i + seed) % keys.length] ?? "");
  if (seed % 2 === 1) rotated.reverse();
  const out = Object.create(null) as Record<string, unknown>;
  for (const key of rotated)
    out[key] = shuffled((value as Record<string, unknown>)[key], seed + 1);
  return out;
}

const definition = fc
  .record(
    {
      name: fc.string({ minLength: 1 }),
      title: json,
      description: json,
      inputSchema: json,
      outputSchema: json,
      annotations: json,
      execution: json,
    },
    { requiredKeys: ["name"] },
  )
  .map((value) => value as UpstreamToolDefinition);

describe("the canonical form", () => {
  it(
    "is the same for the same value in another order",
    async () => {
      await check(
        fc.property(json, fc.nat(20), (value, seed) => {
          expect(canonicalJson(shuffled(value, seed))).toBe(
            canonicalJson(value),
          );
        }),
      );
    },
    TIMEOUT_MS,
  );

  it(
    "reads back as the same value",
    async () => {
      await check(
        fc.property(json, (value) => {
          expect(JSON.parse(canonicalJson(value))).toEqual(
            JSON.parse(JSON.stringify(value)),
          );
        }),
      );
    },
    TIMEOUT_MS,
  );
});

describe("the fingerprint", () => {
  it(
    "is the same for the same definition in another order",
    async () => {
      await check(
        fc.property(definition, fc.nat(20), (tool, seed) => {
          expect(
            definitionFingerprint(
              shuffled(tool, seed) as UpstreamToolDefinition,
            ),
          ).toBe(definitionFingerprint(tool));
        }),
      );
    },
    TIMEOUT_MS,
  );

  it(
    "changes when any one of the seven fields changes",
    async () => {
      await check(
        fc.property(
          definition,
          fc.constantFrom(...DEFINITION_FIELDS),
          json,
          (tool, field, value) => {
            const before = (tool as unknown as Record<string, unknown>)[field];
            const replacement = field === "name" ? `${tool.name}x` : value;
            fc.pre(
              before === undefined ||
                canonicalJson(before) !== canonicalJson(replacement),
            );
            const changed = { ...tool, [field]: replacement };
            expect(definitionFingerprint(changed)).not.toBe(
              definitionFingerprint(tool),
            );
          },
        ),
      );
    },
    TIMEOUT_MS,
  );
});

describe("the snapshot file", () => {
  it(
    "has the same bytes whatever order the list and its members came in",
    async () => {
      await check(
        fc.property(
          fc.uniqueArray(definition, { selector: (tool) => tool.name }),
          fc.nat(20),
          (tools, seed) => {
            const list = {
              protocolVersion: "2025-11-25",
              server: { name: "s", version: "1" },
              tools,
            };
            const other = {
              ...list,
              tools: [...tools]
                .reverse()
                .map((tool) => shuffled(tool, seed) as UpstreamToolDefinition),
            };
            const url = "https://mcp.example.com/mcp";
            const bytes = renderSnapshot(snapshotOf(url, list));
            expect(renderSnapshot(snapshotOf(url, other))).toEqual(bytes);
            // And it is read back as the same definitions.
            expect(
              parseSnapshot(bytes).tools.map(definitionFingerprint),
            ).toEqual(snapshotOf(url, list).tools.map(definitionFingerprint));
          },
        ),
      );
    },
    TIMEOUT_MS,
  );
});
