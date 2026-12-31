# Contributing to Zenith

Thank you for helping. Questions and bugs go in an issue; security problems go through the private channel in
[SECURITY.md](SECURITY.md), never in an issue.

## Before you write code

- For anything larger than a fix, open an issue first so we agree on the approach.
- Read the [development guide](docs/development/README.md). AI agents start with [AGENTS.md](AGENTS.md).
- The documentation is in Spanish; code, comments, commits and `CHANGELOG.md` are in English.

## Set up

You need Deno, Node.js and Docker (for MongoDB). `.github/workflows/ci.yml` has the versions CI uses.

```sh
git clone https://github.com/zuccadev-labs/Zenith && cd Zenith
git config core.hooksPath .githooks     # the quick checks of CI, before each push
docker run -d -p 127.0.0.1:27017:27017 mongo:8
cd zenith-backend
deno test -A --no-check --unstable-kv --frozen tests/unit/
ZENITH_TEST_MONGO=mongodb://127.0.0.1:27017 deno test -A --no-check --unstable-kv --frozen tests/integration/
```

Tests that need a service you do not have are skipped. [Pruebas](docs/development/02-pruebas.md) explains the rest.

## Your pull request

1. One subject per pull request, from a branch of your own.
2. A test that fails without your change.
3. The guide in `docs/` and the `Unreleased` section of `CHANGELOG.md`, when users can see the change.
4. If you touched routes, access or pieces, regenerate the reference:
   `deno run -A --unstable-kv --frozen --config zenith-backend/deno.json tools/docs-coverage.ts --write`.
5. The Parse wire format does not change: `objectId`, ISO dates, `{"__type": …}`, `{code, error}` and `X-Parse-*`.

CI has to pass before it is merged. By contributing you agree that your work is published under the
[license](LICENSE) of the repository.
