// The browser of the e2e tests: Chrome (E2E_CHROME), or Playwright's `E2E_BROWSER=firefox` | `webkit`.
import { chromium, firefox, webkit } from "playwright-core";

export const BROWSER = process.env.E2E_BROWSER ?? "chrome";

/** `media`: a made-up camera and microphone, and sound without a click. */
export function launch({ media = false } = {}) {
  if (BROWSER === "webkit") return webkit.launch();
  if (BROWSER === "firefox") {
    return firefox.launch({
      firefoxUserPrefs: media
        ? {
          "media.navigator.streams.fake": true,
          "media.navigator.permission.disabled": true,
          "media.autoplay.default": 0,
          // The media server of the tests is only on 127.0.0.1.
          "media.peerconnection.ice.loopback": true,
          "media.peerconnection.ice.obfuscate_host_addresses": false,
        }
        : {},
    });
  }
  if (BROWSER !== "chrome") throw new Error(`E2E_BROWSER: "${BROWSER}" is not chrome, firefox or webkit`);
  return chromium.launch({
    executablePath: process.env.E2E_CHROME ?? "/usr/bin/google-chrome",
    args: media ? ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"] : [],
  });
}
