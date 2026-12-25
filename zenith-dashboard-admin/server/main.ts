/** Server of the business dashboard: `deno task start --config ../dashboard.json`. */
import { fromFileUrl } from "@std/path";
import { listen, loadConfig, stopOnConfigError } from "../../zenith-dashboard-core/server/cli.ts";
import { createAdmin } from "./app.ts";
import { parseAdminConfig } from "./config.ts";

const HELP = `Zenith Admin Dashboard

  --config <file>            JSON configuration, or a module (.ts, .js, .mjs) that exports it by default (or ZENITH_DASHBOARD_CONFIG_FILE; ZENITH_DASHBOARD_CONFIG holds the JSON itself)
  --host, --port             Where it listens: 127.0.0.1 and 4041
  --mountPath <path>         Serve under a path
  --trustProxy               Believe X-Forwarded-* of the proxy in front
  --allowInsecureHTTP        Accept plain HTTP from other machines
  --sslKey, --sslCert        Serve HTTPS
  --cookieSessionSecret      At least 32 characters; the same in every replica
  --cookieSessionMaxAge      Seconds a session lasts
  --help

  A single app without a file:
  --appId, --serverURL, --appName

People sign in with their Zenith account: there is no master key and no users[] here.`;

if (import.meta.main) {
  if (Deno.args.includes("--help")) console.log(HELP);
  else {
    try {
      const config = await loadConfig(Deno.args, (name) => Deno.env.get(name), parseAdminConfig);
      await listen(config, createAdmin({ config, distDir: fromFileUrl(new URL("../dist", import.meta.url)) }));
    } catch (e) {
      stopOnConfigError(e);
    }
  }
}
