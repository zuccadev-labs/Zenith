---
description: "Investigación previa al código actual: CLP y ACL como en Parse Server, rate limit por IP, un router que monta solo las rutas de los traits compuestos, y la revisión que hice después."
tipo: investigacion
estado: histórica
fecha: 2026-05-22
---

# ¿Cómo endurecí la seguridad y partí el router por traits?

> **Nota del 2026-11-26.** La escribí antes del código actual: sus imports y rutas (`@zenith/core`, `src/cli/`…)
> no son los de hoy. La dejo porque explica de dónde salen varias decisiones. Lo vigente está en
> [Usar Zenith](../../users/README.md).

Adopté las dos capas de permisos de Parse Server (CLP por clase y ACL por objeto), puse un rate limit por IP antes
del enrutado, resolví la identidad del usuario en cada petición a partir del JWT y cambié el router fijo por uno que
monta solo las rutas de los traits compuestos. Después revisé los archivos fuente y corregí seis fallos. Sigue a
[OpenTelemetry y OpenAPI](./05-observability-and-openapi.md).

## Lo que me planteé

Cuatro huecos a la vez: el motor de permisos no sabía quién era el usuario, no había defensa contra la fuerza bruta,
el router conocía todos los traits por su nombre y no se podía desplegar un binario con solo una parte de las rutas.

## Qué decidí

### Seguridad en dos capas: CLP y ACL

Como Parse Server:

- **Class Level Permissions (CLP):** reglas por clase. Dicen quién puede hacer `find`, `get`, `create`, `update` y
  `delete` sobre una clase entera. Se configuran con `PUT /schemas/:className` y la master key.
- **ACL por objeto:** reglas por fila. Cada objeto puede tener un campo `ACL` con permisos por usuario o por rol.

```
Request → CLP Check → ACL Check → Operación en BD
```

La CLP se evalúa **antes** que la ACL: si la CLP niega la operación, la ACL del objeto no se llega a mirar. Es
exactamente como funciona Parse Server.

Dos ajustes encima:

- **Modo de confianza cero**, en `zen.config.ts`. Con `zeroTrustMode: true`, un objeto sin ACL explícita niega todo
  acceso. Con `false` (por defecto, como Parse), un objeto sin ACL es público.
- **`requiresAuthentication`**. Si una CLP lo pone a `true` para una operación, una petición sin JWT válido recibe
  un 403. Protege clases sensibles sin configurar roles.

### Rate limit en el pipeline

Elegí `Deno.Kv` para los contadores, por ser nativo de Deno y no añadir dependencias.

- Es transparente: un paso del pipeline que cuenta peticiones por IP.
- **Contra la fuerza bruta:** `/login` y `/users` admiten 10 peticiones por minuto por IP; la undécima recibe un 429.
- **Contra la saturación:** el resto de rutas, 100 por minuto por IP.
- **La master key no cuenta:** las operaciones de administración no tienen límite.

Va **después** de la autenticación y **antes** del enrutado, para saber quién es el usuario (si lo hay) antes de
contar.

### Un router que descubre las rutas

Quité el router monolítico (`buildZenithRouter`) y escribí uno dinámico (`buildDynamicRouter`):

- Cada trait declara sus rutas en un array `routes`. Un binario compuesto solo con `[MediaStreamTrait]` expone
  `/media/*` y nada más: `/classes/*` y `/users` no existen en memoria.
- `router.ts` ya no conoce ningún trait concreto: recorre las dependencias inyectadas y monta lo que encuentra.
- Con eso, el CI puede compilar imágenes distintas:
  - `zenith-api` → ServerTrait + RestCrudTrait + UserTrait + SchemaTrait
  - `zenith-media` → ServerTrait + MediaStreamTrait
  - `zenith-full` → todos los traits

Las operaciones genéricas (`GET /classes/:className` y las demás) pasaron a su propio trait, `RestCrudTrait`, que
consume `database-crud`, `schema-validation` y `access-control`. Así la seguridad (CLP y ACL) se evalúa siempre antes
de cualquier operación CRUD.

### La identidad, en cada petición

`resolveAuthentication()` corre en cada petición: decodifica el JWT y pone `ctx.auth` (userId y roles) en el
contexto, sin mutarlo.

- Sin este paso, CLP y ACL evaluaban permisos sin saber quién era el usuario.
- Con un JWT asimétrico (RS256) la identidad se valida sin consultar la base de datos.
- Si el token no es válido o no existe, el usuario es anónimo y la ACL o la CLP deciden si tiene acceso.

## Qué medí

Al terminar revisé los 20 archivos fuente que había entonces. Encontré seis fallos y los corregí en la misma tanda:

| ID      | Gravedad | Qué pasaba                                                                                      |
| ------- | -------- | ----------------------------------------------------------------------------------------------- |
| AUDIT-1 | Crítica  | `RateLimitTrait` y `RestCrudTrait` no estaban en la composición de barrits                      |
| AUDIT-2 | Crítica  | El rate limiter existía pero no estaba conectado al pipeline                                    |
| AUDIT-3 | Alta     | `MediaTrait` lanzaba `new Error()` y la respuesta era un 500 genérico                           |
| AUDIT-4 | Alta     | Los errores internos de `MediaTrait` no tenían códigos HTTP con significado                     |
| AUDIT-5 | Media    | La validación del registro devolvía un error de servidor (500) en lugar de uno de cliente (400) |
| AUDIT-6 | Media    | `ZenithAuthContext` tenía campos que no se usaban (`isMaster`, `isReadOnly`)                    |

## Lo que no he comprobado

- El rate limit ya no usa `Deno.Kv`: hoy cuenta en memoria o en MongoDB
  (`zenith-backend/src/security/rate-limit-store.ts`), por IP en el pipeline y por API key. No he comprobado que
  los límites de 10 y 100 por minuto sigan siendo esos.
- `buildDynamicRouter`, `zeroTrustMode` y `requiresAuthentication` siguen en el código; no he revisado que se
  comporten exactamente como cuento.
- Las imágenes `zenith-api`, `zenith-media` y `zenith-full` eran un plan; no he comprobado que el CI las compile.
