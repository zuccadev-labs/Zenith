/**
 * A free port of 127.0.0.1 for a server that starts later. Below 32768: from there on Linux gives them to outgoing
 * connections, and one could take it before the server does. Never the same one twice in a process.
 */
const given = new Set<number>();
export function freePort(): number {
  while (true) {
    const port = 10_000 + Math.floor(Math.random() * 22_000);
    if (given.has(port)) continue;
    try {
      Deno.listen({ hostname: "127.0.0.1", port }).close();
    } catch (e) {
      if (e instanceof Deno.errors.AddrInUse) continue;
      throw e;
    }
    given.add(port);
    return port;
  }
}
