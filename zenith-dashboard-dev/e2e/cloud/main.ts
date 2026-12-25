/** The Cloud Code of the Zenith the tests talk to. */
import { Zen } from "../../../zenith-backend/src/mod.ts";

Zen.Apps.define({ id: "store", functions: "store_", plans: { team: { requestsPerDay: 1000 }, solo: { requestsPerDay: 100 } } });
Zen.Cloud.define("greet", (req) => {
  console.log(`greeting ${req.params.name}`);
  return { text: `Hello, ${req.params.name ?? "world"}` };
});
Zen.Cloud.define("restock", async (req) => {
  const { className, objectId } = req.params.object;
  const row = await Zen.DB.findOne(className, { where: { objectId } }, { useMasterKey: true });
  return { restocked: row?.name };
});
Zen.Cloud.define("productCard", (req) => ({
  panel: {
    segments: [{
      title: "Stock",
      items: [
        { type: "keyValue", key: "Product", value: req.params.object.objectId },
        { type: "keyValue", key: "Unsafe", value: "no link", url: "javascript:alert(1)" },
      ],
    }],
  },
}));
Zen.Cloud.job("cleanup", (req) => {
  req.message("Nothing to clean");
});
Zen.Cloud.afterSave("Supplier", () => {});
