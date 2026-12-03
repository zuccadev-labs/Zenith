---
description: "Las apps se autentican con API keys al estilo de Stripe, con scopes, rotación y el secreto guardado con Argon2id."
tipo: adr
estado: aceptada
fecha: 2026-06-06
---

# ADR-003 — API keys al estilo de Stripe con Argon2id

> Ampliado por [ADR-015](./15-api-key-access-policy.md) (2026-11-10): los scopes se aplican de verdad, hay
> política de IP, las keys `*` están acotadas y solo se gestionan con la master key.

## Contexto

El sistema heredado usaba una **master key estática** por app, configurada en `apps.config.ts` y leída de
variables de entorno. Eso tenía varios problemas:

- **Credenciales en el código (CWE-798).** Si el operador no definía `APP1_MASTER_KEY`, el sistema usaba el valor
  por defecto `unsafe_default_APP1_MASTER_KEY`. Ya lo había atenuado haciendo que en producción fallara cerrado,
  pero el modelo seguía siendo «una sola clave que lo puede todo».
- **Sin scopes.** Cualquier key podía hacer cualquier cosa. No había forma de dar a un panel de analítica acceso
  de solo lectura sin darle también permiso para borrar usuarios.
- **Sin rotación.** Cambiar la master key obligaba a tocar la configuración y reiniciar el backend, con corte de
  servicio y sin periodo de gracia para migrar poco a poco.
- **Material sensible en la base de datos.** El código original generaba un par RSA y guardaba la clave privada en
  `_GlobalConfig` de MongoDB. Una filtración de la base de datos la exponía.
- **Sin registro de auditoría por key.** No se sabía qué key se había usado en cada petición ni se podía detectar
  un uso anómalo por origen o por hora.
- **Sin límite de peticiones por key.** Una sola key podía agotar la cuota global.

Los marcos de referencia que tuve en cuenta: PCI-DSS 8.2.1, SOC 2 CC6.1 y NIST 800-53 AC-2/AC-3.

## Decisión

Uso **API keys al estilo de Stripe**: con prefijo y entorno legibles, scopes, rotación con periodo de gracia y el
secreto guardado con Argon2id.

### Formato de la key

```
<prefix>_<env>_<id>_<secret>

prefix:  sk (server)     | pk (publishable)    | rk (restricted)
env:     live            | test
id:      8 chars (público, aparece en logs)
secret:  32 chars (secreto real, hasheado con Argon2id)
```

Ejemplo: `sk_live_aB3xY9zK_qR7vN2pT8mE4wK6hJ1cV0sZ9bF2dL5gX`

### Hash: Argon2id, ni SHA-256 ni bcrypt

Parámetros de la recomendación de OWASP:

- `memoryCost: 65536` KiB (64 MiB)
- `timeCost: 3` iteraciones
- `parallelism: 4` carriles
- `hashLength: 32` bytes
- `saltLength: 16` bytes (de un CSPRNG)

La verificación es de tiempo constante por cómo está construido Argon2id.

### Scopes jerárquicos, al estilo de OAuth

```
*                                super admin
admin:* / admin:read / admin:write
data:* / data:read / data:write / data:create / data:delete
users:* / users:read / users:write
functions:* / functions:invoke / functions:deploy
files:* / files:read / files:write / files:delete
push:* / push:send
analytics:read
webhooks:* / webhooks:read / webhooks:write
```

Valores por defecto según el prefijo:

- `sk_` (servidor): CRUD, usuarios, archivos, funciones, push y analítica.
- `pk_` (publicable): solo lectura.
- `rk_` (restringida): un scope configurable (por defecto `analytics:read`).

### Rotación con periodo de gracia

`rotate(id)` genera una key nueva que hereda los scopes y los metadatos, y marca la anterior con
`rotationExpiresAt` (24 h por defecto). Durante el periodo de gracia funcionan las dos; después, solo la nueva.
Así se rota sin cortar el servicio: se despliega la key nueva, se comprueba que funciona y la vieja deja de valer
sola.

### Registro de auditoría (formato ECS)

Cada evento relevante se escribe en `./logs/api-key-audit.jsonl` en formato Elastic Common Schema, con estos
campos:

- `@timestamp`, `log.level`, `event.category`, `event.action`
- `key.id`, `key.prefix`, `key.env`, `key.app_id`, `key.name`, `key.scopes`
- `client.ip` (resuelta del socket, no de `X-Forwarded-For`)
- `actor.id` (quién creó o revocó)
- `reason` (motivo del rechazo o de la revocación)

**Nunca se registra la key en claro ni su hash.**

### Límite de peticiones por key (ventana deslizante)

Cada key tiene un `requestsPerMinute` configurable. Por defecto: `sk=1000`, `pk=6000`, `rk=60`. La implementación
es una ventana deslizante en memoria; para varios nodos, la planificación era Redis con `ZADD`/`ZRANGEBYSCORE`
(fase 1.G).

### Persistencia

- **Desarrollo o un solo nodo:** `InMemoryStore` (sobre un `Map`).
- **Producción con varios nodos:** `MongoDBStore`, planificado para la fase 1.G con change streams para propagar
  las revocaciones en menos de un segundo.

### Integración en el pipeline

`pipeline.extractContext`, en `src/core/pipeline.ts`, pasó a aceptar un objeto de opciones:

```ts
extractContext({
  configMasterKey, // legacy master key (fallback)
  publicKeyStr, // RSA public key para JWT Zen-Internal-Token
  trustedProxies, // lista de IPs de proxies (H-02)
  apiKeyManager, // nuevo: manager de API keys
  rateLimiter, // nuevo: PerKeyRateLimiter (sliding window)
  audit, // bool, default true
});
```

**Orden de autenticación en cada petición:**

1. **JWT `Zen-Internal-Token`** (firma RSA y claims): `masterKey = true`.
2. **API key** (`Bearer`, `X-API-Key`, `Zen-Api-Key` o `X-Parse-REST-API-Key`):
   `ctx.apiKey = { id, prefix, env, appId, name, scopes, rateLimit }`. No cuenta como master key.
3. **Master key estática** (solo desde localhost): comparación SHA-256 en tiempo constante.

**Cambios en `ZenithRequestContext`:**

- `masterKey?: boolean`: antes era `string`; ahora es un indicador. El valor de la key no se guarda nunca en el
  contexto, para que no acabe en un log serializado.
- `apiKey?: { id, prefix, env, appId, name, scopes, rateLimit }` (nuevo).
- `apiKeyRejected?: string` (nuevo): el motivo del fallo si vino una master key.

**`ServerTrait` (`src/core/server.trait.ts`):**

- Crea `ApiKeyManager(new InMemoryStore())` y `PerKeyRateLimiter()`.
- Llama a `bootstrapApiKey()` en `getHandler()`: la primera vez que arranca en desarrollo se crea una `sk_live`
  con scope `*` y se imprime en stdout con un aviso bien visible.
- Pasa el manager al pipeline con `extractContext({...apiKeyManager, rateLimiter})`.

Con la integración, `masterKey` ya no lleva el valor de la key, solo el resultado de la validación, y el campo
heredado `apiKey` (la cabecera en crudo) salió del contexto. Las dos cosas evitan una exposición de información
(CWE-200) si el contexto se serializa a un log.

### Migración desde la master key

El sistema viejo (master key estática y compatibilidad con Parse Server) se mantiene **durante la transición**.
`pipeline.extractContext` prueba primero la API key (`Authorization: Bearer` o `X-API-Key`) y solo recurre a la
master key si la petición viene de localhost y trae `X-Parse-Master-Key`. Cuando todas las apps internas estén
migradas, el recurso a la master key desaparece (fase 2).

## Opciones consideradas

| Opción                                                 | A favor                                                              | En contra                                                                                                              |
| ------------------------------------------------------ | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| API keys al estilo de Stripe con Argon2id (la elegida) | Scopes, rotación sin corte, secreto que no se recupera de un volcado | Coste de CPU de Argon2id en cada verificación                                                                          |
| Master key estática con scopes                         | Cambio pequeño                                                       | No resuelve la rotación ni el almacenamiento del secreto                                                               |
| OAuth2 con JWT                                         | Estándar conocido                                                    | Demasiada operación (servidor de autorización, refresh tokens) para máquina a máquina; un JWT no se revoca al instante |
| mTLS para los clientes                                 | Autenticación fuerte                                                 | Exige una PKI por cliente; no sirve para apps móviles o web                                                            |
| Keys al estilo de AWS (`AKIA…`)                        | Formato reconocible                                                  | Sin scopes estándar ni rotación incluida                                                                               |
| bcrypt                                                 | Muy usado                                                            | Más antiguo que Argon2id y más expuesto a ataques con GPU si hay presupuesto                                           |

## Consecuencias

A favor:

- Scopes por key: un panel público puede llevar una `pk_` con solo `data:read` y no puede borrar nada.
- Rotación sin corte de servicio.
- Con Argon2id, un volcado de la base de datos no permite probar keys sin conexión.
- Registro de auditoría por uso, para ver anomalías (una IP desconocida, un volumen raro).
- Límite por key: una key comprometida no agota la cuota global.
- El formato se reconoce solo: `sk_live_*` se distingue de un secreto genérico en un log, una variable de entorno
  o un panel.
- `masterKey` como indicador en el contexto evita filtrar el valor real si el contexto se serializa.
- El orden de autenticación es claro: la API key gana a la master key y el JWT interno gana a las dos.

En contra:

- **Coste de CPU.** Argon2id con 64 MiB y 3 iteraciones pone una verificación cara en el camino crítico. Lo
  atenúa una caché en memoria de las verificaciones correctas durante 60 s (una caché en Redis quedó para la fase
  1.G).
- **Puesta en marcha.** El operador tiene que crear una key con `zenith api-keys create` tras desplegar. Lo
  atenúa el arranque: en el primer inicio, si no hay keys, se crea una `sk_live` llamada «bootstrap» y se imprime
  en stdout con un aviso.
- **Persistencia.** Cuando lo decidí, `MongoDBStore` no existía y reiniciar el backend borraba todas las keys; no
  era para producción hasta la fase 1.G. Hoy `MongoDBStore` está en `src/security/api-keys/store.ts`.
- **La master key sigue funcionando** por compatibilidad con Parse Server. Es deliberado durante la transición,
  pero es un riesgo que queda; su retirada estaba prevista para la fase 2.

Operación:

- Arranque: en el primer inicio sin keys se crea una `sk_live` con todos los scopes y se imprime una sola vez. Hay
  que copiarla en ese momento al gestor de secretos.
- No hay copia de seguridad de las keys: el secreto se muestra una sola vez y guardarlo es cosa del operador (en
  AWS Secrets Manager, HashiCorp Vault, GCP Secret Manager o similar).
- Rotación recomendada: cada 90 días las `sk_live_*`; cada 365 días las `sk_test_*`, `pk_*` y `rk_*`.

## Verificación

Comprobé en `src/security/api-keys/` los parámetros de Argon2id (`manager.ts`), los límites por defecto
`sk=1000`, `pk=6000`, `rk=60` (`scopes.ts`), la rotación con `rotationExpiresAt`, el archivo
`./logs/api-key-audit.jsonl` en formato ECS (`audit.ts`) y que existen `InMemoryStore` y `MongoDBStore`
(`store.ts`).

## Lo que no he comprobado

- Cuánto tarda una verificación con Argon2id con estos parámetros: el ADR original hablaba de unos 200 ms, sin
  medición que lo respalde.
- La caché de 60 s de verificaciones correctas, ni si `MongoDBStore` usa change streams para propagar las
  revocaciones.
- El orden de autenticación y los campos de `ZenithRequestContext` tal como quedaron después de
  [ADR-016](./16-shared-crypto-and-single-api-keys.md), que unificó los sistemas de API keys.

## Referencias

- `zenith-backend/src/security/api-keys/` (`manager.ts`, `scopes.ts`, `store.ts`, `audit.ts`, `bootstrap.ts`)
- `zenith-backend/src/core/pipeline.ts` y `src/core/server.trait.ts`
- [ADR-015](./15-api-key-access-policy.md) y [ADR-016](./16-shared-crypto-and-single-api-keys.md)
- Documentación de las API keys de Stripe
- OWASP Password Storage Cheat Sheet (parámetros de Argon2id)
- RFC 9106 (Argon2)
- NIST SP 800-63B (Digital Identity Guidelines, niveles de garantía del autenticador)
- PCI-DSS v4.0, requisito 8.2.1 (autenticación fuerte)
- SOC 2 CC6.1 (controles de acceso lógico)
