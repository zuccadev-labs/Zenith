/**
 * @module @zenith/traits/timeseries/store
 *
 * Where the points of a series live. The trait checks what callers send; a store only reads and writes.
 */

export type Aggregator = "avg" | "sum" | "min" | "max" | "count";

export interface SeriesPoint {
  readonly metric: string;
  readonly value: number;
  /** Unix milliseconds. */
  readonly timestamp: number;
  readonly tags: Readonly<Record<string, string>>;
}

export interface SeriesRange {
  readonly metric: string;
  /** Both ends included. */
  readonly from: number;
  readonly to: number;
  /** The points must have all of them. */
  readonly tags: Readonly<Record<string, string>>;
}

/** The values of one interval; `start` is where it begins. */
export interface SeriesBucket {
  readonly start: number;
  readonly value: number;
  readonly count: number;
}

export interface TimeSeriesStore {
  readonly kind: "mongo" | "scylla";
  write(points: readonly SeriesPoint[]): Promise<void>;
  /** The oldest `limit` points of the range, in order of time. */
  read(range: SeriesRange, limit: number): Promise<Omit<SeriesPoint, "metric">[]>;
  /** One bucket for each interval with points, in order of time; without `intervalMs`, one for the whole range. */
  aggregate(range: SeriesRange, fn: Aggregator, intervalMs?: number): Promise<SeriesBucket[]>;
  metrics(): Promise<string[]>;
  close?(): Promise<void>;
}

/** Where a timestamp's interval starts. Intervals are aligned to the Unix epoch. */
export const bucketStart = (ts: number, intervalMs: number) =>
  Math.floor(ts / intervalMs) * intervalMs;
