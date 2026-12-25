---
title: "CRM (API)"
sidebar_label: "CRM"
description: "Contactos, leads, deals y el resumen del pipeline."
tipo: referencia
sidebar_position: 27
generado: zen generate docs
---

# CRM

Contactos, leads, deals y el resumen del pipeline.

| Operación                                                          | Ruta                                   | Acceso  |
| ------------------------------------------------------------------ | -------------------------------------- | ------- |
| [Lista los contactos](#get-zen-crm-contacts)                       | `GET /zen/crm/contacts`                | Usuario |
| [Crea un contacto](#post-zen-crm-contacts)                         | `POST /zen/crm/contacts`               | Usuario |
| [Lee un contacto](#get-zen-crm-contacts-objectid)                  | `GET /zen/crm/contacts/{objectId}`     | Usuario |
| [Actualiza un contacto](#put-zen-crm-contacts-objectid)            | `PUT /zen/crm/contacts/{objectId}`     | Usuario |
| [Borra un contacto](#delete-zen-crm-contacts-objectid)             | `DELETE /zen/crm/contacts/{objectId}`  | Usuario |
| [Lista los deals](#get-zen-crm-deals)                              | `GET /zen/crm/deals`                   | Usuario |
| [Crea un deal](#post-zen-crm-deals)                                | `POST /zen/crm/deals`                  | Usuario |
| [Lee un deal](#get-zen-crm-deals-objectid)                         | `GET /zen/crm/deals/{objectId}`        | Usuario |
| [Actualiza un deal](#put-zen-crm-deals-objectid)                   | `PUT /zen/crm/deals/{objectId}`        | Usuario |
| [Borra un deal](#delete-zen-crm-deals-objectid)                    | `DELETE /zen/crm/deals/{objectId}`     | Usuario |
| [Lista los leads](#get-zen-crm-leads)                              | `GET /zen/crm/leads`                   | Usuario |
| [Crea un lead](#post-zen-crm-leads)                                | `POST /zen/crm/leads`                  | Usuario |
| [Convierte un lead en un deal](#post-zen-crm-leads-leadid-convert) | `POST /zen/crm/leads/{leadId}/convert` | Usuario |
| [Califica un lead](#post-zen-crm-leads-leadid-qualify)             | `POST /zen/crm/leads/{leadId}/qualify` | Usuario |
| [Lee un lead](#get-zen-crm-leads-objectid)                         | `GET /zen/crm/leads/{objectId}`        | Usuario |
| [Actualiza un lead](#put-zen-crm-leads-objectid)                   | `PUT /zen/crm/leads/{objectId}`        | Usuario |
| [Borra un lead](#delete-zen-crm-leads-objectid)                    | `DELETE /zen/crm/leads/{objectId}`     | Usuario |
| [Resumen del pipeline](#get-zen-crm-pipeline-summary)              | `GET /zen/crm/pipeline/summary`        | Usuario |

## Lista los contactos {#get-zen-crm-contacts}

`GET /zen/crm/contacts`

**Acceso:** usuario con sesión.

Los que el usuario puede leer. Soporta: limit, skip, order, where (JSON), count=1.

**Parámetros**

| Nombre  | En       | Tipo      | Requerido | Descripción         |
| ------- | -------- | --------- | --------- | ------------------- |
| `limit` | consulta | `integer` | No        | Por defecto: `100`. |
| `skip`  | consulta | `integer` | No        | Por defecto: `0`.   |
| `order` | consulta | `string`  | No        |                     |
| `where` | consulta | `string`  | No        | JSON de filtros     |
| `count` | consulta | `"1"`     | No        |                     |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].name`, `results[].email`, `results[].phone`, `results[].company`, `results[].title`, `results[].tags`, `results[].source`, `results[].score`, `results[].notes`, `results[].owner`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/crm/contacts" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea un contacto {#post-zen-crm-contacts}

`POST /zen/crm/contacts`

**Acceso:** usuario con sesión.

**Cuerpo** (`application/json`)

| Nombre        | Tipo             | Requerido |
| ------------- | ---------------- | --------- |
| `name`        | `string`         | Sí        |
| `email`       | `string`         | Sí        |
| `phone`       | `string`         | No        |
| `company`     | `string`         | No        |
| `title`       | `string`         | No        |
| `tags`        | `string[]`       | No        |
| `source`      | `string`         | No        |
| `notes`       | `string`         | No        |
| `workspaceId` | `string \| null` | No        |
| `ACL`         | `object`         | No        |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `name`, `email`, `phone`, `company`, `title`, `tags`, `source`, `score`, `notes`, `owner`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/crm/contacts" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>","email":"<email>"}'
```

## Lee un contacto {#get-zen-crm-contacts-objectid}

`GET /zen/crm/contacts/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `objectId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `email`, `phone`, `company`, `title`, `tags`, `source`, `score`, `notes`, `owner`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/crm/contacts/<objectId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Actualiza un contacto {#put-zen-crm-contacts-objectid}

`PUT /zen/crm/contacts/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `objectId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre        | Tipo             | Requerido |
| ------------- | ---------------- | --------- |
| `name`        | `string`         | Sí        |
| `email`       | `string`         | Sí        |
| `phone`       | `string`         | No        |
| `company`     | `string`         | No        |
| `title`       | `string`         | No        |
| `tags`        | `string[]`       | No        |
| `source`      | `string`         | No        |
| `notes`       | `string`         | No        |
| `workspaceId` | `string \| null` | No        |
| `ACL`         | `object`         | No        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `email`, `phone`, `company`, `title`, `tags`, `source`, `score`, `notes`, `owner`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/zen/crm/contacts/<objectId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>","email":"<email>"}'
```

## Borra un contacto {#delete-zen-crm-contacts-objectid}

`DELETE /zen/crm/contacts/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `objectId` | ruta | `string` | Sí        |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/zen/crm/contacts/<objectId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista los deals {#get-zen-crm-deals}

`GET /zen/crm/deals`

**Acceso:** usuario con sesión.

Los que el usuario puede leer. Soporta: limit, skip, order, where (JSON), count=1.

**Parámetros**

| Nombre  | En       | Tipo      | Requerido | Descripción         |
| ------- | -------- | --------- | --------- | ------------------- |
| `limit` | consulta | `integer` | No        | Por defecto: `100`. |
| `skip`  | consulta | `integer` | No        | Por defecto: `0`.   |
| `order` | consulta | `string`  | No        |                     |
| `where` | consulta | `string`  | No        | JSON de filtros     |
| `count` | consulta | `"1"`     | No        |                     |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].title`, `results[].contacts`, `results[].owner`, `results[].pipeline`, `results[].stage`, `results[].amount`, `results[].currency`, `results[].closeDate`, `results[].wonAt`, `results[].lostAt`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/crm/deals" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea un deal {#post-zen-crm-deals}

`POST /zen/crm/deals`

**Acceso:** usuario con sesión.

**Cuerpo** (`application/json`)

| Nombre        | Tipo                 | Requerido |
| ------------- | -------------------- | --------- |
| `title`       | `string`             | Sí        |
| `stage`       | `string`             | Sí        |
| `pipeline`    | `string`             | No        |
| `amount`      | `number`             | No        |
| `currency`    | `string`             | No        |
| `closeDate`   | `string (date-time)` | No        |
| `workspaceId` | `string \| null`     | No        |
| `ACL`         | `object`             | No        |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `title`, `contacts`, `owner`, `pipeline`, `stage`, `amount`, `currency`, `closeDate`, `wonAt`, `lostAt`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/crm/deals" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"title":"<title>","stage":"<stage>"}'
```

## Lee un deal {#get-zen-crm-deals-objectid}

`GET /zen/crm/deals/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `objectId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `title`, `contacts`, `owner`, `pipeline`, `stage`, `amount`, `currency`, `closeDate`, `wonAt`, `lostAt`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/crm/deals/<objectId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Actualiza un deal {#put-zen-crm-deals-objectid}

`PUT /zen/crm/deals/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `objectId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre        | Tipo                 | Requerido |
| ------------- | -------------------- | --------- |
| `title`       | `string`             | Sí        |
| `stage`       | `string`             | Sí        |
| `pipeline`    | `string`             | No        |
| `amount`      | `number`             | No        |
| `currency`    | `string`             | No        |
| `closeDate`   | `string (date-time)` | No        |
| `workspaceId` | `string \| null`     | No        |
| `ACL`         | `object`             | No        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `title`, `contacts`, `owner`, `pipeline`, `stage`, `amount`, `currency`, `closeDate`, `wonAt`, `lostAt`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/zen/crm/deals/<objectId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"title":"<title>","stage":"<stage>"}'
```

## Borra un deal {#delete-zen-crm-deals-objectid}

`DELETE /zen/crm/deals/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `objectId` | ruta | `string` | Sí        |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/zen/crm/deals/<objectId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista los leads {#get-zen-crm-leads}

`GET /zen/crm/leads`

**Acceso:** usuario con sesión.

Los que el usuario puede leer. Soporta: limit, skip, order, where (JSON), count=1.

**Parámetros**

| Nombre  | En       | Tipo      | Requerido | Descripción         |
| ------- | -------- | --------- | --------- | ------------------- |
| `limit` | consulta | `integer` | No        | Por defecto: `100`. |
| `skip`  | consulta | `integer` | No        | Por defecto: `0`.   |
| `order` | consulta | `string`  | No        |                     |
| `where` | consulta | `string`  | No        | JSON de filtros     |
| `count` | consulta | `"1"`     | No        |                     |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].contact`, `results[].owner`, `results[].stage`, `results[].value`, `results[].currency`, `results[].probability`, `results[].closeDate`, `results[].lostReason`, `results[].score`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/crm/leads" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea un lead {#post-zen-crm-leads}

`POST /zen/crm/leads`

**Acceso:** usuario con sesión.

**Cuerpo** (`application/json`)

| Nombre        | Tipo                 | Requerido |
| ------------- | -------------------- | --------- |
| `contactId`   | `string`             | Sí        |
| `stage`       | `string`             | No        |
| `value`       | `number`             | No        |
| `currency`    | `string`             | No        |
| `probability` | `number`             | No        |
| `closeDate`   | `string (date-time)` | No        |
| `lostReason`  | `string`             | No        |
| `workspaceId` | `string \| null`     | No        |
| `ACL`         | `object`             | No        |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `contact`, `owner`, `stage`, `value`, `currency`, `probability`, `closeDate`, `lostReason`, `score`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/crm/leads" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"contactId":"<contactId>"}'
```

## Convierte un lead en un deal {#post-zen-crm-leads-leadid-convert}

`POST /zen/crm/leads/{leadId}/convert`

**Acceso:** usuario con sesión.

Convierte un Lead en un Deal con el mismo dueño, ACL y workspace. El Lead pasa a stage 'won'.

**Parámetros**

| Nombre   | En   | Tipo     | Requerido |
| -------- | ---- | -------- | --------- |
| `leadId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre      | Tipo                 | Requerido |
| ----------- | -------------------- | --------- |
| `dealTitle` | `string`             | No        |
| `amount`    | `number`             | No        |
| `pipeline`  | `string`             | No        |
| `stage`     | `string`             | No        |
| `closeDate` | `string (date-time)` | No        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `deal`, `deal.objectId`, `deal.title`, `deal.contacts`, `deal.owner`, `deal.pipeline`, `deal.stage`, `deal.amount`, `deal.currency`, `deal.closeDate`, `deal.wonAt`, `deal.lostAt`, `deal.createdAt`, `deal.updatedAt`, `deal.ACL`, `leadId`, `converted`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/crm/leads/<leadId>/convert" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Califica un lead {#post-zen-crm-leads-leadid-qualify}

`POST /zen/crm/leads/{leadId}/qualify`

**Acceso:** usuario con sesión.

Recalcula la puntuación; pide poder cambiar el lead.

**Parámetros**

| Nombre   | En   | Tipo     | Requerido |
| -------- | ---- | -------- | --------- |
| `leadId` | ruta | `string` | Sí        |

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `leadId`, `score`, `breakdown`, `breakdown.activityScore`, `breakdown.valueScore`, `breakdown.stageScore`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/crm/leads/<leadId>/qualify" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lee un lead {#get-zen-crm-leads-objectid}

`GET /zen/crm/leads/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `objectId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `contact`, `owner`, `stage`, `value`, `currency`, `probability`, `closeDate`, `lostReason`, `score`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/crm/leads/<objectId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Actualiza un lead {#put-zen-crm-leads-objectid}

`PUT /zen/crm/leads/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `objectId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre        | Tipo                 | Requerido |
| ------------- | -------------------- | --------- |
| `contactId`   | `string`             | Sí        |
| `stage`       | `string`             | No        |
| `value`       | `number`             | No        |
| `currency`    | `string`             | No        |
| `probability` | `number`             | No        |
| `closeDate`   | `string (date-time)` | No        |
| `lostReason`  | `string`             | No        |
| `workspaceId` | `string \| null`     | No        |
| `ACL`         | `object`             | No        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `contact`, `owner`, `stage`, `value`, `currency`, `probability`, `closeDate`, `lostReason`, `score`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/zen/crm/leads/<objectId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"contactId":"<contactId>"}'
```

## Borra un lead {#delete-zen-crm-leads-objectid}

`DELETE /zen/crm/leads/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `objectId` | ruta | `string` | Sí        |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/zen/crm/leads/<objectId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Resumen del pipeline {#get-zen-crm-pipeline-summary}

`GET /zen/crm/pipeline/summary`

**Acceso:** usuario con sesión.

Resumen del pipeline (Kanban)

Deals que el usuario puede leer, agrupados por stage con totales.

**Parámetros**

| Nombre       | En       | Tipo     | Requerido |
| ------------ | -------- | -------- | --------- |
| `pipelineId` | consulta | `string` | No        |

**Respuestas**

- `200`: correcto. Campos: `stages`, `stages[].stage`, `stages[].count`, `stages[].totalAmount`, `stages[].deals`, `stages[].deals[].objectId`, `stages[].deals[].title`, `stages[].deals[].amount`, `totalDeals`, `grandTotal`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/crm/pipeline/summary" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```
