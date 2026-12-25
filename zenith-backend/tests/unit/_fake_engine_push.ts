/** An engine-push in memory on a temporary Unix socket, for the push tests. */
type Sub = {
  subscriptionId: string;
  owner: string;
  provider: string;
  target: string;
  name: string;
};

/** An engine-push that answers `push/*` from memory on a temporary Unix socket. */
export async function fakeEnginePush(opts: { failProvider?: string } = {}) {
  const dir = await Deno.makeTempDir({ prefix: "zenith-push-" });
  const path = `${dir}/engine-push.sock`;
  const listener = Deno.listen({ transport: "unix", path });
  const calls: Array<{ method: string; params: Record<string, any> }> = [];
  const subs: Sub[] = [];
  let n = 0;
  const answer = (method: string, p: Record<string, any>): unknown => {
    switch (method) {
      case "engine/status":
        return { engine: "engine-push" };
      case "push/list":
        return subs.filter((s) => s.owner === p.owner).map((s) => ({
          subscriptionId: s.subscriptionId,
          provider: s.provider,
          name: s.name,
          target: "…",
        }));
      case "push/subscribe": {
        if (p.provider === "nope") {
          throw { code: -32000, message: "x", data: { code: "bad_provider" } };
        }
        const s = {
          subscriptionId: `s${++n}`,
          owner: p.owner,
          provider: p.provider,
          target: p.target,
          name: p.name ?? "",
        };
        subs.push(s);
        return { subscriptionId: s.subscriptionId, existing: false };
      }
      case "push/unsubscribe": {
        const i = subs.findIndex((s) => s.owner === p.owner && s.subscriptionId === p.id);
        if (i < 0) throw { code: -32004, message: "no", data: { code: "not_found" } };
        subs.splice(i, 1);
        return { ok: true };
      }
      case "push/send": {
        const mine = subs.filter((s) =>
          s.owner === p.owner && (!p.providers || p.providers.includes(s.provider))
        );
        const results = mine.map((s) =>
          s.provider === opts.failProvider
            ? {
              subscriptionId: s.subscriptionId,
              provider: s.provider,
              ok: false,
              error: "fcm HTTP 404",
            }
            : { subscriptionId: s.subscriptionId, provider: s.provider, ok: true }
        );
        return {
          delivered: results.filter((r) => r.ok).length,
          failed: results.filter((r) => !r.ok).length,
          results,
        };
      }
      case "push/purge-owner": {
        const before = subs.length;
        for (let i = subs.length - 1; i >= 0; i--) if (subs[i].owner === p.owner) subs.splice(i, 1);
        return { deleted: before - subs.length };
      }
    }
    throw { code: -32601, message: "unknown", data: { code: "unknown_operation" } };
  };
  const serve = (async () => {
    for await (const conn of listener) {
      (async () => {
        const buf = new Uint8Array(65536);
        let pending = "";
        while (true) {
          const r = await conn.read(buf).catch(() => null);
          if (r === null) break;
          pending += new TextDecoder().decode(buf.subarray(0, r));
          const nl = pending.indexOf("\n");
          if (nl < 0) continue;
          const req = JSON.parse(pending.slice(0, nl));
          pending = pending.slice(nl + 1);
          calls.push({ method: req.method, params: req.params });
          let out: unknown;
          try {
            out = { jsonrpc: "2.0", id: req.id, result: answer(req.method, req.params ?? {}) };
          } catch (e) {
            out = { jsonrpc: "2.0", id: req.id, error: e };
          }
          await conn.write(new TextEncoder().encode(JSON.stringify(out) + "\n")).catch(() => {});
        }
        try {
          conn.close();
        } catch { /* closed */ }
      })();
    }
  })();
  return {
    path,
    calls,
    subs,
    async close() {
      listener.close();
      await serve.catch(() => {});
      await Deno.remove(dir, { recursive: true });
    },
  };
}
