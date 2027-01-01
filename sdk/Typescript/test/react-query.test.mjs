// useZenithQuery with live: every event of LiveQuery changes the list. React runs without a renderer: the hooks the
// component uses come from a dispatcher of this file, as a renderer installs its own.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as React from "react";
import { LiveQueryClient, Zenith, ZenithLiveQuerySubscription } from "../dist/index.js";
import { useZenithQuery } from "../dist/react/useZenithQuery.js";

Zenith.initialize({ appId: "react-app", serverURL: "http://zenith.invalid" });

/** Calls the hook once, runs its effects and gives its state as it is now. */
function mount(hook) {
  const states = [];
  const effects = [];
  const internals = React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const before = internals.H;
  internals.H = {
    useState: (initial) => {
      const at = states.push(initial) - 1;
      return [initial, (next) => states[at] = typeof next === "function" ? next(states[at]) : next];
    },
    useRef: (current) => ({ current }),
    useMemo: (make) => make(),
    useEffect: (effect) => void effects.push(effect),
  };
  try {
    hook();
  } finally {
    internals.H = before;
  }
  effects.forEach((effect) => effect());
  return states;
}

test("live: what enters the query is added and what leaves it is taken out", async () => {
  const urls = [];
  globalThis.fetch = async (url) => {
    urls.push(new URL(String(url)));
    return new Response(JSON.stringify({ results: [{ objectId: "a", n: 1 }] }), { headers: { "content-type": "application/json" } });
  };
  const sub = new ZenithLiveQuerySubscription("Task", {}, 1);
  const subscribed = new Promise((resolve) => {
    LiveQueryClient.subscribe = () => {
      setTimeout(resolve);
      return sub;
    };
  });
  const data = mount(() => useZenithQuery("Task", { live: true, include: ["author", "project"] }));
  await subscribed;
  const list = () => data[0].map((o) => [o.id, o.get("n")]);
  sub._emit("enter", { objectId: "b", n: 2 });
  assert.deepEqual(list(), [["a", 1], ["b", 2]]);
  sub._emit("create", { objectId: "c", n: 3 });
  sub._emit("update", { objectId: "a", n: 4 });
  sub._emit("leave", { objectId: "b", n: 9 });
  assert.deepEqual(list(), [["a", 4], ["c", 3]]);
  sub._emit("delete", { objectId: "c" });
  assert.deepEqual(list(), [["a", 4]]);
  assert.equal(urls[0].searchParams.get("include"), "author,project");
});
