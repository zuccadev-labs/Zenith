/**
 * How many requests a second one Zenith process serves, and how fast. Each step sends a fixed number of requests a
 * second, whatever the server takes to answer (k6's arrival rate), so a slow server cannot hide by being asked less.
 *
 *   k6 run -e URL=http://127.0.0.1:14090 -e RATES=100,200,400 -e SECONDS=12 tests/load/api.js
 *
 * The mix is that of an app that reads more than it writes: 40 % read one object, 30 % query, 20 % create, 10 % update.
 */
import http from "k6/http";
import exec from "k6/execution";
import { check } from "k6";

const URL = __ENV.URL || "http://127.0.0.1:14090";
const RATES = (__ENV.RATES || "100,200,400").split(",").map(Number);
const SECONDS = Number(__ENV.SECONDS || 12);
const headers = {
  "X-Parse-Application-Id": __ENV.APP_ID || "load",
  "Content-Type": "application/json",
};

const scenarios = {};
const thresholds = {};
RATES.forEach((rate, i) => {
  const name = `rps_${rate}`;
  scenarios[name] = {
    executor: "constant-arrival-rate",
    rate,
    timeUnit: "1s",
    duration: `${SECONDS}s`,
    startTime: `${i * (SECONDS + 1)}s`,
    preAllocatedVUs: Math.min(rate, 300),
    maxVUs: 600,
    gracefulStop: "1s",
  };
  // Reported per step; only the first one, which any machine must hold, fails the run.
  thresholds[`http_req_duration{scenario:${name}}`] = [i === 0 ? "p(95)<300" : "p(95)>=0"];
  thresholds[`http_req_failed{scenario:${name}}`] = [i === 0 ? "rate<0.001" : "rate>=0"];
  thresholds[`http_reqs{scenario:${name}}`] = ["count>=0"];
  thresholds[`dropped_iterations{scenario:${name}}`] = ["count>=0"];
});
export const options = {
  scenarios,
  thresholds,
  summaryTrendStats: ["med", "p(95)", "p(99)", "max"],
};

const create = (n) =>
  http.post(
    `${URL}/classes/LoadItem`,
    JSON.stringify({
      name: `item ${n}`,
      value: n,
      group: `g${n % 20}`,
      // Without a session an object must say who may use it.
      ACL: { "*": { read: true, write: true } },
    }),
    { headers, tags: { op: "create" } },
  );

export function setup() {
  const ids = [];
  for (let i = 0; i < 200; i++) {
    const res = create(i);
    if (res.status !== 201) throw new Error(`create: ${res.status} ${res.body}`);
    ids.push(res.json("objectId"));
  }
  return { ids };
}

export default function ({ ids }) {
  const n = exec.scenario.iterationInTest;
  const id = ids[n % ids.length];
  const turn = n % 10;
  let res;
  if (turn < 4) res = http.get(`${URL}/classes/LoadItem/${id}`, { headers, tags: { op: "get" } });
  else if (turn < 7) {
    const where = encodeURIComponent(JSON.stringify({ group: `g${n % 20}` }));
    res = http.get(`${URL}/classes/LoadItem?where=${where}&limit=20&order=-createdAt`, {
      headers,
      tags: { op: "query" },
    });
  } else if (turn < 9) res = create(n);
  else {
    res = http.put(`${URL}/classes/LoadItem/${id}`, JSON.stringify({ value: n }), {
      headers,
      tags: { op: "update" },
    });
  }
  check(res, { "2xx": (r) => r.status >= 200 && r.status < 300 });
}
