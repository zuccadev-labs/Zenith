/**
 * @module @zenith/traits/runner/sandbox
 *
 * Runs one script in a Deno process of its own, with no permissions, an empty environment, a memory limit and a
 * deadline.
 *
 * A process and not a worker: `terminate()` leaves a worker that is busy in a loop running, the error of a worker can
 * end the server, and a worker's typed arrays do not count against any limit.
 */

export interface SandboxLimits {
  readonly timeoutMs: number;
  readonly memoryMb: number;
}

export type SandboxResult = { output: string; error?: string };

export interface SandboxRun {
  readonly result: Promise<SandboxResult>;
  cancel(reason?: string): void;
}

/** What an idle Deno process takes, on top of the script's budget. */
const PROCESS_MB = 128;
const MEMORY_POLL_MS = 50;
const MAX_OUTPUT_CHARS = 1024 * 1024;

const moduleUrl = (code: string) => `data:application/typescript,${encodeURIComponent(code)}`;

/** The first `postMessage` of the script is its output; ending without one is an empty output. */
const wrapper = (script: string, mark: string) =>
  `const say = (m) => {
  const bytes = new TextEncoder().encode("\\n${mark}" + JSON.stringify(m) + "\\n");
  for (let at = 0; at < bytes.length;) at += Deno.stdout.writeSync(bytes.subarray(at));
  Deno.exit(0);
};
globalThis.postMessage = (m) => say({ output: String(m) });
try {
  await import(${JSON.stringify(moduleUrl(script))});
} catch (e) {
  say({ output: "", error: e?.message ?? String(e) });
}`;

/** Resident memory of `pid` in MB; `null` where the system has no /proc. */
async function residentMb(pid: number): Promise<number | null> {
  try {
    const status = await Deno.readTextFile(`/proc/${pid}/status`);
    const kb = status.match(/^VmRSS:\s+(\d+) kB$/m)?.[1];
    return kb ? Number(kb) / 1024 : null;
  } catch {
    return null;
  }
}

/**
 * Starts `script` with the Deno at `deno`.
 *
 * @throws {Deno.errors.NotCapable} Without permission to run it.
 * @throws {Deno.errors.NotFound} When there is no such program.
 */
export function runSandboxed(deno: string, script: string, limits: SandboxLimits): SandboxRun {
  const mark = crypto.randomUUID();
  const child = new Deno.Command(deno, {
    args: [
      "run",
      "--quiet",
      "--no-prompt",
      "--no-config",
      "--no-lock",
      "--no-remote",
      "--no-npm",
      `--v8-flags=--max-old-space-size=${limits.memoryMb}`,
      "-",
    ],
    clearEnv: true,
    env: { NO_COLOR: "1", DENO_NO_UPDATE_CHECK: "1" },
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const { promise, resolve } = Promise.withResolvers<SandboxResult>();
  const memoryError = `memory limit exceeded (${limits.memoryMb} MB)`;
  const fail = (error: string) => resolve({ output: "", error });

  const deadline = setTimeout(() => fail("timeout"), limits.timeoutMs);
  const watchdog = setInterval(async () => {
    const used = await residentMb(child.pid);
    if (used !== null && used > limits.memoryMb + PROCESS_MB) fail(memoryError);
  }, MEMORY_POLL_MS);

  // The script's own console output is read, so it never blocks, and only its end is kept.
  let stderr = "", outOfHeap = false;
  const errors = (async () => {
    for await (const text of child.stderr.pipeThrough(new TextDecoderStream())) {
      stderr = (stderr + text).slice(-8192);
      // Read as it arrives: V8 prints a long native trace after it.
      outOfHeap ||= /out of memory|heap limit/i.test(stderr);
    }
  })();
  const answer = (async () => {
    let line = "";
    for await (const text of child.stdout.pipeThrough(new TextDecoderStream())) {
      const parts = (line + text).split("\n");
      line = parts.pop()!;
      const found = parts.find((p) => p.startsWith(mark));
      if (found) return resolve(JSON.parse(found.slice(mark.length)));
      if (line.length > MAX_OUTPUT_CHARS) {
        if (line.startsWith(mark)) return fail("the output passed 1 MB");
        line = "";
      }
    }
  })();
  const input = (async () => {
    const writer = child.stdin.getWriter();
    await writer.write(new TextEncoder().encode(wrapper(script, mark)));
    await writer.close();
  })().catch(() => {/* it ended before reading everything */});

  const ended = Promise.all([child.status, answer, errors]).then(([status]) => {
    if (status.success) return resolve({ output: "" });
    fail(
      outOfHeap
        ? memoryError
        : stderr.match(/^error: (.*)$/m)?.[1] ?? `the script ended with code ${status.code}`,
    );
  }).catch((e) => fail((e as Error).message));

  const result = promise.then(async (r) => {
    clearTimeout(deadline);
    clearInterval(watchdog);
    try {
      child.kill("SIGKILL");
    } catch { /* it already ended */ }
    await Promise.all([ended, input]);
    return r;
  });
  return { result, cancel: (reason = "cancelled") => fail(reason) };
}
