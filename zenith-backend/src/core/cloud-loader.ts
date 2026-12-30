/**
 * @module @zenith/core/cloud-loader
 *
 * The Cloud Code of one app (`cloud` in `serveZenith` and `createZenithApp`): a function that registers it.
 */
import { resolve, toFileUrl } from "@std/path";
import { Zen } from "./cloud.ts";
import { asRequest, zenithContext } from "./context.ts";

/** Registers the Cloud Code of one app: what it defines with `Zen` belongs to that app alone. */
export type ZenithCloudFunction = (zen: typeof Zen) => void | Promise<void>;

/**
 * Cloud Code of one app: the function, or the path or URL of a module whose default export is one. A path is relative
 * to the working directory. The function runs once per app, so several can use the same module.
 */
export type ZenithCloud = ZenithCloudFunction | string | URL;

async function cloudFunction(cloud: string | URL): Promise<ZenithCloudFunction> {
  const url = cloud instanceof URL || /^[a-z][a-z0-9+.-]+:\/\//i.test(cloud)
    ? String(cloud)
    : toFileUrl(resolve(cloud)).href;
  const main = (await asRequest(() => import(url))).default;
  if (typeof main !== "function") {
    throw new Error(
      `cloud: ${cloud} has no default export to run. Write \`export default (Zen) => { … }\`, or load it with ` +
        "cloudCodePath if it is for every app.",
    );
  }
  return main;
}

/** Runs `cloud` for `appId`. The module itself loads as shared code: only what its function registers is the app's. */
export async function loadCloud(cloud: ZenithCloud, appId: string): Promise<void> {
  const main = typeof cloud === "function" ? cloud : await cloudFunction(cloud);
  await zenithContext.run({ appId, job: "cloud" }, () => main(Zen));
}
