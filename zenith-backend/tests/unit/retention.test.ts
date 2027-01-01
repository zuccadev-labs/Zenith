import { assertEquals } from "@std/assert";
import {
  DEFAULT_FINISHED_RETENTION_DAYS,
  finishedRetentionDays,
} from "../../src/core/retention.ts";

Deno.test("retention: whole days, 0 for ever, and anything else warns and keeps the default", () => {
  const warnings: string[] = [];
  const of = (raw: string | undefined) => finishedRetentionDays(raw, (m) => warnings.push(m));
  assertEquals([of(undefined), of(""), of("7"), of("0")], [90, 90, 7, null]);
  assertEquals(warnings.length, 0);
  for (const bad of ["-1", "1.5", "siempre", "99999"]) {
    assertEquals(of(bad), DEFAULT_FINISHED_RETENTION_DAYS);
  }
  assertEquals(warnings.length, 4);
});
