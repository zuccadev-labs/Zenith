/** Cloud Code of the Zenith the tests talk to: a micro-app to license. */
import { Zen } from "../../../zenith-backend/src/mod.ts";

Zen.Apps.define({
  id: "store",
  name: "Shop",
  functions: "store_",
  limitsSchema: { requestsPerDay: { label: "Requests per day" } },
  plans: { team: { requestsPerDay: 1000 }, solo: { requestsPerDay: 100 } },
});

Zen.Cloud.job("tidyUp", (request) => {
  request.message("Nothing to tidy up");
});
