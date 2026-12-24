---
description: "Webhooks salientes con Standard Webhooks para avisar a otros sistemas, y Cloud Code Hooks de Parse Server para que una URL externa resuelva funciones y triggers."
tipo: guia
---

# Webhooks y hooks

Un webhook avisa a otro sistema de algo que ya pasó, como una tarea creada; un Cloud Code Hook deja que una URL
externa conteste durante la petición, como si fuera Cloud Code. Los dos se gestionan solo con la master key.

|          | Webhooks (`/zen/webhooks`)          | Cloud Code Hooks (`/hooks`)                        |
| -------- | ----------------------------------- | -------------------------------------------------- |
| Para qué | Avisar de eventos: `Todo.created`…  | Resolver una función o un trigger fuera            |
| Cuándo   | Después, asíncrono y con reintentos | Durante la petición, síncrono                      |
| Formato  | Standard Webhooks 1.0               | El de Parse Server, más la firma Standard Webhooks |
| Pieza    | `webhooks`                          | `cloudHooks`                                       |

El código que corre dentro de tu servidor está en [Cloud Code](./07-cloud-code.md).

## Webhooks

### Crear un endpoint

```bash
zen webhook create --url https://api.example.com/zenith --events "Todo.*,CRM.dealUpdated" --name crm
# ⚠️  Secret (solo visible ahora): whsec_…
zen webhook verify <id>
```

Guarda el secreto `whsec_…` en el receptor: solo se muestra al crearlo. Un endpoint nuevo no recibe nada hasta que
pasa `zen webhook verify`.

| Comando                                                 | Qué hace                                     |
| ------------------------------------------------------- | -------------------------------------------- |
| `zen webhook messages <id>`                             | El estado de cada mensaje                    |
| `zen webhook attempts <id> <messageId>`                 | Los intentos de un mensaje                   |
| `zen webhook redeliver <id> <messageId>`                | Volver a mandar un mensaje                   |
| `zen webhook recover <id> --since 2026-11-10T00:00:00Z` | Volver a mandar los fallidos desde una fecha |
| `zen webhook rotate-secret <id> --grace-hours 24`       | Cambiar el secreto, con un periodo de gracia |

La lista completa está en [El comando zen](./19-cli-zen.md).

### Eventos

Un endpoint recibe los eventos que encajan con su lista: el nombre exacto, `Prefijo.*` o `*`.

| Quién lo emite           | Eventos                                                                                                                                                                                                 |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/classes`               | `<Clase>.created`, `<Clase>.updated`, `<Clase>.deleted` (`Todo.created`…)                                                                                                                               |
| CRM                      | `CRM.contactCreated`, `CRM.contactUpdated`, `CRM.contactDeleted`, `CRM.leadCreated`, `CRM.leadUpdated`, `CRM.leadDeleted`, `CRM.leadConverted`, `CRM.dealCreated`, `CRM.dealUpdated`, `CRM.dealDeleted` |
| CMS                      | `CmsEntry.published`, `CmsEntry.unpublished`, `CmsType.updated` ([CMS](./25-cms.md#eventos))                                                                                                            |
| Sincronización de correo | `CRM.emailReceived`                                                                                                                                                                                     |

No hay un evento propio para un trato ganado: cambiar la etapa de un trato emite `CRM.dealUpdated`.

### Recibirlos

Usa la biblioteca oficial de Standard Webhooks (`npm i standardwebhooks`; existe también para Go, Python, Ruby, PHP,
Java, C#, Rust y Elixir). Este receptor con Express verifica la firma y contesta la verificación del endpoint:

```ts
import { createHmac } from "node:crypto";
import express from "express";
import { Webhook } from "standardwebhooks";

const secret = process.env.ZENITH_WEBHOOK_SECRET!; // whsec_…
const wh = new Webhook(secret);
const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
const verificationKey = createHmac("sha256", key).update("wev-v1").digest();

const app = express();
app.post("/zenith", express.raw({ type: "application/json" }), (req, res) => {
  const event = wh.verify(req.body, req.headers); // lanza si la firma o la hora no valen
  const challenge = req.get("webhook-challenge");
  if (challenge) {
    // Verificación del endpoint (zen webhook verify): no es una entrega.
    const answer = createHmac("sha256", verificationKey).update(challenge).digest("base64");
    res.set("webhook-challenge-response", `v1,${answer}`).sendStatus(204);
    return;
  }
  // Deduplica por req.headers["webhook-id"]: no cambia entre reintentos.
  res.sendStatus(204);
});
```

- **Verificación del endpoint.** `zen webhook verify` manda una petición firmada con la cabecera
  `webhook-challenge`. El receptor responde 2xx con `webhook-challenge-response: v1,base64(HMAC(HMAC(clave,
  "wev-v1"), desafío))`, donde `clave` son los bytes del secreto. Así lo define la extensión `endpoint-verification`
  de Standard Webhooks. Cambiar la URL del endpoint lo devuelve a «sin verificar».
- **Responde rápido:** 2xx en menos de 15 s, y haz el trabajo después.
- **Para retirar un endpoint**, responde 410 Gone: se desactiva al momento.
- **Para frenar las entregas**, responde 429, 502, 503 o 504 con `retry-after` (segundos o fecha). El siguiente
  intento espera al menos hasta esa hora, con un tope de 24 h; nunca se adelanta respecto al calendario.

### Reintentos

| Qué                  | Cómo                                                                                         |
| -------------------- | -------------------------------------------------------------------------------------------- |
| Calendario           | Un intento y nueve reintentos: 5 s, 5 min, 30 min, 2 h, 5 h, 10 h, 14 h, 20 h y 24 h (±10 %) |
| Fallo                | Cualquier respuesta que no sea 2xx, también una redirección (no se siguen)                   |
| Mensaje agotado      | Queda `failed`; `redeliver` o `recover` lo vuelven a mandar                                  |
| Endpoint desactivado | Tras 5 mensajes agotados seguidos, o con un 410; se emite `webhook.endpoint.disabled`        |

En total, unas 75 horas. Los mensajes viven en la base de datos: sobreviven a un reinicio, y varias instancias se
reparten las entregas sin duplicarlas.

### En producción

| Variable                          | Para qué                                                                                                                      |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `WEBHOOK_SECRETS_KEY`             | Cifra los secretos de los endpoints en la base; igual en todas las réplicas                                                   |
| `ZENITH_WEBHOOKS_ALLOW_HOSTS`     | Destinos internos de webhooks y hooks, separados por comas, con las reglas de `ZENITH_EGRESS_ALLOW_HOSTS`; vale en producción |
| `ZENITH_WEBHOOKS_ALLOW_PRIVATE=1` | Solo para desarrollo: permite `http` y cualquier destino privado como `localhost`; en producción se ignora con un aviso       |
| `ZENITH_WEBHOOKS_VERIFY=0`        | Los endpoints nuevos empiezan activos, sin pasar la verificación                                                              |

En producción, sin `WEBHOOK_SECRETS_KEY`, crear un endpoint o rotar su secreto responde 500 (código 143) y no guarda
nada: los secretos nunca se guardan en claro. El arranque lo avisa. En desarrollo se guardan en claro, con un aviso.
Los endpoints que ya existían siguen entregando.

El log nunca muestra la URL completa de un endpoint: quita el usuario, la contraseña, la query y el fragmento, que
pueden llevar un token.

Las entregas solo van a `https`, a hosts cuyas direcciones son todas públicas (nada de loopback, redes privadas,
link-local ni metadatos de nube), sin seguir redirecciones y con 15 s por intento. Es la protección contra SSRF:
que alguien use tu servidor para llegar a tu red interna.

:::caution

Entre comprobar la dirección y conectar, el DNS puede cambiar (DNS rebinding). Para cerrarlo del todo, saca las
entregas por un proxy de salida que filtre destinos, como smokescreen, y publica sus IP para que los receptores las
admitan.

:::

## Cloud Code Hooks

Un Cloud Code Hook registra una URL externa como función o como trigger, con el formato de Parse Server.

```bash
H=(-H "X-Parse-Application-Id: miapp" -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" -H "content-type: application/json")
curl -X POST "${H[@]}" -d '{"functionName":"score","url":"https://hooks.example.com/score"}' \
  http://localhost:1409/hooks/functions
curl -X POST "${H[@]}" -d '{"className":"Todo","triggerName":"beforeSave","url":"https://hooks.example.com/todo"}' \
  http://localhost:1409/hooks/triggers
curl -X PUT "${H[@]}" -d '{"__op":"Delete"}' http://localhost:1409/hooks/functions/score
```

**El receptor:**

- recibe un `POST` con `{ functionName, params, master, user, … }` o con `{ triggerName, object, original, … }`;
- responde `{ "success": … }` o `{ "error": { "code": 141, "error": "…" } }`;
- en `beforeSave`, un objeto en `success` sustituye al que se iba a guardar.

**Triggers que admite:** `beforeSave`, `afterSave`, `beforeDelete`, `afterDelete`, `beforeFind` y `afterFind`.

Una función registrada en `/hooks/functions` no tiene validador, así que solo la llama la master key, igual que una
de `Zen.Cloud.define` sin validador. Si la misma función existe en Cloud Code, el hook la sustituye hasta que lo
borras.

| Variable                                          | Para qué                                                                |
| ------------------------------------------------- | ----------------------------------------------------------------------- |
| `PARSE_SERVER_WEBHOOK_KEY` o `ZENITH_WEBHOOK_KEY` | Se envía en `X-Parse-Webhook-Key`, como en Parse Server                 |
| `ZENITH_HOOKS_SECRET` (`whsec_…`)                 | Firma cada llamada con Standard Webhooks; el receptor la verifica igual |

Los hooks usan la misma política de salida que los webhooks: `ZENITH_WEBHOOKS_ALLOW_HOSTS` para un receptor interno,
también en producción, y `ZENITH_WEBHOOKS_ALLOW_PRIVATE=1` solo en desarrollo.

:::note[Diferente de Parse]

El cuerpo no lleva credenciales ni las cabeceras del cliente, las llamadas tienen tiempo límite y protección SSRF, y
un hook `after*` que falla no deshace la operación.

:::

## Apagarlos

Las dos piezas se apagan en caliente con `/zen/features` ([Piezas](./10-piezas.md)). Mientras `webhooks` está
apagada, no se entrega nada.

## Relacionado

- [ADR-017](../investigations/adr/17-webhooks-hooks-event-bus.md): por qué hay dos mecanismos y cómo se reparten.
- [El comando zen](./19-cli-zen.md): `zen webhook`.
- Código: `zenith-backend/src/traits/webhooks/` y `zenith-backend/src/traits/cloud/hooks.trait.ts`.
