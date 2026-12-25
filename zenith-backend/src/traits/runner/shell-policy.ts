/**
 * @module @zenith/traits/runner/shell-policy
 *
 * What POST /shell/exec may run. A name on a list is not enough: several read-only tools can start other programs,
 * write files, run forever or read a list of paths from a file, depending on their options. So each command names the
 * options it takes, and everything else is refused.
 */
import { isAbsolute, resolve } from "@std/path";

interface CommandRule {
  /** Letters that may follow a dash, alone or together (`-la`). */
  readonly flags?: string;
  /** Letters that take a whole number (`-n 20`, `-n20`). */
  readonly numeric?: string;
  /** Tokens accepted as they are. */
  readonly literal?: RegExp;
  /** What the other arguments are. Without it, none is accepted. */
  readonly operands?: "paths" | "pattern-and-paths" | "text" | "names";
  /** `-20`, as head and tail take it. */
  readonly bareCount?: boolean;
}

const RULES: Readonly<Record<string, CommandRule>> = {
  ls: { flags: "aAlhrtS1dFR", operands: "paths" },
  pwd: {},
  echo: { operands: "text" },
  cat: { flags: "nbs", operands: "paths" },
  head: { flags: "qv", numeric: "nc", bareCount: true, operands: "paths" },
  tail: { flags: "qv", numeric: "nc", bareCount: true, operands: "paths" },
  grep: { flags: "inrvclwxEFHhoqs", numeric: "ABCm", operands: "pattern-and-paths" },
  wc: { flags: "lwcm", operands: "paths" },
  ps: { flags: "eAfF", numeric: "p", literal: /^(aux|ax)$/ },
  df: { flags: "hkTi" },
  du: { flags: "shkac", numeric: "d", operands: "paths" },
  free: { flags: "bkmgh" },
  uptime: { flags: "ps" },
  date: { flags: "uIR", literal: /^\+[\w%:.,/-]+$/ },
  whoami: {},
  id: { flags: "ugnG" },
  uname: { flags: "asnrvmpio" },
  hostname: { flags: "sfdiI" },
  which: { flags: "a", operands: "names" },
  whereis: { flags: "bms", operands: "names" },
  stat: { flags: "ft", operands: "paths" },
  file: { flags: "bi", operands: "paths" },
};

/** Trees that expose the memory, environment or devices of the server instead of files. */
const NEVER = ["/proc", "/sys", "/dev"];
const inside = (path: string, root: string) => path === root || path.startsWith(`${root}/`);

export class ShellRefusal extends Error {}

/** Checks `shell.roots` at boot: existing absolute directories, never the whole disk. Returns their real paths. */
export async function shellRoots(roots: readonly unknown[]): Promise<string[]> {
  const out: string[] = [];
  for (const root of roots) {
    if (typeof root !== "string" || !isAbsolute(root)) {
      throw new Error("shell.roots must be a list of absolute directories.");
    }
    const real = await Deno.realPath(root).catch(() => null);
    if (!real || !(await Deno.stat(real)).isDirectory) {
      throw new Error(`shell.roots: ${root} is not a directory.`);
    }
    if (real === "/" || NEVER.some((n) => inside(real, n))) {
      throw new Error(`shell.roots: ${root} is not allowed.`);
    }
    out.push(real);
  }
  return out;
}

async function pathInside(path: string, roots: readonly string[]): Promise<string> {
  if (!roots.length) {
    throw new ShellRefusal("commands that read files need shell.roots in the configuration");
  }
  // The command gets the real path, so a link cannot lead out of the roots.
  const real = await Deno.realPath(resolve(path)).catch(() => null);
  if (!real || !roots.some((r) => inside(real, r))) {
    throw new ShellRefusal(`${path}: not found under shell.roots`);
  }
  return real;
}

/** The program and arguments to run for `line`, or a ShellRefusal. */
export async function parseShellCommand(
  line: string,
  roots: readonly string[],
): Promise<{ program: string; args: string[] }> {
  const [program, ...tokens] = line.trim().split(/\s+/);
  const rule = Object.hasOwn(RULES, program) ? RULES[program] : undefined;
  if (!rule) throw new ShellRefusal("command not in the allowed list");
  if (rule.operands === "text") return { program, args: tokens };

  const args: string[] = [];
  const operands: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (rule.literal?.test(token)) args.push(token);
    else if (!token.startsWith("-") || token === "-") operands.push(token);
    else if (rule.bareCount && /^-\d+$/.test(token)) args.push("-n", token.slice(1));
    else if (rule.flags && [...token.slice(1)].every((c) => rule.flags!.includes(c))) {
      args.push(token);
    } else if (rule.numeric?.includes(token[1])) {
      const value = token.slice(2) || tokens[++i];
      if (!/^\d+$/.test(value ?? "")) {
        throw new ShellRefusal(`${program} ${token.slice(0, 2)} needs a whole number`);
      }
      args.push(token.slice(0, 2), value);
    } else throw new ShellRefusal(`option not allowed for ${program}: ${token}`);
  }

  switch (rule.operands) {
    case "names":
      for (const name of operands) {
        if (!/^\w[\w.+-]*$/.test(name)) throw new ShellRefusal(`not a program name: ${name}`);
      }
      return { program, args: [...args, ...operands] };
    case "pattern-and-paths": {
      const [pattern, ...paths] = operands;
      if (pattern === undefined) throw new ShellRefusal(`${program} needs a pattern`);
      // Without a path, grep reads its input, which is empty here.
      if (!paths.length) throw new ShellRefusal(`${program} needs a path`);
      const real = await Promise.all(paths.map((p) => pathInside(p, roots)));
      return { program, args: [...args, "--", pattern, ...real] };
    }
    case "paths": {
      const paths = operands.length ? operands : ["."];
      const real = await Promise.all(paths.map((p) => pathInside(p, roots)));
      return { program, args: [...args, "--", ...real] };
    }
    default:
      if (operands.length) {
        throw new ShellRefusal(`argument not allowed for ${program}: ${operands[0]}`);
      }
      return { program, args };
  }
}
