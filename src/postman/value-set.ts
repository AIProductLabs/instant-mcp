// Finds any of many values in a text. Both come from the file, so the work
// must not grow with the number of values, nor with how many lengths they
// have: it is the length of the text times the logarithm of the longest value.

import { randomInt } from "node:crypto";

/** A shorter value is not looked for: it is part of too many words. */
const SHORTEST = 4;
/** A value this long is found inside a longer word too. */
const LONG = 12;
const WORD = /[A-Za-z0-9]/;

/** True when a short value stands alone: `rex` is not in `trex`. */
function standsAlone(text: string, index: number, value: string): boolean {
  const end = index + value.length;
  return (
    value.length >= LONG ||
    !(
      (WORD.test(value[0] ?? "") && WORD.test(text[index - 1] ?? "")) ||
      (WORD.test(value.at(-1) ?? "") && WORD.test(text[end] ?? ""))
    )
  );
}

// Two rolling hashes, joined to one number of 52 bits. Every product stays
// below 2^53, so it is exact. The bases are random: a file cannot be made to
// have two pieces with one hash.
const PRIME = 2 ** 26 - 5;
const JOIN = 2 ** 26;
const BASES = [randomInt(2 ** 17, PRIME), randomInt(2 ** 17, PRIME)] as const;

/** The hash of every start of a text, and from them of any piece of it. */
class Hashes {
  private readonly first: Float64Array;
  private readonly second: Float64Array;

  constructor(
    text: string,
    private readonly powers: readonly [Float64Array, Float64Array],
  ) {
    this.first = Hashes.starts(text, BASES[0]);
    this.second = Hashes.starts(text, BASES[1]);
  }

  private static starts(text: string, base: number): Float64Array {
    const starts = new Float64Array(text.length + 1);
    let hash = 0;
    for (let i = 0; i < text.length; i++) {
      hash = (hash * base + text.charCodeAt(i)) % PRIME;
      starts[i + 1] = hash;
    }
    return starts;
  }

  /** The powers of both bases, up to the longest piece that is asked for. */
  static powers(longest: number): readonly [Float64Array, Float64Array] {
    const upTo = (base: number): Float64Array => {
      const powers = new Float64Array(longest + 1);
      let power = 1;
      for (let i = 0; i <= longest; i++) {
        powers[i] = power;
        power = (power * base) % PRIME;
      }
      return powers;
    };
    return [upTo(BASES[0]), upTo(BASES[1])];
  }

  private static piece(
    starts: Float64Array,
    powers: Float64Array,
    index: number,
    length: number,
  ): number {
    const before = ((starts[index] ?? 0) * (powers[length] ?? 0)) % PRIME;
    return ((starts[index + length] ?? 0) - before + PRIME) % PRIME;
  }

  at(index: number, length: number): number {
    const [first, second] = this.powers;
    return (
      Hashes.piece(this.first, first, index, length) * JOIN +
      Hashes.piece(this.second, second, index, length)
    );
  }
}

interface Index {
  /** The first characters of all values: most places in a text have none. */
  readonly starts: ReadonlySet<string>;
  /**
   * By length, then by hash: starts of values, each with the length of the
   * longest value that it begins with, or 0. A value of 13 characters has its
   * first 8, 12 and 13 here (8 + 4 + 1), so a search that tries 8, 4, 2 and 1
   * more characters in turn comes to it.
   */
  readonly steps: ReadonlyMap<number, ReadonlyMap<number, number>>;
  /** The largest power of two that is no longer than the longest value. */
  readonly widest: number;
  readonly powers: readonly [Float64Array, Float64Array];
}

function buildIndex(values: ReadonlySet<string>): Index {
  let longest = 0;
  for (const value of values) longest = Math.max(longest, value.length);
  const widest = 2 ** Math.floor(Math.log2(Math.max(longest, 1)));
  const powers = Hashes.powers(longest);
  const starts = new Set<string>();
  const steps = new Map<number, Map<number, number>>();
  /** The values that the current one begins with, the shortest first. */
  const within: string[] = [];
  // In this order a value comes right after those that it begins with.
  for (const value of [...values].sort()) {
    starts.add(value.slice(0, SHORTEST));
    while (within.length > 0 && !value.startsWith(within.at(-1) ?? ""))
      within.pop();
    within.push(value);
    const hashes = new Hashes(value, powers);
    let length = 0;
    let next = 0;
    let best = 0;
    for (let step = widest; step >= 1; step /= 2) {
      if (length + step > value.length) continue;
      length += step;
      for (; (within[next]?.length ?? Infinity) <= length; next++)
        best = within[next]?.length ?? 0;
      let known = steps.get(length);
      if (known === undefined) steps.set(length, (known = new Map()));
      known.set(hashes.at(0, length), best);
    }
  }
  return { starts, steps, widest, powers };
}

export class ValueSet {
  private readonly values = new Set<string>();
  private index: Index | undefined;

  constructor(private readonly replacement: string) {}

  add(value: string): void {
    if (value.length < SHORTEST) return;
    this.values.add(value);
    this.index = undefined;
  }

  /** A function that gives the length of the longest value at a place, or 0. */
  private finder(text: string): (index: number) => number {
    const { starts, steps, widest, powers } = (this.index ??= buildIndex(
      this.values,
    ));
    let hashes: Hashes | undefined;
    const holds = (index: number, length: number): boolean => {
      const found = text.slice(index, index + length);
      return this.values.has(found) && standsAlone(text, index, found);
    };
    return (index) => {
      if (!starts.has(text.slice(index, index + SHORTEST))) return 0;
      hashes ??= new Hashes(text, powers);
      let length = 0;
      let best = 0;
      for (let step = widest; step >= 1; step /= 2) {
        if (index + length + step > text.length) continue;
        const known = steps
          .get(length + step)
          ?.get(hashes.at(index, length + step));
        if (known === undefined) continue;
        length += step;
        best = known;
      }
      // Only a short value can be refused here, for a shorter one.
      while (best >= SHORTEST && !holds(index, best))
        best = Math.min(best, LONG) - 1;
      return best >= SHORTEST ? best : 0;
    };
  }

  within(text: string): boolean {
    const at = this.finder(text);
    for (let i = 0; i < text.length; i++) if (at(i) > 0) return true;
    return false;
  }

  remove(text: string): string {
    const at = this.finder(text);
    let out = "";
    let from = 0;
    for (let i = 0; i < text.length;) {
      const length = at(i);
      if (length === 0) i++;
      else {
        out += text.slice(from, i) + this.replacement;
        i += length;
        from = i;
      }
    }
    return out + text.slice(from);
  }
}
