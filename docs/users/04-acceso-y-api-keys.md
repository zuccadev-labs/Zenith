---
description: "El modelo de acceso por ruta (public, user, master), las API keys con scopes y lista de IP, y los límites de peticiones."
tipo: referencia
---

# ¿Quién puede llamar a cada ruta y con qué credencial?

Cada ruta declara un acceso: `public`, `user` o `master`. Una ruta que no declara nada es `master`. La OpenAPI de
cada servidor lo documenta en la `security` de cada operación.

## Resumen

| Acceso | Quién entra | Ejemplos |
|---|---|---|
| `public` | Cualquiera, sin credenciales | `/health`, `/openapi.json`, `/login`, `POST /users`, una URL firmada de `/files`, `POST /billing/webhook` (lo autentica la firma de Stripe) |
| `user` | Una sesión de usuario, o una API key cuyos scopes cubran el de la ruta | `/classes`, `/batch`, funciones con `requireUser`, subir a `/files` |
| `master` | La master key desde localhost, o un `Zen-Internal-Token` desde cualquier sitio | `/schemas`, descargar y borrar en `/files`, `/zen/*`, los módulos de negocio |

Lo decidí así en [ADR-013](../investigations/adr/13-composition-and-access.md): denegar por defecto y abrir ruta por
ruta. Hoy están abiertas a usuarios `/classes` y `/batch` ([ADR-014](../investigations/adr/14-classes-for-users.md));
el resto se abre trait por trait ([Lo que falta](../development/10-lo-que-falta.md)).

## Credenciales

| Cabecera | Qué lleva |
|---|---|
| `X-Parse-Application-Id` (o `Zen-Application-Id`) | El `appId`. Siempre |
| `X-Parse-Session-Token` (o `Zen-Session-Token`) | Token de sesión `r:…` |
| `Authorization: Bearer <valor>` | Un token de sesión, un token de acceso de engine-auth o una API key |
| `X-API-Key`, `Zen-API-Key` o `X-Parse-REST-API-Key` | Una API key |
| `X-Parse-Master-Key` (o `Zen-Master-Key`) | La master key. Fuera de localhost se rechaza y se avisa en el log |
| `Zen-Internal-Token` | Un JWT firmado con la clave de la app: acceso master por red, de vida corta ([abajo](#acceso-master-por-red-zen-internal-token)) |

Si una petición se autentica con una API key, la master key que traiga no se tiene en cuenta.

Una API key que viene y no vale (desconocida, con el secreto mal, revocada, caducada, fuera de su lista de IP o de
otra app) es un 401 con el código 212, aunque la petición traiga además una sesión válida o la master key: quien la
manda quería usarla, y tiene que enterarse de que falla. Antes se descartaba en silencio y la petición seguía como
el usuario de la sesión. El rechazo queda en la auditoría (`key.rejected`, con el motivo). Solo cuenta como API key
lo que tiene su forma (`sk_…`, `pk_…`, `rk_…`): la REST API key que mandan los SDK de Parse en
`X-Parse-REST-API-Key` no es una key de Zenith y se ignora, como siempre.

## API keys

Se gestionan con `zen api-keys` o con `/zen/api-keys`, solo con la master key: ninguna API key puede crear, rotar
ni revocar otra, tampoco una `*` ([ADR-015](../investigations/adr/15-api-key-access-policy.md)).

```bash
zen api-keys create --name ci --env test --allowed-ips 203.0.113.10
zen api-keys create --name lectura --prefix pk --scopes "data:read"
zen api-keys create --name deploy --scopes "*" --allowed-ips 203.0.113.10 --expires 30d
zen api-keys list
zen api-keys rotate --id <keyId> --grace 24h
zen api-keys revoke --id <keyId> --reason "filtrada"
```

La key completa solo se muestra al crearla.

Con `databaseURI` de MongoDB (`mongodb://` o `mongodb+srv://`), las keys se guardan en la base de datos y las
comparten todas las instancias. Con cualquier otra base de datos viven en la memoria del proceso y se pierden al
reiniciar; el servidor lo avisa en el log.

### La key de arranque

Fuera del modo producción, si la app no tiene ninguna key activa, el servidor crea una al arrancar y la imprime en
la salida estándar, una sola vez: `sk_live_…`, scope `*`, caduca en 24 horas y solo vale desde `127.0.0.1` y `::1`.
Sirve para empezar sin la master key; después se crea una key propia y se revoca esta. En modo producción
(`--mode=production` o `ZENITH_MODE=production`) no se crea: el servidor avisa en el log y las keys se crean con
`zen api-keys create`.

### Tipos

| Prefijo | Para | Scopes por defecto | Peticiones por minuto |
|---|---|---|---|
| `sk_` | Backends de confianza | `data:read`, `data:write`, `data:create`, `data:delete`, `users:read`, `users:write`, `files:read`, `files:write`, `files:delete`, `functions:invoke`, `functions:deploy`, `push:send`, `analytics:read` | 1000 |
| `pk_` | Clientes públicos | `data:read`, `users:read`, `files:read`, `analytics:read` | 6000 |
| `rk_` | Un uso concreto | `analytics:read` | 60 |

`--rpm` cambia el límite de una key. `--env live|test` marca el entorno en el propio prefijo (`sk_live_…`).

### Scopes

- `recurso:acción` concede una operación; `recurso:*`, todas las de ese recurso; `*`, todo.
- Una ruta `user` solo acepta API keys si declara un scope. Si no lo declara, las rechaza.
- `--scopes` sustituye los scopes por defecto del tipo. Lo que dice la tabla de arriba (una `pk_` solo lee) vale
  para una key creada sin `--scopes`.
- En el CRUD: leer pide `data:read`; crear, `data:create`; modificar o incrementar, `data:write`; borrar,
  `data:delete`. `/batch` comprueba cada suboperación.
- `users:read` y `users:write` no abren nada hoy: el CRUD los pide para `_User`, pero las clases que empiezan por
  `_` solo admiten la master key, así que una key sin `*` recibe 403 de todos modos. Tampoco hay una ruta para que
  un usuario edite su propio perfil: `PUT /users/:id` se reescribe a `/classes/_User/:id`, que es `master`.
- Una función de Cloud Code con `requireUser: true` acepta una API key con `functions:invoke`. Una función que pide
  roles (`requireAnyUserRoles`, `requireAllUserRoles`) no acepta nunca una API key sin sesión: la key representa a
  un servicio, no a un usuario con roles.

### Lista de IP (`allowedIps`)

- Cualquier key puede llevarla: hasta 100 direcciones IPv4 o IPv6, o rangos CIDR.
- Fuera de la lista, la key se rechaza con 401 y el intento queda en la auditoría
  (`key.rejected`, `reason: ip_not_allowed`).
- La IP es la del socket. `X-Forwarded-For` solo cuenta si el socket es un proxy declarado en `trustedProxies`, y
  entonces la IP del cliente es la última de la lista que no sea uno de esos proxies. Una IP reenviada nunca cuenta
  como local, así que una cabecera no abre la master key.

### Keys `*`

Una key con scope `*` equivale a la master key, así que le exijo lo mismo que a ella:

- solo puede ser `sk_`;
- `--allowed-ips` es obligatoria y no admite `0.0.0.0/0` ni `::/0`;
- caduca en 90 días como máximo; se renueva rotándola.

Un despliegue sin IP fija (autoescalado, serverless) no puede usar keys `*`: usa keys con scopes concretos o sale
por una IP fija.

### Rotación

La key nueva conserva los scopes, la lista de IP y la duración de la anterior. La anterior sigue valiendo durante
el periodo de gracia: 24 h por defecto y 30 días como máximo.

## Acceso master por red: `Zen-Internal-Token`

La master key estática solo vale desde localhost. Un servicio mío que llama desde otra máquina (otro nodo, un job,
un hook de despliegue) entra con `Zen-Internal-Token`: un JWT firmado con la clave RSA de la app. Lo acepto solo si
cumple todo esto:

- cabecera `alg: "RS256"`; cualquier otro algoritmo (`none`, `HS256`…) se rechaza sin mirar la firma;
- firma válida con la clave pública de la app;
- `sub` (quién llama: el nombre del nodo o del servicio), `iat` y `exp`;
- `exp - iat` de 5 minutos como máximo, con 30 s de margen de reloj;
- `aud`, si viene, igual al `appId`.

Un token que viene y no cumple es un 401, nunca una petición anónima. Cada token, aceptado o no, deja una línea de
auditoría (`event.dataset: zenith.internal_token`, con `sub` o el motivo del rechazo) y cuenta en la métrica
`zenith_internal_token_total{outcome="accepted"|"rejected"}`.

### Dónde vive la clave

El arranque genera el par RSA la primera vez y lo guarda:

| Entorno | Dónde | `Zen-Internal-Token` |
|---|---|---|
| Con `VAULT_ADDR` | Vault, `zenith/<appId>/jwt-keys` | Activo |
| Desarrollo, sin Vault | MongoDB, `_GlobalConfig`, documento `jwt_keys` | Activo |
| Producción, sin Vault | MongoDB | Apagado, salvo `ZENITH_INTERNAL_TOKEN_KEYSTORE=mongo` |

En producción sin Vault lo apago porque la clave privada estaría en la base de datos, junto a los datos: quien
pueda leerla (una copia de seguridad, una réplica de lectura, un usuario de informes) podría firmar tokens master.
Leer la base se convertiría en acceso master. Si lo aceptas, `ZENITH_INTERNAL_TOKEN_KEYSTORE=mongo` lo enciende; el
arranque deja escrito en el log cuál de los tres casos aplica.

### Cómo se firma uno

Desde el propio servidor, con el engine que devuelve `createZenithApp`:

```ts
const token = engine.mintInternalToken!({ sub: "billing-job", ttlSec: 60 });
```

Desde otro servicio que lee la clave privada de Vault:

```ts
import { signInternalToken } from "@zuccadev-labs/zenith";

const token = signInternalToken(privateKeyPem, { sub: "billing-job", appId: "miapp", ttlSec: 60 });
await fetch("https://api.example.com/schemas", {
  headers: { "X-Parse-Application-Id": "miapp", "Zen-Internal-Token": token },
});
```

`ttlSec` vale 60 por defecto y no puede pasar de 300. Firma un token por llamada o por lote corto; no lo guardes.

## Límites de peticiones

| Límite | Cuánto | Respuesta al pasarlo |
|---|---|---|
| Por IP, en `/login` y `POST /users` | 10 por minuto | 429, código 155 |
| Por IP, en el resto de rutas, sin API key | 100 por minuto | 429, código 155 |
| Por API key | El de su tipo, o `--rpm` (0 es sin límite) | 429, código 155 |

La master key y `Zen-Internal-Token` no tienen límite.

Una petición con una API key válida se cuenta en el límite de su key, no en el de su IP: una key de 1000 por minuto
llega a 1000 desde una sola máquina. La excepción son `/login` y `POST /users`, que siguen contando por IP también
con key, porque una `pk_` va dentro de cada cliente y no debe levantar la protección contra fuerza bruta.

Los contadores van por ventanas fijas de un minuto. Una ventana fija deja pasar hasta el doble justo en el cambio de
minuto; lo acepto, porque estos límites están contra el abuso, no para facturar.

### Dónde se cuenta: `rateLimit.store`

| `rateLimit.store` | Dónde | Cuándo |
|---|---|---|
| `memory` | En la memoria del proceso | Por defecto fuera del modo producción. Con N réplicas, el límite real es N veces el configurado |
| `mongo` | En la colección `_RateLimit` de la base de datos de la app | Por defecto en modo producción (`--mode=production` o `ZENITH_MODE=production`). Todas las réplicas comparten la cuenta |

```ts
rateLimit: { store: "mongo" },
```

`ZENITH_RATE_LIMIT_STORE=memory|mongo` manda sobre la configuración. Con `mongo`, cada ventana es un documento que
se incrementa con `$inc` atómico y que un índice TTL borra al acabar el minuto; no hace falta Redis.

Si MongoDB falla o tarda más de un segundo en contestar, la petición se cuenta en la memoria del proceso y el log
avisa, como mucho una vez por minuto. Lo decidí así (abrir, no cerrar) porque un limitador no debe tumbar la API:
mientras la base no contesta, el límite vuelve a ser por réplica, que es lo mismo que `memory`.

No hay cabeceras `X-RateLimit-*` en las respuestas normales, ni planes con límites distintos. `GET` y
`DELETE /ratelimit/:key` (master) leen y reinician la cuenta del minuto de una clave: `api:<ip>`, `auth:<ip>` o
`key:<id>`.

## Errores

| Respuesta | Cuándo |
|---|---|
| 401 | Credencial ausente, inválida, caducada, revocada o fuera de su lista de IP (una API key rechazada da 401 aunque venga con una sesión válida); un `Zen-Internal-Token` que no cumple o con el acceso por red apagado |
| 403 | Credencial válida sin el scope de la ruta; una `pk_` que intenta escribir; una API key en `/zen/api-keys` |
| 429 | Límite por IP o límite de la API key |

## Ver también

- [Usuarios y sesiones](./02-usuarios-y-sesiones.md).
- [ADR-015](../investigations/adr/15-api-key-access-policy.md) y
  [ADR-016](../investigations/adr/16-shared-crypto-and-single-api-keys.md): las decisiones y sus fuentes.
- Código: `zenith-backend/src/security/api-keys/`.
