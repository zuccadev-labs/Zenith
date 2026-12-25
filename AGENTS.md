# Zenith para agentes

Backend como servicio para Deno, compatible con los SDK de Parse Server y compuesto con traits de barrits. Antes del
primer cambio lee la [guía de agentes](docs/agents/README.md) (mapa, reglas, verificación, cómo informar) y la receta
de tu caso en [Recetas](docs/agents/01-recetas.md).

- **Monorepo:** `zenith-backend/` (el motor, `@zuccadev-labs/zenith` en JSR), `zenith-cli/` (`zen`,
  `@zuccadev-labs/zenith-cli` en JSR), `sdk/Typescript/` (`@zuccadev-labs/zenith-client` en npm) y `create-zenith/`
  (npm). `zenith-dashboard-dev/` y `zenith-dashboard-admin/` (los paneles de quien desarrolla y de quien lleva el
  negocio: Vite, React y zuix) y
  `zenith-dashboard-core/` (su servidor en Deno y lo que comparten los paneles). `sdk/arduino/` tiene una librería MQTT y un ejemplo para ESP32; las demás carpetas de `sdk/` solo tienen
  `.gitkeep`.
- **Piezas y comandos:** una pieza del motor es un trait con una entrada en `zenith-backend/src/traits/catalog.ts`; un
  comando de `zen`, una entrada en `zenith-cli/commands/registry.ts`.
- **Acceso:** cada ruta declara `access` (`public`, `user` o `master`); sin declarar es `master`. Una ruta `user` sin
  `scope` rechaza las API keys. Abrir una ruta exige control por objeto (dueño, CLP y ACL) en su handler. La master
  key solo vale desde loopback y sin cabeceras de proxy; `Zen-Internal-Token` (JWT RS256 con `aud` e `iss`, 5 min como
  máximo) es el único acceso master por red ([Seguridad](docs/users/05-seguridad.md)).
- **Cuerpo:** el router lee como mucho `maxBodyBytes` (1 MiB); una ruta que necesita más lo declara.
- **Parse:** no cambies el formato de cable (`objectId`, fechas ISO, `{"__type": …}`, `{code, error}` con códigos de
  Parse, cabeceras `X-Parse-*`).
- **Secretos:** nunca en un log, en el SDK ni en lo versionado; ninguno con valor por defecto en producción.
- **Verificación:** la tabla de la [guía de agentes](docs/agents/README.md#verificación). Todo cambio pasa
  `tools/docs-coverage.ts`; uno que toca rutas, acceso o piezas la regenera antes con `--write`.
- **Generado, no se edita a mano:** `docs/referencia/` y `site/static/reference/`.
- **Idiomas:** documentación en español, en `docs/` por áreas, con el estándar de
  [zuix](https://github.com/zuccadev-labs/zuix) (su `docs/agents/03-documentacion.md`); código, comentarios, commits y
  `CHANGELOG.md` en inglés. Sin trailers de coautor de IA.
- **Sitio:** zudocs (`site/zudocs.config.json`), en el commit de zuix que fija `.github/workflows/pages.yml`; se
  publica en https://zuccadev-labs.github.io/Zenith/.
- **Nunca:** publicar, crear etiquetas de publicación, fusionar pull requests, saltarse `.githooks/pre-push`, ni
  versionar rutas absolutas, credenciales o datos privados.
