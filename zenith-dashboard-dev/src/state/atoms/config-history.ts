import { readPreference, writePreference } from "@core/state/storage";

/** An earlier value of a Config parameter, as this browser saw it change. */
export interface PastValue {
  at: string;
  value?: unknown;
}

const isHistory = (v: unknown): v is PastValue[] =>
  Array.isArray(v) && v.every((x) => typeof (x as PastValue | null)?.at === "string");
const keyOf = (slug: string, name: string) => `config:${slug}:${name}`;

export const readHistory = (slug: string, name: string): PastValue[] =>
  readPreference(keyOf(slug, name), isHistory) ?? [];

/** Keeps the value being replaced, newest first. `limit` is the app's `cloudConfigHistoryLimit`. */
export function remember(slug: string, name: string, value: unknown, limit: number, at = new Date()): void {
  if (value === undefined || limit <= 0) return;
  writePreference(keyOf(slug, name), [{ at: at.toISOString(), value }, ...readHistory(slug, name)].slice(0, limit));
}
