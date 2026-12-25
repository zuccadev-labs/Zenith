/** The Cloud Code of the Zenith the tests talk to. */
import { Zen } from "../../../zenith-backend/src/mod.ts";

Zen.Cloud.define("greet", (req) => {
  console.log(`greeting ${req.params.name}`);
  return { text: `Hello, ${req.params.name ?? "world"}` };
});
Zen.Cloud.job("cleanup", (req) => {
  req.message("Nothing to clean");
});
Zen.Cloud.afterSave("Supplier", () => {});
