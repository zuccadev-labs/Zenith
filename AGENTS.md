# Zenith para agentes

Backend como servicio para Deno, compatible con los SDK de Parse Server y compuesto con traits de barrits. La guía
completa, con reglas, patrones y verificación, está en `docs/agents/README.md`.

- Monorepo: `zenith-backend/` (el motor, `@zuccadev-labs/zenith` en JSR), `zenith-cli/` (`zen`,
  `@zuccadev-labs/zenith-cli` en JSR), `sdk/Typescript/` (`@zuccadev-labs/zenith-client` en npm) y
  `create-zenith/` (npm). `sdk/arduino/` tiene una librería MQTT (`ZenithIoT.h`, `ZenithIoT.cpp`) y un ejemplo
  para ESP32; las demás carpetas de `sdk/` están vacías.
- Una pieza del motor es un trait con una entrada en `zenith-backend/src/traits/catalog.ts`. Un comando de `zen`
  es un trait en `zenith-cli/commands/registry.ts`.
- Cada ruta declara `access` (`public`, `user` o `master`); sin declarar es `master`. La master key solo vale desde
  localhost. `Zen-Internal-Token` (JWT RS256, vida de 5 min como máximo) es el acceso master por red; en
  producción sin Vault está apagado salvo `ZENITH_INTERNAL_TOKEN_KEYSTORE=mongo` (`docs/users/05-seguridad.md`).
- Verificación: la tabla de `docs/agents/README.md`. Un cambio que toca rutas, comandos, piezas o errores pasa
  también `tools/docs-coverage.ts`.
- Documentación en `docs/`, en español, por áreas (`users`, `agents`, `development`, `investigations`, `package`),
  con el estándar de zuix (su `docs/agents/03-documentacion.md`; `docs/agents/README.md`, regla 8). El sitio se
  compila con zudocs (`site/zudocs.config.json`), del repositorio público [zuix](https://github.com/zuccadev-labs/zuix)
  en el commit que fija `.github/workflows/pages.yml`, y se publica en https://zuccadev-labs.github.io/Zenith/.
- No se editan a mano: `docs/referencia/` y `site/static/reference/` (salen de `zen generate docs`; el comando está en
  `docs/development/03-openapi.md`).
- Un agente no publica ni crea etiquetas de publicación.
- Nada de rutas absolutas, credenciales ni datos privados en lo versionado.
