/** Preferences in this browser. Versioned by name, and never the reason a screen fails. */
const PREFIX = "zenith-dashboard:v1:";

export function readPreference<T>(key: string, valid: (v: unknown) => v is T): T | undefined {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    if (raw === null) return undefined;
    const value: unknown = JSON.parse(raw);
    return valid(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

export function writePreference(key: string, value: unknown): void {
  try {
    if (value === undefined) localStorage.removeItem(PREFIX + key);
    else localStorage.setItem(PREFIX + key, JSON.stringify(value));
  } catch {
    // Storage is off or full: the choice lasts as long as the page.
  }
}

/** The preferences whose key starts so, by what comes after it. */
export function preferencesUnder(prefix: string): [string, unknown][] {
  try {
    return Object.keys(localStorage).filter((k) => k.startsWith(PREFIX + prefix)).sort().map((k) => {
      const key = k.slice(PREFIX.length);
      return [key.slice(prefix.length), readPreference(key, (_v): _v is unknown => true)];
    });
  } catch {
    return [];
  }
}
