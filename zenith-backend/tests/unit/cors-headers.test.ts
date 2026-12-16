/**
 * CORS: one list of allowed request headers (each Zen-* name and its Parse spelling) and the response headers a
 * browser on another origin may read.
 */
import { assert, assertEquals } from "@std/assert";
import {
  CORS_ALLOW_HEADERS,
  CORS_EXPOSE_HEADERS,
  getCORSHeaders,
} from "../../src/core/pipeline.ts";

const list = (s: string) => s.split(",").map((h) => h.trim().toLowerCase());

Deno.test("cors: every Parse header has its own Zen-* name in the allowed list", () => {
  const allowed = list(CORS_ALLOW_HEADERS);
  const pairs: Record<string, string> = {
    "x-parse-application-id": "zen-application-id",
    "x-parse-master-key": "zen-master-key",
    "x-parse-session-token": "zen-session-token",
    "x-parse-rest-api-key": "zen-api-key",
    "x-parse-javascript-key": "zen-javascript-key",
    "x-parse-client-key": "zen-client-key",
    "x-parse-installation-id": "zen-installation-id",
    "x-parse-client-version": "zen-client-version",
  };
  for (const [parse, zen] of Object.entries(pairs)) {
    assert(allowed.includes(parse), parse);
    assert(allowed.includes(zen), zen);
  }
});

Deno.test("cors: the job id and the export limit are readable, in Zen-* and Parse spellings", () => {
  const exposed = list(CORS_EXPOSE_HEADERS);
  for (
    const h of ["zen-job-status-id", "x-parse-job-status-id", "zen-max-records", "retry-after"]
  ) {
    assert(exposed.includes(h), h);
  }
  const headers = getCORSHeaders();
  assertEquals(headers["Access-Control-Allow-Origin"], "*");
  assertEquals(headers["Access-Control-Expose-Headers"], CORS_EXPOSE_HEADERS);
});
