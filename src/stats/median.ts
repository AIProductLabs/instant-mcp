/** Samples kept as they are. Up to this many, the median is exact. */
export const MAX_EXACT_SAMPLES = 4096;
/** Past that, how far the median may be from the true one, as a fraction. */
export const MEDIAN_RELATIVE_ERROR = 0.01;

// Bucket k holds the values in (GAMMA^(k-1), GAMMA^k]. Answering with the
// point 2 * GAMMA^k / (GAMMA + 1) is within MEDIAN_RELATIVE_ERROR of every
// value in the bucket.
const GAMMA = (1 + MEDIAN_RELATIVE_ERROR) / (1 - MEDIAN_RELATIVE_ERROR);
const LOG_GAMMA = Math.log(GAMMA);
/** The bucket of 0, below the bucket of 1 (which is 0). */
const ZERO_BUCKET = -1;

function bucketOf(value: number): number {
  return value < 1 ? ZERO_BUCKET : Math.ceil(Math.log(value) / LOG_GAMMA);
}

function valueOf(bucket: number): number {
  return bucket === ZERO_BUCKET
    ? 0
    : Math.round((2 * Math.pow(GAMMA, bucket)) / (GAMMA + 1));
}

/**
 * The median of a stream of non-negative whole numbers (milliseconds, bytes)
 * in bounded memory, so that a log of any length can be read. The first
 * {@link MAX_EXACT_SAMPLES} values are kept and the median is exact. Past
 * that, values are counted in buckets whose width grows with the value, and
 * the median is within {@link MEDIAN_RELATIVE_ERROR} of the true one. The
 * number of buckets depends on the range of the values, not on how many
 * there are: under 1,900 for every value up to Number.MAX_SAFE_INTEGER.
 */
export class RunningMedian {
  #exact: number[] | undefined = [];
  readonly #buckets = new Map<number, number>();
  #count = 0;

  /** `value` must be finite and not negative. */
  add(value: number): void {
    const whole = Math.min(Math.round(value), Number.MAX_SAFE_INTEGER);
    this.#count += 1;
    if (this.#exact !== undefined) {
      this.#exact.push(whole);
      if (this.#exact.length <= MAX_EXACT_SAMPLES) return;
      for (const kept of this.#exact) this.#bucket(kept);
      this.#exact = undefined;
      return;
    }
    this.#bucket(whole);
  }

  #bucket(value: number): void {
    const bucket = bucketOf(value);
    this.#buckets.set(bucket, (this.#buckets.get(bucket) ?? 0) + 1);
  }

  /** Undefined when nothing was added. A whole number otherwise. */
  median(): number | undefined {
    if (this.#count === 0) return undefined;
    if (this.#exact !== undefined) {
      const sorted = [...this.#exact].sort((a, b) => a - b);
      const middle = Math.floor(sorted.length / 2);
      return sorted.length % 2 === 1
        ? sorted[middle]
        : Math.round(((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2);
    }
    // The same definition as above: the middle value, or the mean of the
    // two middle values when the count is even. Each is within the error of
    // the value it stands for, and so is their mean.
    const lowerRank = Math.floor((this.#count - 1) / 2);
    const upperRank = Math.floor(this.#count / 2);
    let lower: number | undefined;
    let seen = 0;
    for (const bucket of [...this.#buckets.keys()].sort((a, b) => a - b)) {
      seen += this.#buckets.get(bucket) ?? 0;
      if (lower === undefined && seen > lowerRank) lower = valueOf(bucket);
      if (lower !== undefined && seen > upperRank)
        return Math.round((lower + valueOf(bucket)) / 2);
    }
    return undefined;
  }
}
