---
description: "Una API key con scope keys:manage gestiona las keys de la app sin la master key, solo las que crea y siempre más estrechas que ella."
tipo: adr
estado: propuesta
fecha: 2026-12-09
---

# ADR-024 — API keys que gestionan keys (`keys:manage`)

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
  defecto, la suya). Rotar una de sus keys tampoco pasa de su caducidad.
- `createdBy: manager:<id>`. Revocar la key gestora revoca lo que creó, también lo que crearon las keys de las que
  viene por rotación (`metadata.rotatedFrom`).
- 100 keys activas como máximo.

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
  rota a sí misma y que revocarla revoca lo que creó.
- **`zenith-cli/tests/cli.test.ts`:** `--api-key` y `ZENITH_API_KEY`, sin mandar nunca las dos credenciales.

## Lo que no he comprobado

- Una key gestora contra MongoDB de punta a punta: `tests/integration/api-keys-http.test.ts` pasa con este cambio
  (la key `*` sigue sin gestionar keys), pero no tiene un caso de `keys:manage`. La revocación en cascada recorre
  `listByApp`, una consulta por app; con miles de keys en una app no he medido su coste.

## Referencias

- `zenith-backend/src/security/api-keys/routes.ts`, `policy.ts`, `manager.ts`, `scopes.ts`, `audit.ts`
- `zenith-cli/commands/api-keys.ts`, `zenith-cli/commands/_utils.ts`
- [ADR-015](./15-api-key-access-policy.md), [ADR-021](./21-master-key-off-in-production.md)
