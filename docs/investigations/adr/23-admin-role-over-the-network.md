---
description: "La pieza admin abre una lista fija de rutas de master (clientes, licencias, consumo y lectura de usuarios) a las sesiones con el rol de administrador."
tipo: adr
estado: aceptada
fecha: 2026-12-05
---

# ADR-023 — Administrar clientes y licencias con una sesión de administrador

## Contexto

Con las micro-apps ([ADR-022](./22-micro-apps-on-one-zenith.md)) un solo Zenith vende varias apps por separado, y
alguien tiene que dar de alta clientes, darles licencias, suspenderlas y ver el consumo. Esas rutas son de master. En
producción la master key no cruza la red ([ADR-021](./21-master-key-off-in-production.md)): por red solo valen
`Zen-Internal-Token` y las API keys con scope `*`, que piden lista de IP. Un panel web en el que entra una persona no
tiene ninguna de las dos, y darle una pondría un secreto con poder de master en el servidor del panel o en el
navegador.

## Decisión

Una pieza, `admin`, apagada por defecto, publica bajo `/admin/…` una lista fija de rutas de master y las abre a las
sesiones de usuario cuyo rol incluye `admin.role` (`superadmin` por defecto):

- **Solo esa lista.** Clientes y sus miembros, licencias y el catálogo de micro-apps, consumo, y leer usuarios (sin
  credenciales). Nunca esquemas, API keys, hooks, config, Cloud Code ni la shell. Cada llamada ejecuta el handler de la
  ruta original con permisos de master, así que las reglas siguen en un solo sitio.
- **Solo sesiones.** Las rutas son `user` sin scope: una API key no entra, aunque tenga `*`.
- **El rol lo da la master key.** `_Role` solo lo escribe ella, así que nadie se nombra administrador desde la red.
- **Permisos, no un rol fijo (2026-12-07).** Cada ruta pide un permiso de RBAC (`tenants:manage`, `users:read`…) y
  los roles son listas de permisos: seis base y los que crees. Nadie da un permiso que no tiene, y `superadmin` solo
  lo da la master key.
- **Desde dónde.** `admin.allowedIps`, si se pone, limita las direcciones.
- **Auditoría.** Cada llamada, aceptada o no, deja una línea JSON con `event.dataset: zenith.admin`, el usuario, la
  ruta y el resultado.

## Opciones consideradas

| Opción                                                           | Por qué no                                                                                                    |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| El servidor del panel firma `Zen-Internal-Token`                 | La clave privada de la app, que vale para todo, viviría fuera del servidor (en Vercel, por ejemplo)           |
| El panel guarda una API key `*`                                  | Exige lista de IP fija y la key lo abre todo salvo las keys; un panel sin servidor la dejaría en el navegador |
| Funciones de Cloud Code que comprueban el rol                    | Repite las reglas de cada ruta en cada proyecto, y cada proyecto tendría su propia versión del panel          |
| Que el rol de administrador valga como master en todas las rutas | Una sesión robada lo abriría todo, esquemas y keys incluidos                                                  |

## Consecuencias

- Una sesión de administrador robada gestiona clientes y licencias hasta que caduca o se cierra. Por eso la lista es
  corta, hay auditoría y conviene `allowedIps`. Nota del 2027-01-01: engine-auth ya da un segundo factor;
  exígeselo a ese rol con `engineAuth.mfa.requiredRoles`.
- Dar o quitar el rol sigue siendo una operación de master, en la máquina del servidor.
