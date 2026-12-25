---
description: "Qué es Zenith, dónde está cada cosa, las reglas que cumple un agente de IA, cómo verifica cada cambio y cómo informa."
tipo: agente
---

# ¿Cómo trabaja un agente de IA en Zenith?

Lee esta guía entera antes del primer cambio. Cumple las reglas, copia el patrón de [Recetas](./01-recetas.md) y da
un cambio por terminado solo cuando pasa su verificación. La versión corta está en `AGENTS.md`, en la raíz.

## Qué es Zenith

Un backend como servicio para Deno que habla el protocolo de Parse Server: `/classes`, `/batch`, `/users`,
`/schemas`, `/functions`, `/jobs`, LiveQuery y los códigos de error de Parse, de modo que los SDK de Parse funcionan
contra él. El motor es una composición de traits de [barrits](https://jsr.io/@zuccadev-labs/barrits): cada pieza
(CRUD, archivos, CRM, colas…) es un trait con una entrada en el catálogo, y la configuración elige cuáles se
componen. La identidad (contraseñas, OAuth, MFA) vive en engine-auth, un motor externo; Zenith guarda los perfiles en
`_User` y las sesiones. MongoDB es la base principal, sin alternativa: el adaptador de ScyllaDB existe, pero el motor no arranca con él.

## Mapa del repositorio

| Ruta                                                                   | Qué hay                                                                                                                                                                                                                                        |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `zenith-backend/src/mod.ts`                                            | `createZenithApp`, el arranque multi-app y el registro de las migraciones del motor                                                                                                                                                            |
| `zenith-backend/src/core/`                                             | `router.ts` (`access`, `scope`, límite del cuerpo), `pipeline.ts` (credenciales, master key, cabeceras de seguridad), `route-collection.ts`, `body-limit.ts`, `errors.ts`, `crypto.ts`, `trait-utils.ts`, `fields.ts`, `feature-catalog.ts`    |
| `zenith-backend/src/traits/catalog.ts`                                 | El catálogo de piezas: la única lista de lo que se compone                                                                                                                                                                                     |
| `zenith-backend/src/traits/<área>/`                                    | Una pieza por carpeta. `rest/` es el CRUD de Parse (`crud.trait.ts`, `crud.guard.ts` con CLP y ACL, `record-access.ts`)                                                                                                                        |
| `zenith-backend/src/security/`                                         | `api-keys/`, `internal-token.ts`, `roles.ts` (`_Role` y `_Join`), `outbound-http.ts` (`safeFetch`, `outboundRequest`), `webhook-signature.ts`, `inbound-signature.ts`, `sanitize.ts`, `secrets/`, `plugin-signing/`                            |
| `zenith-backend/src/adapters/`                                         | Bases de datos (`database/mongo.adapter.ts`, `mongo-values.ts`, `scylla.adapter.ts`…), almacenamiento, caché, correo, push                                                                                                                     |
| `zenith-backend/src/migrations/`                                       | Las migraciones del motor (`002_parse_values_as_bson.ts`)                                                                                                                                                                                      |
| `zenith-backend/tests/unit/`, `tests/integration/`                     | Pruebas. Ayudas: `_route_harness.ts` (rutas por el router real sobre una base en memoria), `_fake_db.ts`, `integration/_engine_auth_lab.ts`                                                                                                    |
| `zenith-backend/apps.config.ts`                                        | El servidor multi-app del monorepo y de la imagen                                                                                                                                                                                              |
| `zenith-cli/zen.ts`, `zenith-cli/commands/`                            | `zen`: `init`, `dev` y `compile` en `zen.ts`; el resto en `commands/`, registrados en `registry.ts`. `_api-reference.ts` escribe la referencia (`OPTIONAL_FEATURES`)                                                                           |
| `zenith-dashboard-core/`, `zenith-dashboard-dev/`                      | Panel de desarrollo. `core/server/`: el servidor que guarda las credenciales (`access.ts`: qué puede cada quien; `proxy.ts`: qué se añade y qué se quita). `core/src/` y `dev/src/`: la interfaz (estado en `state/atoms/`, textos en `i18n/`) |
| `zenith-dashboard-admin/`                                              | Panel del negocio: cada persona entra con su cuenta, sin master key. `server/access.ts`: las rutas que deja pasar. `src/modules.ts`: qué secciones hay y qué permiso piden                                                                     |
| `sdk/Typescript/`                                                      | `@zuccadev-labs/zenith-client`: `src/` (entrada `src/index.ts`), `test/*.test.mjs`, `example/` (Vite y React)                                                                                                                                  |
| `sdk/arduino/`                                                         | Librería MQTT (`ZenithIoT.h`, `ZenithIoT.cpp`) y un ejemplo para ESP32. Las demás carpetas de `sdk/` solo tienen `.gitkeep`                                                                                                                    |
| `create-zenith/`                                                       | `npm create @zuccadev-labs/zenith`                                                                                                                                                                                                             |
| `tools/`                                                               | `docs-coverage.ts`, `ship.sh`, `supply-chain/`, `dr-drill/`                                                                                                                                                                                    |
| `docs/`                                                                | La documentación, en español, por áreas. `docs/referencia/` es generada                                                                                                                                                                        |
| `site/`                                                                | `zudocs.config.json` y `static/reference/` (generada: `openapi.json`, `zenith.postman.json`)                                                                                                                                                   |
| `k8s/helm/zenith/`, `infra/terraform/`, `lab-infra/`, `observability/` | Chart de Helm, Terraform (AWS y `modules/zenith-do` para DigitalOcean), laboratorio, alertas                                                                                                                                                   |
| `.github/workflows/`                                                   | `ci.yml`, `codeql.yml`, `pages.yml` (sitio), `release.yml` (publicación por etiqueta)                                                                                                                                                          |
| `.githooks/`                                                           | `commit-msg` (quita los trailers de coautor de IA) y `pre-push` (las comprobaciones rápidas del CI)                                                                                                                                            |
| `CHANGELOG.md`                                                         | Sección `Unreleased`: todo cambio visible, en inglés                                                                                                                                                                                           |

## Qué leer antes de tocar nada

| Tarea                                | Lee                                                                                                                                                                                                      | Contrato legible por máquina                                                  |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Cualquier cambio de código           | [Recetas](./01-recetas.md), [Pruebas](../development/02-pruebas.md)                                                                                                                                      | `.github/workflows/ci.yml`                                                    |
| Añadir o cambiar una pieza del motor | [Piezas por dentro](../development/01-piezas-por-dentro.md), [Piezas y motores](../users/10-piezas.md)                                                                                                   | `zenith-backend/src/traits/catalog.ts`                                        |
| Añadir una ruta o cambiar su acceso  | [Seguridad](../users/05-seguridad.md), [Acceso por pieza](../development/11-acceso-por-pieza.md), [Defensas del motor](../development/12-defensas-del-motor.md), [OpenAPI](../development/03-openapi.md) | `site/static/reference/openapi.json`                                          |
| Tocar el CRUD, consultas o tipos     | [Objetos](../users/02-objetos.md), [Consultas](../users/03-consultas.md), [Migrar desde Parse Server](../users/16-migrar-desde-parse-server.md)                                                          | `zenith-backend/src/traits/rest/`                                             |
| Añadir un comando de `zen`           | [El comando zen](../users/19-cli-zen.md)                                                                                                                                                                 | `zenith-cli/commands/registry.ts`                                             |
| Añadir o cambiar un código de error  | [Errores](../users/18-errores.md)                                                                                                                                                                        | `zenith-backend/src/core/errors.ts`, `sdk/Typescript/src/core/ZenithError.ts` |
| Documentar                           | El [estándar de documentación de zuix](https://github.com/zuccadev-labs/zuix/blob/main/docs/agents/03-documentacion.md)                                                                                  | `site/zudocs.config.json`                                                     |
| Publicar (no lo hace un agente)      | [Publicación](../package/README.md)                                                                                                                                                                      | `.github/workflows/release.yml`                                               |

## Reglas

1. **Deniega por defecto.** Toda ruta declara `access`; sin él es `master`. Una ruta `user` sin `scope` rechaza las
   API keys con 403; declara `scope` solo si una API key debe llegar a ella
   ([ADR-013](../investigations/adr/13-composition-and-access.md)).
2. **No abras una ruta sin control por objeto.** Una ruta `user` o `public` comprueba en su handler quién es el
   dueño o qué dicen el CLP y el ACL (`canReadRecord`), acepta solo los campos de una lista (`pickFields`, 142 para
   el resto) y responde 404 a lo ajeno. `/classes` y `/batch` son `public` porque el CRUD aplica CLP y ACL al
   anónimo; no copies eso en una ruta que no pasa por el CRUD.
3. **No toques la semántica de la master key.** Solo vale desde loopback sin cabeceras de proxy (`PROXY_HEADERS` en
   `pipeline.ts`); en producción viene apagada salvo `ZENITH_MASTER_KEY_HTTP=on` o `masterKeyOverHttp: true`. `Zen-Internal-Token` es el único acceso master por red. No
   añadas otro camino a `ctx.masterKey`, ni la pongas en el SDK, en un ejemplo de cliente o en un log.
4. **Acota el cuerpo.** El router lee como mucho `maxBodyBytes` (1 MiB por defecto) antes del handler. Una ruta que
   necesita más declara `maxBodyBytes: <bytes>`; una que lee en streaming con su propio límite, `"own"`. No quites
   el límite.
5. **No registres secretos.** Ni master key, ni tokens, ni API keys, ni contraseñas, ni cuerpos con credenciales.
   Quítalas con `security/sanitize.ts` antes de mandar datos fuera. Un error inesperado responde con un mensaje
   genérico y el detalle va al log: al cliente solo llega un `ZenithError` o un código de Parse.
6. **Ningún secreto con valor por defecto en producción.** Si falta, el arranque falla o lo avisa.
7. **Reutiliza lo que hay:** `core/crypto.ts` (aleatorios, hashes, HMAC, comparación en tiempo constante),
   `safeFetch` y `outboundRequest` de `security/outbound-http.ts` (salidas a URL de fuera),
   `security/webhook-signature.ts`, `security/inbound-signature.ts` (firmas HMAC que recibes),
   `core/trait-utils.ts` (`jsonRes`, `errRes`, `pathParams`), `core/fields.ts` y el bus de eventos.
8. **Una pieza, una entrada del catálogo.** Nada se registra fuera de `catalog.ts`. Lo opcional se declara con
   `uses:<capacidad>` en `tags`, nunca con `consumes`.
9. **Mantén la compatibilidad con Parse.** No cambies el formato de cable: `objectId`, `createdAt` y `updatedAt`
   como cadenas ISO en las respuestas, los valores `{"__type": …}` (`Pointer`, `Date`, `File`, `GeoPoint`,
   `Relation`), los errores `{code, error}` con los códigos y estados de Parse y las cabeceras `X-Parse-*`. Una
   diferencia con Parse es una decisión: va en la guía de uso con `:::note[Diferente de Parse]` y en el
   `CHANGELOG.md`.
10. **Idiomas.** Documentación en español. Código, comentarios nuevos, mensajes de commit (`fix(router): …`, estilo
    Conventional Commits) y `CHANGELOG.md` en inglés. Sin trailers `Co-authored-by` de IA: `.githooks/commit-msg` los
    quita, no los escribas.
11. **No edites lo generado:** `docs/referencia/` y `site/static/reference/` salen de `zen generate docs`
    ([Regenerar la referencia](./01-recetas.md#regenerar-la-referencia-de-la-api)).
12. **No publiques ni fusiones.** Ni etiquetas `zenith-v*`, `zenith-cli-v*`, `zenith-client-v*` o
    `create-zenith-v*`, ni `deno publish` o `npm publish` sin `--dry-run`, ni fusionar un pull request. Haz commit o
    push solo si te lo piden, y nunca con `--no-verify` ni `ZENITH_SKIP_PREPUSH=1`.
13. **Nada privado en lo versionado:** ni rutas absolutas, ni credenciales, ni nombres de proyectos privados. Los
    temporales van a `$TMPDIR`, no a la raíz del repositorio.
14. **La documentación sigue al código, en el mismo commit.** Una ruta, un comando, una pieza o un código de error
    nuevos actualizan su documento y la referencia; todo cambio visible va a `Unreleased` del `CHANGELOG.md`.
15. **La documentación sigue el
    [estándar de zuix](https://github.com/zuccadev-labs/zuix/blob/main/docs/agents/03-documentacion.md).** Un
    documento responde una pregunta, va en su área con nombre `NN-nombre.md`, en la voz de quien mantiene el
    proyecto (primera persona para decisiones, impersonal para referencia; estas guías, en imperativo al agente),
    con hechos comprobables y una sección «Lo que no he comprobado». Lo que deja de valer pasa a `archivo/` con una
    nota; un ADR no se reescribe, se sustituye.
16. **Nada es fijo en el núcleo.** Cada capacidad nueva es una pieza que cada proyecto enciende o apaga, apagada por
    defecto si no la necesita todo proyecto. El núcleo solo gana puntos de extensión genéricos, como las compuertas
    (`core/gates.ts`). El cliente de una petición nunca se toma de una cabecera sin comprobarla.

## Patrones

Cada caso frecuente, con sus archivos y sus comprobaciones, está en [Recetas](./01-recetas.md):

| Caso                                | Receta                                                                         |
| ----------------------------------- | ------------------------------------------------------------------------------ |
| Añadir una ruta                     | [Añadir una ruta](./01-recetas.md#añadir-una-ruta)                             |
| Cambiar el acceso de una ruta       | [Cambiar el acceso de una ruta](./01-recetas.md#cambiar-el-acceso-de-una-ruta) |
| Añadir una pieza                    | [Añadir una pieza](./01-recetas.md#añadir-una-pieza)                           |
| Actuar antes o después de cada ruta | [Engancharse a cada petición](./01-recetas.md#engancharse-a-cada-petición)     |
| Montar una micro-app                | [Montar una micro-app](./01-recetas.md#montar-una-micro-app)                   |
| Añadir un comando de `zen`          | [Añadir un comando de zen](./01-recetas.md#añadir-un-comando-de-zen)           |
| Añadir un código de error           | [Añadir un código de error](./01-recetas.md#añadir-un-código-de-error)         |
| Añadir una migración                | [Añadir una migración](./01-recetas.md#añadir-una-migración)                   |
| Regenerar la referencia de la API   | [Regenerar la referencia](./01-recetas.md#regenerar-la-referencia-de-la-api)   |
| Tocar el SDK de cliente             | [Tocar el SDK](./01-recetas.md#tocar-el-sdk-de-cliente)                        |
| Cambiar la documentación            | [Cambiar la documentación](./01-recetas.md#cambiar-la-documentación)           |

## No hacer

| En lugar de                                                       | Haz                                                                                     |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Una ruta sin `access`, esperando que sea pública                  | `access: "public"` o `"user"` con control por objeto; sin él es `master`                |
| `access: "public"` para que «funcione» sin sesión                 | `user`, o `public` solo si el CRUD aplica CLP y ACL al anónimo                          |
| Leer un cuerpo grande subiendo `ZENITH_MAX_BODY_BYTES`            | `maxBodyBytes` en esa ruta, o `"own"` con un lector acotado                             |
| Aceptar el cuerpo tal cual en un `update`                         | `pickFields` con la lista de campos permitidos                                          |
| 403 a un objeto ajeno                                             | 404: no confirmes que existe                                                            |
| Devolver `e.message` de un error inesperado                       | `errRes(e)`: mensaje genérico y detalle al log                                          |
| Registrar un trait fuera de `catalog.ts`                          | Su entrada en `zenith-backend/src/traits/catalog.ts`                                    |
| `consumes` para una dependencia opcional                          | `uses:<capacidad>`                                                                      |
| `fetch` directo a una URL que viene de fuera                      | `safeFetch` de `security/outbound-http.ts`                                              |
| Aleatorios, hashes o HMAC propios; `===` entre secretos           | `core/crypto.ts` (`timingSafeEqualString`)                                              |
| Cambiar un código de Parse o el formato de una respuesta de Parse | Mantenerlo; si la diferencia es buscada, `:::note[Diferente de Parse]` y `CHANGELOG.md` |
| Editar `docs/referencia/` o `site/static/reference/` a mano       | `tools/docs-coverage.ts --write`                                                        |
| Escribir a mano una cifra de rutas («N rutas»)                    | La que da `tools/docs-coverage.ts`, que falla si no coincide                            |
| Una prueba de integración con un motor simulado                   | Una unitaria con dobles, o la de integración que se omite sin el motor                  |
| `deno publish`, `npm publish`, una etiqueta o fusionar un PR      | `--dry-run`, y decírselo al mantenedor                                                  |
| `git stash`, `checkout` o `reset` con trabajo ajeno en el árbol   | Tocar solo tus archivos; si hay conflicto, decirlo                                      |

## Verificación

Ejecuta, en este orden, las filas que tocan lo que cambiaste. `export TMPDIR=$HOME/.cache/zenith-tests-tmp` antes de
las pruebas: escriben bases y binarios y `/tmp` puede quedarse pequeño.

| #  | Dónde                            | Comando                                                                                                                                                                                                                      | Cuándo                                             | Comprueba                                                                                                                     |
| -- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| 1  | `zenith-backend/`                | `deno fmt --check src/ tests/` (sin `--check` para formatear)                                                                                                                                                                | Motor                                              | Formato (100 columnas)                                                                                                        |
| 2  | `zenith-backend/`                | `deno lint src/` y `deno check --frozen src/mod.ts`                                                                                                                                                                          | Motor                                              | Lint y tipos con el lock congelado                                                                                            |
| 3  | `zenith-backend/`                | `deno test --allow-all --no-check --unstable-kv --frozen tests/unit/`                                                                                                                                                        | Motor                                              | Unitarias, incluida la paridad de la OpenAPI con el router                                                                    |
| 4  | `zenith-backend/`                | La orden de [Integración](#integración)                                                                                                                                                                                      | CRUD, adaptadores, seguridad, LiveQuery, arranque  | Contra MongoDB real (y SurrealDB, Vault, engine-auth si están)                                                                |
| 5  | `zenith-cli/`                    | `deno fmt --check`, `deno check --frozen zen.ts mod.ts`, `deno test --allow-all --no-check --unstable-kv --frozen`                                                                                                           | CLI, o rutas y piezas (la CLI compone el motor)    | El CLI; con `ZENITH_TEST_MONGO`, `zen init` y `zen dev` de punta a punta                                                      |
| 6  | `sdk/Typescript/`                | `npm ci --ignore-scripts`, `npx tsc --noEmit -p .` y `npm test`                                                                                                                                                              | SDK                                                | Tipos y pruebas del SDK sobre la compilación                                                                                  |
| 7  | raíz                             | `deno run -A --unstable-kv --frozen --config zenith-backend/deno.json tools/docs-coverage.ts`                                                                                                                                | Siempre                                            | Referencia de la API al día, rutas, recuentos, comandos, piezas, errores, exportaciones, versiones y enlaces fuera de `docs/` |
| 8  | raíz                             | `deno fmt --check --config deno.docs.json` (sin `--check` para formatear)                                                                                                                                                    | `docs/`, `AGENTS.md`, `README*.md`, `CHANGELOG.md` | Formato del Markdown (120 columnas, sin reajustar la prosa)                                                                   |
| 9  | raíz                             | `node <zuix>/zudocs/bin/zudocs.mjs verify --strict --config site/zudocs.config.json`                                                                                                                                         | `docs/`                                            | Estructura, front matter, enlaces y anclas: 0 errores y 0 avisos                                                              |
| 10 | `zenith-backend/`, `zenith-cli/` | `deno publish --dry-run --allow-dirty`                                                                                                                                                                                       | Exportaciones o `deno.json`                        | Que los paquetes de JSR se pueden publicar                                                                                    |
| 11 | `zenith-dashboard-dev/`          | `npm ci --ignore-scripts`, `npm run check`, `npm test`, `npm run build` y, con `ZENITH_TEST_MONGO`, `npm run e2e`. En `zenith-dashboard-core/`: `deno test --allow-net --allow-read --allow-write --allow-env tests/server/` | Paneles                                            | El servidor del panel, la interfaz y, en un Chrome real, el panel contra este motor                                           |
| 11 | `zenith-dashboard-admin/`        | Lo mismo que el 11, con `ENGINE_AUTH_BIN` y `ZUTOOL_LIB_DIR` para `npm run e2e`. En `server/`: `deno test --allow-net --allow-read --allow-write --allow-env ../tests/server/`                                               | Paneles y E2E con engine-auth                      | El servidor del panel, la interfaz y, en un Chrome real, cada rol contra este motor                                           |

`<zuix>` es una copia de [zuix](https://github.com/zuccadev-labs/zuix) en el commit `ZUIX_REF` de
`.github/workflows/pages.yml`, preparada como el paso «Preparar zudocs» de ese workflow. `.githooks/pre-push` pasa
las filas 1, 2, 3, 5 (sin pruebas) y 8, y gitleaks si hay Docker.

### Integración

Levanta los servicios y exporta su entorno como en [Pruebas](../development/02-pruebas.md#todo-en-local). Lo mínimo
es MongoDB:

```bash
docker run -d --rm --name zenith-it-mongo   -p 127.0.0.1:27999:27017 --memory 2g mongo:9.0.8
docker run -d --rm --name zenith-it-mongors -p 127.0.0.1:28000:27017 --memory 2g mongo:9.0.8 --replSet rs0 --bind_ip_all
docker exec zenith-it-mongors mongosh --quiet --eval 'rs.initiate({_id:"rs0",members:[{_id:0,host:"127.0.0.1:27017"}]})'
export ZENITH_TEST_MONGO=mongodb://127.0.0.1:27999
export ZENITH_TEST_MONGO_URI="mongodb://127.0.0.1:27999/?directConnection=true"
export MONGO_TEST_URI="mongodb://127.0.0.1:28000/?replicaSet=rs0&directConnection=true"
# Punta a punta con engine-auth: la versión firmada de registry.zucca.dev que fija el CI (ENGINE_AUTH_VERSION en
# ci.yml), instalada con `syncbin engine install` como en docs/development/02-pruebas.md
export ENGINE_AUTH_BIN=<engines>/engine-auth/bin/engine-auth ZUTOOL_LIB_DIR=<engines>/engine-auth/features
cd zenith-backend
deno test --allow-all --no-check --unstable-kv --frozen \
  tests/integration/ tests/unit/mongodb-store.test.ts tests/unit/vault-client.test.ts
```

| Variable                                                                                                                                         | Sin ella                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `ZENITH_TEST_MONGO`, `ZENITH_TEST_MONGO_URI`                                                                                                     | Se omiten las pruebas contra MongoDB, y `zen init` + `zen dev` en el CLI                                                 |
| `MONGO_TEST_URI`                                                                                                                                 | Se omiten `MongoDBStore` (change streams) y la prueba de carga                                                           |
| `ENGINE_AUTH_BIN`, `ZUTOOL_LIB_DIR`                                                                                                              | Se omiten las de punta a punta con sesiones reales (`boot`, `classes`, `pieces-e2e`, `realtime-e2e`, `engine-auth`…)     |
| `ENGINE_AUTH_LIB_DIR` (opcional)                                                                                                                 | engine-auth usa las de `ZUTOOL_LIB_DIR`; con ella, Zenith se prueba solo con la fachada `auth`                           |
| `ENGINE_AUTH_PURGE_WAIT=1` (con engine-auth 0.1.16)                                                                                              | Se omite la prueba que espera el barrido de engine-auth (5 minutos) y la limpieza de Zenith de una cuenta caducada       |
| `ZENITH_TEST_SURREAL_URL`, `VAULT_TEST_ADDR`                                                                                                     | Se omiten las de SurrealDB y Vault                                                                                       |
| `ZENITH_TEST_S3_URL`, `ZENITH_TEST_S3_ACCESS_KEY_ID`, `ZENITH_TEST_S3_SECRET_ACCESS_KEY`                                                         | Se omiten las de archivos en un bucket S3                                                                                |
| `SYNCBIN_LIB_DIR`; `ZENITH_TEST_VAULT_TRANSIT` con `SYNCBIN_KEYRING_VAULT_ADDR` y `SYNCBIN_KEYRING_VAULT_TOKEN` (o `VAULT_ADDR` y `VAULT_TOKEN`) | Se omite `field-encryption-engine-vault` (las bibliotecas reales de engine-vault); sin Vault, solo su pasada `hashicorp` |

`tests/integration/engine.test.ts` necesita el laboratorio entero y se lanza aparte
([El laboratorio completo](../development/02-pruebas.md#el-laboratorio-completo-en-local)).

### Si falta un servicio

Una prueba sin su servicio se omite (`ignored`), no falla: que la suite pase no prueba lo que se omitió. Si no
puedes levantar MongoDB, engine-auth u otro motor, no lo simules en una prueba que se presenta como de integración.
Pasa las unitarias, y di en el informe qué pruebas se omitieron y qué servicio faltaba.

## Cómo informar

Al terminar, informa en este orden, sin adornos:

1. **Qué cambió:** cada archivo con una línea de lo que hace ahora.
2. **Qué pasó:** cada comando de la verificación con su resultado (`ok`, `N passed`, `N ignored` y por qué).
3. **Qué no pudiste comprobar** y por qué: un servicio que faltaba, una comprobación que no corriste.
4. **Lo que viste mal fuera de tu cambio:** documentos desfasados, pruebas rotas. Nómbralo; no lo arregles sin que
   te lo pidan.

No escribas un informe en un archivo del repositorio.

## Cuando falta algo

| Falta                                               | Qué hacer                                                             |
| --------------------------------------------------- | --------------------------------------------------------------------- |
| Un dato que no está en el código                    | No lo escribas. Dilo en el informe                                    |
| Un motor externo (engine-auth, workerd) para probar | Dilo; no lo simules en una prueba que se presenta como de integración |
| Una decisión de diseño                              | Proponla al mantenedor; un ADR nuevo va con `estado: propuesta`       |
| Una regla que no cubre el caso                      | Detente y pregunta; no improvises acceso, límites ni formato de cable |

## Archivo

[El prompt de experto en barrits](./archivo/01-prompt-experto-barrits.md) es una nota interna anterior a esta guía.
