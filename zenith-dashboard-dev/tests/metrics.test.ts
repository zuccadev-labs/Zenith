import { expect, it } from "vitest";
import { between, parseMetrics, points, quantile, snapshot, total } from "../src/state/metrics";

const text = (n: number, slow: number) => `# TYPE http_requests_total counter
http_requests_total{code="200",method="GET",route="/classes/:className"} ${n}
http_requests_total{code="500",method="GET",route="/classes/:className"} ${slow}
http_request_duration_seconds_bucket{le="0.1",method="GET",route="/classes/:className"} ${n}
http_request_duration_seconds_bucket{le="1",method="GET",route="/classes/:className"} ${n + slow}
http_request_duration_seconds_bucket{le="+Inf",method="GET",route="/classes/:className"} ${n + slow}
http_request_duration_seconds_count{method="GET",route="/classes/:className"} ${n + slow}
http_request_duration_seconds_sum{method="GET",route="/classes/:className"} ${n * 0.05 + slow * 0.5}
zenith_jobs{status="failed"} 2
`;

it("reads Prometheus text, with quotes inside a label", () => {
  expect(parseMetrics('# HELP x\nx{a="1\\"2",b="c"} 3\ny 4.5\n\nbad line here')).toEqual([
    { name: "x", labels: { a: '1"2', b: "c" }, value: 3 },
    { name: "y", labels: {}, value: 4.5 },
  ]);
});

it("turns two readings into rates and response times", () => {
  const a = snapshot(parseMetrics(text(90, 10)), 0);
  const b = snapshot(parseMetrics(text(180, 20)), 5000);
  expect(a.routes.get("GET /classes/:className")).toMatchObject({ requests: 100, failed: 10 });
  expect(a.gauges.get("zenith_jobs:failed")).toBe(2);
  const [p, ...rest] = points([a, b]);
  expect(rest).toEqual([]);
  expect(p).toMatchObject({ perSecond: 20, failed: 2, p95: 550 });
  expect(p!.p50).toBeCloseTo(55.6, 1);
});

it("starts again at zero when the server restarted, and has no time without answers", () => {
  const a = total(snapshot(parseMetrics(text(90, 10)), 0).routes.values());
  const b = total(snapshot(parseMetrics(text(3, 0)), 0).routes.values());
  expect(between(a, b)).toBe(b);
  expect(quantile(0.95, between(a, a))).toBeUndefined();
});
