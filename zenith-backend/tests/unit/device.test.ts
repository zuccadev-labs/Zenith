/** The browser and system of a request, from the User-Agent its client sends. */
import { assertEquals } from "@std/assert";
import { deviceOf } from "../../src/core/device.ts";

const WEBKIT = "AppleWebKit/537.36 (KHTML, like Gecko)";

Deno.test("deviceOf: the browser and the system, not the ones each also claims to be", () => {
  for (
    const [ua, browser, system] of [
      [
        `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${WEBKIT} Chrome/143.0.0.0 Safari/537.36`,
        "Chrome",
        "Windows",
      ],
      [
        `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${WEBKIT} Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0`,
        "Edge",
        "Windows",
      ],
      [
        `Mozilla/5.0 (X11; Linux x86_64) ${WEBKIT} Chrome/143.0.0.0 Safari/537.36 OPR/120.0.0.0`,
        "Opera",
        "Linux",
      ],
      [
        `Mozilla/5.0 (Linux; Android 15; SM-S931B) ${WEBKIT} SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36`,
        "Samsung Internet",
        "Android",
      ],
      [
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15",
        "Safari",
        "macOS",
      ],
      [
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0.0.0 Mobile/15E148 Safari/604.1",
        "Chrome",
        "iOS",
      ],
      [
        "Mozilla/5.0 (Android 15; Mobile; rv:142.0) Gecko/142.0 Firefox/142.0",
        "Firefox",
        "Android",
      ],
      [
        `Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) ${WEBKIT} Chrome/143.0.0.0 Safari/537.36`,
        "Chrome",
        "ChromeOS",
      ],
    ] as const
  ) assertEquals(deviceOf(ua), { browser, system }, ua);
  assertEquals(deviceOf("okhttp/4.12.0", "a4.3.0"), { system: "Android" });
  assertEquals(deviceOf("MyApp/1 CFNetwork/1490 Darwin/23", "i5.1.1"), { system: "iOS" });
  assertEquals(deviceOf("curl/8.14.1", "js8.6.0"), undefined);
  assertEquals(deviceOf(null), undefined);
});
