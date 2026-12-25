/**
 * The device of a request in two words, "Firefox" and "Windows", so that a user recognizes a session of theirs in a
 * list. The whole `User-Agent` is not kept: it tells browsers apart far more than that needs. What it says is what the
 * client wants to say: it names a session, it proves nothing.
 */
export interface Device {
  /** The browser, when it is one of the known ones. */
  readonly browser?: string;
  /** The operating system. */
  readonly system?: string;
}

/** In order: Edge, Opera and Samsung's browser also say Chrome, and Chrome also says Safari. */
const BROWSERS: ReadonlyArray<[RegExp, string]> = [
  [/\bEdg(e|A|iOS)?\//, "Edge"],
  [/\b(OPR|Opera|OPiOS)\//, "Opera"],
  [/\bSamsungBrowser\//, "Samsung Internet"],
  [/\b(Firefox|FxiOS)\//, "Firefox"],
  [/\b(Chrome|CriOS)\//, "Chrome"],
  [/\bVersion\/[\d.]+.* Safari\//, "Safari"],
];

/** In order: an iPhone also says Mac OS X, and Android also says Linux. */
const SYSTEMS: ReadonlyArray<[RegExp, string]> = [
  [/\b(iPhone|iPad|iPod)\b/, "iOS"],
  [/\bAndroid\b/, "Android"],
  [/\bWindows\b/, "Windows"],
  [/\bCrOS\b/, "ChromeOS"],
  [/\bMac OS X\b|\bMacintosh\b/, "macOS"],
  [/\bLinux\b/, "Linux"],
];

const first = (list: ReadonlyArray<[RegExp, string]>, ua: string) =>
  list.find(([re]) => re.test(ua))?.[1];

/**
 * The device of `userAgent`, or undefined when it names none that is known. Parse's native SDKs do not name the
 * system in it, but in their version (`a4.3.0`, `i5.1.1`).
 */
export function deviceOf(userAgent?: string | null, clientVersion?: string): Device | undefined {
  const ua = (userAgent ?? "").slice(0, 512);
  const browser = first(BROWSERS, ua);
  const system = first(SYSTEMS, ua) ??
    (/^a\d/.test(clientVersion ?? "")
      ? "Android"
      : /^i\d/.test(clientVersion ?? "")
      ? "iOS"
      : undefined);
  if (!browser && !system) return undefined;
  return { ...(browser ? { browser } : {}), ...(system ? { system } : {}) };
}
