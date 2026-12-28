/** A process with the local cells that a test kills: it starts a workflow and stays in its second step. */
import { LocalCellsProvider } from "../../../src/traits/cells/local.ts";
import { workflowClass } from "../../../src/traits/cells/workflow.ts";

const [dir, log] = Deno.args;

/** Writes what runs in a file, which both processes see. */
export class Slow {
  async run(_event: unknown, step: any) {
    const write = (text: string) =>
      Deno.writeTextFile(log ?? Slow.log, `${text}\n`, { append: true });
    await step.do("first", () => write("first"));
    await step.do("second", { retries: { limit: 1, delay: 0 } }, async ({ attempt }: any) => {
      await write(`second ${attempt}`);
      if (attempt === 1) await new Promise((r) => setTimeout(r, 60_000));
    });
    await step.do("third", () => write("third"));
    return "done";
  }
  static log = "";
}

if (import.meta.main) {
  const p = new LocalCellsProvider({ dir });
  const cells = p.define("Slow", workflowClass(Slow, "SLOW"), { binding: "SLOW" }) as any;
  await cells.getByName("wf:x").create(null, { id: "x" });
}
