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

| Operación                                                     | Ruta                                   | Acceso  |
| ------------------------------------------------------------- | -------------------------------------- | ------- |
| [Listar Contacto CRM](#get-zen-crm-contacts)                  | `GET /zen/crm/contacts`                | Usuario |
| [Crear Contacto CRM](#post-zen-crm-contacts)                  | `POST /zen/crm/contacts`               | Usuario |
| [Obtener Contacto CRM por ID](#get-zen-crm-contacts-objectid) | `GET /zen/crm/contacts/{objectId}`     | Usuario |
| [Actualizar Contacto CRM](#put-zen-crm-contacts-objectid)     | `PUT /zen/crm/contacts/{objectId}`     | Usuario |
| [Eliminar Contacto CRM](#delete-zen-crm-contacts-objectid)    | `DELETE /zen/crm/contacts/{objectId}`  | Usuario |
| [Listar Deal CRM](#get-zen-crm-deals)                         | `GET /zen/crm/deals`                   | Usuario |
| [Crear Deal CRM](#post-zen-crm-deals)                         | `POST /zen/crm/deals`                  | Usuario |
| [Obtener Deal CRM por ID](#get-zen-crm-deals-objectid)        | `GET /zen/crm/deals/{objectId}`        | Usuario |
| [Actualizar Deal CRM](#put-zen-crm-deals-objectid)            | `PUT /zen/crm/deals/{objectId}`        | Usuario |
| [Eliminar Deal CRM](#delete-zen-crm-deals-objectid)           | `DELETE /zen/crm/deals/{objectId}`     | Usuario |
| [Listar Lead CRM](#get-zen-crm-leads)                         | `GET /zen/crm/leads`                   | Usuario |
| [Crear Lead CRM](#post-zen-crm-leads)                         | `POST /zen/crm/leads`                  | Usuario |
| [Convertir Lead a Deal](#post-zen-crm-leads-leadid-convert)   | `POST /zen/crm/leads/{leadId}/convert` | Usuario |
| [Calificar Lead](#post-zen-crm-leads-leadid-qualify)          | `POST /zen/crm/leads/{leadId}/qualify` | Usuario |
| [Obtener Lead CRM por ID](#get-zen-crm-leads-objectid)        | `GET /zen/crm/leads/{objectId}`        | Usuario |
| [Actualizar Lead CRM](#put-zen-crm-leads-objectid)            | `PUT /zen/crm/leads/{objectId}`        | Usuario |
| [Eliminar Lead CRM](#delete-zen-crm-leads-objectid)           | `DELETE /zen/crm/leads/{objectId}`     | Usuario |
| [Resumen del Pipeline](#get-zen-crm-pipeline-summary)         | `GET /zen/crm/pipeline/summary`        | Usuario |

## Listar Contacto CRM {#get-zen-crm-contacts}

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

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/crm/contacts" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crear Contacto CRM {#post-zen-crm-contacts}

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

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/crm/contacts" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>","email":"<email>"}'
```

## Obtener Contacto CRM por ID {#get-zen-crm-contacts-objectid}

`GET /zen/crm/contacts/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `objectId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/crm/contacts/<objectId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Actualizar Contacto CRM {#put-zen-crm-contacts-objectid}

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

- `200`: Updated.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1337/zen/crm/contacts/<objectId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>","email":"<email>"}'
```

## Eliminar Contacto CRM {#delete-zen-crm-contacts-objectid}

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
curl -X DELETE "http://localhost:1337/zen/crm/contacts/<objectId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Listar Deal CRM {#get-zen-crm-deals}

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

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/crm/deals" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crear Deal CRM {#post-zen-crm-deals}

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

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/crm/deals" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"title":"<title>","stage":"<stage>"}'
```

## Obtener Deal CRM por ID {#get-zen-crm-deals-objectid}

`GET /zen/crm/deals/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `objectId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/crm/deals/<objectId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Actualizar Deal CRM {#put-zen-crm-deals-objectid}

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

- `200`: Updated.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1337/zen/crm/deals/<objectId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"title":"<title>","stage":"<stage>"}'
```

## Eliminar Deal CRM {#delete-zen-crm-deals-objectid}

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
curl -X DELETE "http://localhost:1337/zen/crm/deals/<objectId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Listar Lead CRM {#get-zen-crm-leads}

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

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/crm/leads" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crear Lead CRM {#post-zen-crm-leads}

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

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/crm/leads" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"contactId":"<contactId>"}'
```

## Convertir Lead a Deal {#post-zen-crm-leads-leadid-convert}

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

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/crm/leads/<leadId>/convert" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Calificar Lead {#post-zen-crm-leads-leadid-qualify}

`POST /zen/crm/leads/{leadId}/qualify`

**Acceso:** usuario con sesión.

Calificar Lead (Lead Scoring)

Recalcula la puntuación; pide poder cambiar el lead.

**Parámetros**

| Nombre   | En   | Tipo     | Requerido |
| -------- | ---- | -------- | --------- |
| `leadId` | ruta | `string` | Sí        |

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/zen/crm/leads/<leadId>/qualify" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Obtener Lead CRM por ID {#get-zen-crm-leads-objectid}

`GET /zen/crm/leads/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `objectId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/crm/leads/<objectId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Actualizar Lead CRM {#put-zen-crm-leads-objectid}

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

- `200`: Updated.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1337/zen/crm/leads/<objectId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"contactId":"<contactId>"}'
```

## Eliminar Lead CRM {#delete-zen-crm-leads-objectid}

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
curl -X DELETE "http://localhost:1337/zen/crm/leads/<objectId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Resumen del Pipeline {#get-zen-crm-pipeline-summary}

`GET /zen/crm/pipeline/summary`

**Acceso:** usuario con sesión.

Resumen del Pipeline (Kanban)

Deals que el usuario puede leer, agrupados por stage con totales.

**Parámetros**

| Nombre       | En       | Tipo     | Requerido |
| ------------ | -------- | -------- | --------- |
| `pipelineId` | consulta | `string` | No        |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1337/zen/crm/pipeline/summary" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```
