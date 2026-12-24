/**
 * Opens syncbin feature libraries and keeps them mapped until the process ends.
 *
 * The libraries leave per-thread state behind (Rust thread locals). Deno unloads a library when it is closed, or
 * when the runtime ends, while the threads that called it are still finishing: their cleanup then runs code that is
 * no longer mapped, and the process dies with SIGSEGV after its work is done. A pinned library is never unmapped.
 */
import {
  type Feature,
  libraryFileName,
  openFeature,
  type OpenOptions,
} from "@zuccadev-labs/syncbin-ffi";

const RTLD_NOW = 0x2;
/** The C library that has `dlopen`, and its `RTLD_NODELETE`. Windows is left as it is. */
const PIN: Partial<Record<typeof Deno.build.os, { libc: string; noDelete: number }>> = {
  linux: { libc: "libc.so.6", noDelete: 0x1000 },
  darwin: { libc: "/usr/lib/libSystem.B.dylib", noDelete: 0x80 },
};

const pinned = new Set<string>();

/** Keeps the library at `path` mapped for the life of the process. False when this system cannot. */
export function pinLibrary(path: string): boolean {
  if (pinned.has(path)) return true;
  const os = PIN[Deno.build.os];
  if (!os) return false;
  try {
    const libc = Deno.dlopen(
      os.libc,
      { dlopen: { parameters: ["buffer", "i32"], result: "pointer" } } as const,
    );
    try {
      const name = new TextEncoder().encode(`${path}\0`);
      if (libc.symbols.dlopen(name, RTLD_NOW | os.noDelete) === null) return false;
    } finally {
      libc.close();
    }
  } catch {
    return false; // no glibc, or no permission for it: the library still works, only unpinned
  }
  pinned.add(path);
  return true;
}

/** `openFeature` of syncbin-ffi, with the library pinned (see {@link pinLibrary}). */
export function openPinnedFeature(id: string, options: OpenOptions = {}): Feature {
  const feature = openFeature(id, options);
  const dir = options.dir || Deno.env.get("SYNCBIN_LIB_DIR") || Deno.env.get("ZUTOOL_LIB_DIR");
  const path = options.path
    ? (options.path instanceof URL ? decodeURIComponent(options.path.pathname) : options.path)
    : `${dir?.replace(/[\\/]+$/, "")}/${libraryFileName(id)}`;
  pinLibrary(path);
  return feature;
}
