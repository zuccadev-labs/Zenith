/**
 * **`zen`**, the command line of [Zenith](https://jsr.io/@zuccadev-labs/zenith): creates, runs, compiles and operates
 * backends compatible with Parse Server.
 *
 * ```bash
 * deno install -g -A --unstable-kv -n zen jsr:@zuccadev-labs/zenith-cli/zen
 * zen init my_app        # the project, with a random master key in .env
 * cd my_app && zen dev   # http://localhost:1409, with hot reload (needs MongoDB on localhost:27017)
 * zen compile            # one binary, ready for production
 * zen --help             # every command
 * ```
 *
 * `zenith` and `zen` are the same CLI: one table of commands (`commands/registry.ts`, barrits traits) behind both
 * names. The guide of every command: https://zuccadev-labs.github.io/Zenith/docs/users/cli-zen
 *
 * @example Run the CLI from code
 * ```ts
 * import { main } from "@zuccadev-labs/zenith-cli";
 *
 * const code = await main(["--help"], "zenith");
 * Deno.exit(code);
 * ```
 *
 * @example List the commands
 * ```ts
 * import { commandTable } from "@zuccadev-labs/zenith-cli";
 *
 * for (const [name, cmd] of commandTable()) console.log(name, cmd.summary);
 * ```
 *
 * @module
 */
import { main } from "./zen.ts";

export { main, VERSION } from "./zen.ts";
export { COMMANDS, commandTable, helpText } from "./commands/registry.ts";
export type { ZenCommand } from "./commands/registry.ts";

if (import.meta.main) Deno.exit(await main(Deno.args, "zenith"));
