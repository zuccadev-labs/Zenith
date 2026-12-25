/** Server of the developer's dashboard: `deno task start --config ../dashboard.json`. */
import { fromFileUrl } from "@std/path";
import { run } from "../../zenith-dashboard-core/server/mod.ts";

if (import.meta.main) await run(Deno.args, fromFileUrl(new URL("../dist", import.meta.url)));
