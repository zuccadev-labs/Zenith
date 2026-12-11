---
description: "Una API key con scope keys:manage gestiona las keys de la app sin la master key, solo las que crea y siempre más estrechas que ella."
tipo: adr
estado: aceptada
fecha: 2026-12-11
---

# ADR-024 — API keys que gestionan keys (`keys:manage`)

Propuesta el 2026-12-09 y aceptada el 2026-12-11. Salió en Zenith 0.3.6.

## Contexto

[ADR-015](./15-api-key-access-policy.md) decidió que solo la master key gestiona keys: «una key robada no puede
crear otra ni revivirse». [ADR-021](./21-master-key-off-in-production.md) apagó la master key por HTTP en
producción. Juntas dejan una sola forma de crear, rotar o revocar keys en producción: entrar en la máquina del
servidor. `zen api-keys` desde un portátil o desde un pipeline de despliegue no puede.

Lo que ADR-015 protege es que una key robada no se haga permanente ni se multiplique sin límite. Eso es lo que no
puedo debilitar.

## Decisión

Un scope nuevo, `keys:manage` (y `keys:*`), abre `/zen/api-keys` a una API key. La master key sigue igual.

### La key que gestiona tiene las reglas de una key `*`

- Solo `sk_`, con `allowedIps` que no sea `0.0.0.0/0` ni `::/0`, y caduca en 90 días como máximo (`checkKeyPolicy`).
- Una guardada sin lista no autentica (`policy_missing`), igual que una `*`.
- Una key de un cliente (`tenantId`) nunca la tiene: sus administradores usan `tenant:admin`.
- **Hay que nombrarla.** `*` no la incluye: una key `*` robada sigue sin poder crear keys, como decía ADR-015.

### Lo que crea es más estrecho y muere con ella

- Scopes dentro de los suyos, y nunca `*`, `keys:*` ni `keys:manage`: la delegación se queda en un nivel.
- Sin `tenantId`. Las keys de un cliente pasan por `/t/:tenantId/keys` o `Zen.Keys`, con el `keyPolicy` de las
  micro-apps y el tope de licencias.
- `allowedIps` dentro de la suya (por defecto, la suya); límite por minuto no mayor; caducidad no posterior (por
  defecto, la suya). Rotar una de sus keys tampoco pasa de su caducidad, ni la key nueva ni el periodo de gracia de
  la vieja. Si la gestora está en su propia gracia de rotación, su fin cuenta como su caducidad.
- Su `metadata` va bajo `metadata.minted`; ningún cliente escribe `rotatedFrom`, que es del servidor.
- `createdBy: manager:<id>`. Revocar la key gestora revoca lo que creó, también lo que crearon las keys de las que
  viene por rotación. Un eslabón de esa cadena cuenta solo si el registro anterior lo confirma (`rotatedFrom` del
  registro, que escribe el servidor), así que un `metadata.rotatedFrom` falso no arrastra las keys de otra.
- 100 keys activas como máximo. Se vuelve a contar después de crear: si altas simultáneas pasan del tope, la que
  sobra se revoca.

### Revocar es definitivo

Una revisión de seguridad del 2026-12-09 encontró que `verify()` daba por buena una key revocada mientras durara su
gracia de rotación, sin mirar su caducidad ni su lista de IP. Con `keys:manage` eso se podía explotar: crear una
key, rotarla con 720 h de gracia y revocarla dejaba la vieja usable 30 días desde cualquier IP. Ahora una key
revocada no vale nunca, `revoke` borra `rotationExpiresAt`, la gracia solo cuenta en la key vieja de una rotación y
pasa por todas las comprobaciones.

### Scopes con nombre conocido

`hasScope` solo trata como jerárquicos `jobs:invoke` y, desde los scopes por función (2026-12), `functions:invoke` (que cubre
`functions:invoke:<nombre>` y `functions:invoke:<prefijo>*`). Al crear una key, por cualquier camino, un scope que
no está en `KNOWN_SCOPES` ni es `jobs:invoke:<job>` o `functions:invoke:<patrón>` responde 142. Antes no se validaban los nombres: una key creada con la
master key puede tener scopes sueltos (`data`), que no cubrían nada y siguen sin cubrir nada.

### Solo ve y toca lo suyo

- Lista sus keys y a sí misma. Revoca las suyas o a sí misma; rota solo las suyas, nunca a sí misma (se alargaría
  la vida). Cualquier otra responde 404, como si no existiera.
- Cada alta, revocación y rotación queda en la auditoría con `actor.id: key:<id>`; cada rechazo, como
  `key.manage_denied` con el motivo.

### Acceso de la ruta

`/zen/api-keys` pasa de `master` a `user` con `scope: keys:manage`, para que el router deje llegar la key. El
handler decide quién gestiona: la master key, o una key que nombra `keys:manage`. Una sesión de usuario sin key
responde 403.

## Opciones consideradas

- **Dejarlo como está y entrar en la máquina.** Seguro, pero obliga a abrir SSH a quien despliega, que es un acceso
  más amplio que gestionar keys.
- **Que `*` gestione keys.** Lo descarté: una key `*` robada se haría permanente con una sola llamada.
- **Una key gestora sin límites sobre lo que crea.** Lo descarté: sus keys sobrevivirían a su revocación.

## Consecuencias

- Lo que ADR-015 garantizaba sigue valiendo: una key robada no se hace permanente. Lo que crea caduca antes que ella
  y se revoca con ella. Sí puede crear keys más estrechas mientras vive; por eso exige lista de IP y 90 días.
- `zen` manda una API key con `--api-key` (o `ZENITH_API_KEY`); sin él, la master key, como antes.
- Si una key gestora se rota, sus keys siguen colgando de la vieja: revocar la nueva las revoca también, pero
  revocar solo la vieja durante la gracia no toca las de la nueva.

## Verificación

- **`tests/unit/tenant-access.test.ts`:** la política de `keys:manage`, `policy_missing`, los rechazos (`*` sola,
  otro scope, sesión, anónimo), cada límite de lo que crea con su línea de auditoría, que solo ve lo suyo, que no se
  rota a sí misma, que revocarla revoca lo que creó, el ataque de la revisión (crear, rotar con 720 h, revocar), la
  revocación definitiva, los scopes desconocidos, `metadata.minted`, la cascada falsa y el tope con altas
  simultáneas.
- **`zenith-cli/tests/cli.test.ts`:** `--api-key` y `ZENITH_API_KEY`, sin mandar nunca las dos credenciales.
- **`tests/integration/api-keys-mint-cap.test.ts`:** contra MongoDB, una key gestora con 99 keys y doce altas a la
  vez: nunca quedan más de 100 activas, cada alta que responde 201 sigue activa y las rechazadas no dejan key activa.
- **`tests/integration/api-key-store-unset.test.ts`:** contra MongoDB, revocar una key en su gracia de rotación quita
  `rotationExpiresAt` del documento (`$unset`), no lo deja en `null`, y conserva los demás campos.

## Lo que no he comprobado

- Una key gestora de punta a punta con su revocación en cascada contra MongoDB: la cascada recorre `listByApp`, una
  consulta por app; con miles de keys en una app no he medido su coste.
- El tope de 100 con altas simultáneas desde varias réplicas: la prueba contra MongoDB usa una sola instancia del
  motor. El recuento posterior es el mismo entre réplicas, pero si varias se pasan a la vez pueden revocar todas la
  suya (se queda por debajo del tope, nunca por encima).

## Referencias

- `zenith-backend/src/security/api-keys/routes.ts`, `policy.ts`, `manager.ts`, `scopes.ts`, `audit.ts`
- `zenith-cli/commands/api-keys.ts`, `zenith-cli/commands/_utils.ts`
- [ADR-015](./15-api-key-access-policy.md), [ADR-021](./21-master-key-off-in-production.md)
