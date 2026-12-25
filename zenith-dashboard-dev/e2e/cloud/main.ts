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
Zen.Cloud.define("whichField", (req) => `asked on ${req.params.selectedField}`);
Zen.Cloud.define("priceForm", (req) => ({
  __type: "ScriptResponse",
  payload: { from: req.params.object.objectId },
  form: {
    title: "New price",
    cloudCodeFunction: "priceSave",
    elements: [
      { element: "dropDown", name: "reason", label: "Reason", items: [{ title: "Sale", value: "sale" }, { title: "Mistake", value: "mistake" }] },
      { element: "textInput", name: "price", label: "Price", placeholder: "9.95" },
      { element: "checkbox", name: "available", label: "Available", default: true },
      { element: "toggle", name: "round", label: "Rounded", labelTrue: "Up", labelFalse: "Down" },
    ],
  },
}));
Zen.Cloud.define("priceSave", async (req) => {
  const { object, payload, formData } = req.params;
  await Zen.DB.update(object.className, object.objectId, { price: Number(formData.price) }, { useMasterKey: true });
  return { payload, formData };
});
Zen.Cloud.define("stockReport", (req) => [
  {
    asked: req.params.text,
    file: req.params.fileData && `${req.params.fileData.name}: ${atob(req.params.fileData.data)}`,
    page: { __type: "Link", url: "browser/Supplier", isRelativeUrl: true, text: "Suppliers", urlQuery: "size=50" },
    unsafe: { __type: "Link", url: "javascript:alert(1)", text: "No link" },
    photo: { __type: "Image", url: req.params.text, width: "40", height: "40", alt: "A photo" },
    other: { __type: "Image", url: "https://not-allowed.example/a.png", alt: "Elsewhere" },
  },
]);
Zen.Cloud.job("cleanup", (req) => {
  req.message("Nothing to clean");
});
Zen.Cloud.afterSave("Supplier", () => {});
