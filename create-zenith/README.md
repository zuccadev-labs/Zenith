# @zuccadev-labs/create-zenith

**English** | [Español](https://github.com/zuccadev-labs/Zenith/blob/main/create-zenith/README.es.md)

```bash
npm create @zuccadev-labs/zenith myapp
```

Creates a Zenith **server** project (the `zen init` structure: `zen.config.ts`, `cloud/main.ts`,
`plugins/`, `.env`, `deno.json`, `.gitignore`). Zenith's server runs on Deno, so this package only checks
that Deno 2.4+ is installed and runs `zen init` from JSR (`jsr:@zuccadev-labs/zenith-cli/zen`). If Deno is
missing it explains how to install it; it never runs an installer by itself. It needs Node 20 or later.

The project is already created when it finishes: do not run `zen init` again in it (it refuses to overwrite).
For the other commands, install `zen` once:
`deno install -g -A --unstable-kv -n zen jsr:@zuccadev-labs/zenith-cli/zen`.

For an app that talks to a Zenith server, install the client SDK instead:
`npm install @zuccadev-labs/zenith-client`.

## License

MIT
