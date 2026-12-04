---
description: "La master key estática no se acepta por HTTP en producción salvo que el operador la encienda; en desarrollo sigue encendida."
tipo: adr
estado: aceptada
fecha: 2026-12-03
---

# ADR-021 — La master key apagada por defecto en producción

## Contexto

La master key es una credencial estática que se salta ACL, CLP y el acceso de cada ruta. Solo se acepta desde la
máquina del servidor. Desde el 2026-12-03 tampoco se acepta si la petición trae cabeceras de proxy
([defensas del motor](../../development/12-defensas-del-motor.md)).

Aun así, en producción sigue siendo el secreto más valioso del sistema: vive en el entorno del proceso, en el Secret
del chart y en la máquina de quien despliega. Si se filtra, quien tenga una shell en el servidor o en otro contenedor
del mismo pod (comparten loopback) tiene acceso total. Para administrar por red ya existen
`Zen-Internal-Token` (con caducidad de minutos y audiencia) y las API keys con scope `*` (con lista de IP y caducidad
de 90 días como mucho).

Al corregir el acceso por proxy la dejé encendida por defecto, porque `zen api-keys` la necesita para crear la
primera key, y en producción sin Vault `Zen-Internal-Token` también viene apagado.

## Decisión

Sin configuración, la API acepta la master key en desarrollo y la rechaza en producción (`--mode=production` o
`ZENITH_MODE=production`). `ZENITH_MASTER_KEY_HTTP=on|off` manda sobre `masterKeyOverHttp`, y los dos mandan sobre
el valor por defecto (`staticMasterKeyEnabled` en `pipeline.ts`).

La primera API key de un servidor de producción se crea con un interruptor de emergencia explícito: arrancar con
`ZENITH_MASTER_KEY_HTTP=on`, ejecutar `zen api-keys create` en la máquina del servidor y arrancar otra vez sin la
variable. Mientras está encendida, el arranque lo avisa en el log.

## Opciones consideradas

| Opción                                                | Por qué no                                                                             |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Encendida por defecto, con aviso al arrancar          | Un aviso no protege; el estado seguro tiene que ser el de por defecto                  |
| Encendida solo mientras no exista ninguna key con `*` | El comportamiento depende de datos que cambian: es más difícil de auditar y de razonar |
| Quitarla del todo                                     | Deja sin forma de arrancar un servidor nuevo sin Vault, y rompe el desarrollo local    |

## Consecuencias

- Un servidor de producción recién desplegado no acepta la master key por HTTP: si se filtra, no sirve contra la
  API.
- Crear la primera key exige un paso más, documentado en [Producción](../../users/13-produccion.md).
- El desarrollo local no cambia: `zen dev` sigue aceptándola desde la máquina.
- La master key sigue sirviendo dentro del proceso (Cloud Code con `useMasterKey`), que no pasa por HTTP.

## Verificación

- `tests/unit/pipeline-master-key.test.ts`: el valor por defecto por modo, la precedencia de la variable sobre la
  configuración y los avisos del arranque.

## Referencias

- [Seguridad: la master key](../../users/05-seguridad.md#master-key) y
  [Producción](../../users/13-produccion.md#antes-de-abrirlo-a-internet).
- Código: `zenith-backend/src/core/pipeline.ts` (`staticMasterKeyEnabled`, `proxyBootWarnings`),
  `zenith-backend/src/core/server.trait.ts`.
