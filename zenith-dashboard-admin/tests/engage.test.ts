import { describe, expect, it } from "vitest";
import { ABOUTS, fieldsOf, opsOf } from "../src/engage/data";
import { engageTexts, wordOf } from "../src/engage/texts";

describe("the conditions of an automation", () => {
  it("a changed opportunity is not asked for what it is not: any other change would meet it", () => {
    expect(opsOf("choice", "deal", "updated")).toEqual(["eq"]);
    expect(opsOf("choice", "deal", "created")).toContain("neq");
    expect(opsOf("choice", "lead", "updated")).toContain("neq");
    expect(opsOf("number", "deal", "updated")).toEqual(["gt", "lt", "eq"]);
  });

  it("only looks at texts, figures and choices, each with its values", () => {
    for (const about of ABOUTS) {
      const fields = fieldsOf(about);
      expect(fields.length).toBeGreaterThan(2);
      expect(fields.map((f) => f.name)).not.toContain("owner");
      for (const f of fields.filter((x) => x.kind === "choice")) expect(f.choices?.length).toBeGreaterThan(1);
    }
  });
});

it("a step the app made up keeps its name", () => {
  const t = engageTexts.translate("es");
  expect(wordOf(t, "s", "send_webhook")).toBe("Avisar a otro sistema");
  expect(wordOf(t, "s", "print_label")).toBe("print_label");
});
