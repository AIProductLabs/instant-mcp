// Shared by the property tests (see "Property tests" in CONTRIBUTING.md).
// Every property runs a bounded number of cases from one seed, so a run is
// repeatable: the same seed and count generate the same cases.
import * as fc from "fast-check";

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value))
    throw new Error(`${name} must be an integer, got ${JSON.stringify(raw)}`);
  return value;
}

/** Fixed in CI; the scheduled run passes a new one each time. */
export const SEED = envInt("PROPERTY_SEED", 60);
/** Cases per property. */
export const RUNS = Math.max(1, envInt("PROPERTY_RUNS", 200));
/** Vitest timeout for one property, scaled with the number of cases. */
export const TIMEOUT_MS = Math.max(30_000, RUNS * 250);

/**
 * Run a property; on failure the error names the seed and the command to repeat it.
 * fast-check's own report (counterexample, shrinks) comes first, then the error the
 * predicate threw, then the command.
 */
export async function check<Ts>(
  property: fc.Property<Ts>,
  params: fc.Parameters<Ts> = {},
): Promise<void> {
  const settings = { seed: SEED, numRuns: RUNS, ...params };
  try {
    await fc.assert(property, settings);
  } catch (failure) {
    const report = failure instanceof Error ? failure.message : String(failure);
    const cause: unknown = failure instanceof Error ? failure.cause : undefined;
    const detail =
      cause === undefined
        ? ""
        : `\n\n${cause instanceof Error ? cause.message : String(cause)}`;
    throw new Error(
      `${report}${detail}\n\n` +
        `Reproduce with: PROPERTY_SEED=${settings.seed} PROPERTY_RUNS=${RUNS} npm run test:property`,
      { cause: failure },
    );
  }
}

/** Text an attacker would try: separators, encodings, controls, and Unicode that hides or reorders. */
export const HOSTILE_STRINGS: readonly string[] = [
  "",
  " ",
  ".",
  "..",
  "../admin",
  "..\\admin",
  "a/b",
  "a\\b",
  "%2e%2e",
  "%2E%2E%2Fadmin",
  "%2f",
  "%5C",
  "%252e%252e%252f",
  "%",
  "%zz",
  "%c0%af",
  "//evil.test/x",
  "http://evil.test/",
  "@evil.test",
  ":8443",
  "evil.test?x=1",
  "x#frag",
  "a&b=c",
  "a=b",
  "a+b",
  "a;b",
  "'",
  '"',
  "<script>",
  "\r\nX-Injected: 1",
  "a\nb",
  "a\rb",
  "a\tb",
  "\u0000",
  "a\u0000b",
  "\u001b[31mred",
  "\u007f",
  "\u0085",
  "\u200bzero\u200dwidth",
  "\u202eright-to-left",
  "\u2066isolate\u2069",
  "\ufeffbom",
  "tag\u{E0001}\u{E0068}\u{E0069}\u{E007F}ged",
  "\udb40\u200b\udc41split tag",
  "\u2028line\u2029para",
  "caf\u00e9",
  "\u65e5\u672c\u8a9e",
  "\ud83d\ude00",
  "\ud800",
  "\udc00x",
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "hasOwnProperty",
  "x".repeat(5000),
  "\u202e".repeat(300),
  " padded ",
  "line one\n\n\n\nline two  \n",
];

/** Any string, weighted toward the hostile ones and toward mixes of them. */
export const hostileString: fc.Arbitrary<string> = fc.oneof(
  { weight: 3, arbitrary: fc.constantFrom(...HOSTILE_STRINGS) },
  { weight: 2, arbitrary: fc.string({ maxLength: 12 }) },
  { weight: 2, arbitrary: fc.string({ unit: "binary", maxLength: 12 }) },
  {
    weight: 2,
    arbitrary: fc
      .array(
        fc.oneof(
          fc.constantFrom(...HOSTILE_STRINGS),
          fc.string({ maxLength: 4 }),
        ),
        { minLength: 2, maxLength: 4 },
      )
      .map((parts) => parts.join("")),
  },
);

/** Keys that reach `Object.prototype` when an object is used as a map carelessly. */
export const PROTO_KEYS = [
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "valueOf",
  "hasOwnProperty",
  "__defineGetter__",
] as const;
