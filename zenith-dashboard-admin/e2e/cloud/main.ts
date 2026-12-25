/** Cloud Code of the Zenith the tests talk to: a micro-app to license. */
import { Zen } from "../../../zenith-backend/src/mod.ts";

Zen.Apps.define({
  id: "store",
  functions: "store_",
  plans: { team: { requestsPerDay: 1000 }, solo: { requestsPerDay: 100 } },
});
