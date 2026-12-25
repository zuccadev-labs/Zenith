import { expect, it } from "vitest";
import { registeredIconNames } from "@zuccadev-labs/zuix/zicon/core";
import "../src/icons";

const sources = import.meta.glob<string>(["../src/**/*.{ts,tsx}", "../../zenith-dashboard-core/src/**/*.tsx"], {
  eager: true,
  query: "?raw",
  import: "default",
});

it("registers every icon the screens name", () => {
  const used = new Set(
    Object.values(sources).flatMap((text) =>
      [...text.matchAll(/\b(?:icon|iconRight|name)(?:=|: )\{?((?:[^"\n]|"(?=[a-z]))*?"[a-z0-9-]+"(?: : "[a-z0-9-]+")?)/g)]
        .filter((m) => /^(icon|iconRight)/.test(m[0]) || (m[0].startsWith("name=") && m[0].includes("size")))
        .flatMap((m) => [...m[1]!.matchAll(/(?:^|\? |: )"([a-z0-9-]+)"/g)].map((x) => x[1]!))
    ),
  );
  const known = new Set(registeredIconNames());
  expect(used.size).toBeGreaterThan(10);
  expect([...used].filter((name) => !known.has(name as never))).toEqual([]);
});
