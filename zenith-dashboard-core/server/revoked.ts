/** Sessions signed out before they expired. In this process, and in a file when there is one, for the next start. */
export class Revoked {
  readonly #until = new Map<string, number>();
  readonly #file?: string;
  #writing: Promise<void> = Promise.resolve();

  constructor(file?: string) {
    if (!file) return;
    this.#file = file;
    try {
      const text = Deno.readTextFileSync(file).trim();
      if (!text) console.warn(`[dashboard] ${file} is empty: it starts without signed-out sessions.`);
      const saved: unknown = JSON.parse(text || "{}");
      for (const [sid, exp] of Object.entries(saved ?? {})) if (typeof exp === "number") this.#until.set(sid, exp);
    } catch (e) {
      // Refusing to start is safer than letting closed sessions in again.
      if (!(e instanceof Deno.errors.NotFound)) {
        throw new Error(`${file} cannot be read: fix or delete it.`, { cause: e });
      }
    }
  }

  has(sid: string): boolean {
    return this.#until.has(sid);
  }

  /** `exp`, in seconds, is when the session would have ended on its own. */
  async add(sid: string, exp: number): Promise<void> {
    const now = Date.now() / 1000;
    for (const [old, until] of this.#until) if (until < now) this.#until.delete(old);
    this.#until.set(sid, exp);
    if (!this.#file) return;
    const file = this.#file;
    this.#writing = this.#writing.then(async () => {
      try {
        await Deno.writeTextFile(`${file}.new`, JSON.stringify(Object.fromEntries(this.#until)), { mode: 0o600 });
        await Deno.rename(`${file}.new`, file);
      } catch {
        console.warn(`[dashboard] ${file} cannot be written: a restart forgets who signed out.`);
      }
    });
    await this.#writing;
  }
}
