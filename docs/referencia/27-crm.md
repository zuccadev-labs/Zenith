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

| Operación                                                          | Ruta                                    | Acceso  |
| ------------------------------------------------------------------ | --------------------------------------- | ------- |
| [Lista las empresas](#get-zen-crm-accounts)                        | `GET /zen/crm/accounts`                 | Usuario |
| [Crea una empresa](#post-zen-crm-accounts)                         | `POST /zen/crm/accounts`                | Usuario |
| [Lee una empresa](#get-zen-crm-accounts-objectid)                  | `GET /zen/crm/accounts/{objectId}`      | Usuario |
| [Actualiza una empresa](#put-zen-crm-accounts-objectid)            | `PUT /zen/crm/accounts/{objectId}`      | Usuario |
| [Borra una empresa](#delete-zen-crm-accounts-objectid)             | `DELETE /zen/crm/accounts/{objectId}`   | Usuario |
| [Lista las actividades](#get-zen-crm-activities)                   | `GET /zen/crm/activities`               | Usuario |
| [Crea una actividad](#post-zen-crm-activities)                     | `POST /zen/crm/activities`              | Usuario |
| [Lee una actividad](#get-zen-crm-activities-objectid)              | `GET /zen/crm/activities/{objectId}`    | Usuario |
| [Actualiza una actividad](#put-zen-crm-activities-objectid)        | `PUT /zen/crm/activities/{objectId}`    | Usuario |
| [Borra una actividad](#delete-zen-crm-activities-objectid)         | `DELETE /zen/crm/activities/{objectId}` | Usuario |
| [Lista los contactos](#get-zen-crm-contacts)                       | `GET /zen/crm/contacts`                 | Usuario |
| [Crea un contacto](#post-zen-crm-contacts)                         | `POST /zen/crm/contacts`                | Usuario |
| [Lee un contacto](#get-zen-crm-contacts-objectid)                  | `GET /zen/crm/contacts/{objectId}`      | Usuario |
| [Actualiza un contacto](#put-zen-crm-contacts-objectid)            | `PUT /zen/crm/contacts/{objectId}`      | Usuario |
| [Borra un contacto](#delete-zen-crm-contacts-objectid)             | `DELETE /zen/crm/contacts/{objectId}`   | Usuario |
| [Lista los deals](#get-zen-crm-deals)                              | `GET /zen/crm/deals`                    | Usuario |
| [Crea un deal](#post-zen-crm-deals)                                | `POST /zen/crm/deals`                   | Usuario |
| [Lee un deal](#get-zen-crm-deals-objectid)                         | `GET /zen/crm/deals/{objectId}`         | Usuario |
| [Actualiza un deal](#put-zen-crm-deals-objectid)                   | `PUT /zen/crm/deals/{objectId}`         | Usuario |
| [Borra un deal](#delete-zen-crm-deals-objectid)                    | `DELETE /zen/crm/deals/{objectId}`      | Usuario |
| [Lista los leads](#get-zen-crm-leads)                              | `GET /zen/crm/leads`                    | Usuario |
| [Crea un lead](#post-zen-crm-leads)                                | `POST /zen/crm/leads`                   | Usuario |
| [Convierte un lead en un deal](#post-zen-crm-leads-leadid-convert) | `POST /zen/crm/leads/{leadId}/convert`  | Usuario |
| [Califica un lead](#post-zen-crm-leads-leadid-qualify)             | `POST /zen/crm/leads/{leadId}/qualify`  | Usuario |
| [Lee un lead](#get-zen-crm-leads-objectid)                         | `GET /zen/crm/leads/{objectId}`         | Usuario |
| [Actualiza un lead](#put-zen-crm-leads-objectid)                   | `PUT /zen/crm/leads/{objectId}`         | Usuario |
| [Borra un lead](#delete-zen-crm-leads-objectid)                    | `DELETE /zen/crm/leads/{objectId}`      | Usuario |
| [Resumen del pipeline](#get-zen-crm-pipeline-summary)              | `GET /zen/crm/pipeline/summary`         | Usuario |

## Lista las empresas {#get-zen-crm-accounts}

`GET /zen/crm/accounts`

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

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].name`, `results[].industry`, `results[].size`, `results[].revenue`, `results[].website`, `results[].email`, `results[].phone`, `results[].address`, `results[].taxId`, `results[].notes`, `results[].contacts`, `results[].owner`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/crm/accounts" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea una empresa {#post-zen-crm-accounts}

`POST /zen/crm/accounts`

**Acceso:** usuario con sesión.

**Cuerpo** (`application/json`)

| Nombre        | Tipo              | Requerido | Descripción |
| ------------- | ----------------- | --------- | ----------- |
| `name`        | `string`          | Sí        |             |
| `industry`    | `string \| null`  | No        |             |
| `size`        | `integer \| null` | No        |             |
| `revenue`     | `number \| null`  | No        |             |
| `website`     | `string \| null`  | No        |             |
| `email`       | `string \| null`  | No        |             |
| `phone`       | `string \| null`  | No        |             |
| `address`     | `string \| null`  | No        |             |
| `taxId`       | `string \| null`  | No        |             |
| `notes`       | `string \| null`  | No        |             |
| `workspaceId` | `string \| null`  | No        |             |
| `ACL`         |                   | No        | JSON        |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `name`, `industry`, `size`, `revenue`, `website`, `email`, `phone`, `address`, `taxId`, `notes`, `contacts`, `owner`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/crm/accounts" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>"}'
```

## Lee una empresa {#get-zen-crm-accounts-objectid}

`GET /zen/crm/accounts/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `objectId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `industry`, `size`, `revenue`, `website`, `email`, `phone`, `address`, `taxId`, `notes`, `contacts`, `owner`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/crm/accounts/<objectId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Actualiza una empresa {#put-zen-crm-accounts-objectid}

`PUT /zen/crm/accounts/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `objectId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre        | Tipo              | Requerido | Descripción |
| ------------- | ----------------- | --------- | ----------- |
| `name`        | `string`          | Sí        |             |
| `industry`    | `string \| null`  | No        |             |
| `size`        | `integer \| null` | No        |             |
| `revenue`     | `number \| null`  | No        |             |
| `website`     | `string \| null`  | No        |             |
| `email`       | `string \| null`  | No        |             |
| `phone`       | `string \| null`  | No        |             |
| `address`     | `string \| null`  | No        |             |
| `taxId`       | `string \| null`  | No        |             |
| `notes`       | `string \| null`  | No        |             |
| `workspaceId` | `string \| null`  | No        |             |
| `ACL`         |                   | No        | JSON        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `industry`, `size`, `revenue`, `website`, `email`, `phone`, `address`, `taxId`, `notes`, `contacts`, `owner`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/zen/crm/accounts/<objectId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>"}'
```

## Borra una empresa {#delete-zen-crm-accounts-objectid}

`DELETE /zen/crm/accounts/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `objectId` | ruta | `string` | Sí        |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/zen/crm/accounts/<objectId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista las actividades {#get-zen-crm-activities}

`GET /zen/crm/activities`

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

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].type`, `results[].subject`, `results[].contact`, `results[].lead`, `results[].deal`, `results[].account`, `results[].owner`, `results[].date`, `results[].dueAt`, `results[].completedAt`, `results[].notes`, `results[].outcome`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/crm/activities" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea una actividad {#post-zen-crm-activities}

`POST /zen/crm/activities`

**Acceso:** usuario con sesión.

**Cuerpo** (`application/json`)

| Nombre        | Tipo                                                 | Requerido |
| ------------- | ---------------------------------------------------- | --------- |
| `type`        | `"call" \| "email" \| "meeting" \| "task" \| "note"` | Sí        |
| `subject`     | `string`                                             | Sí        |
| `notes`       | `string`                                             | No        |
| `date`        | `string \| null (date-time)`                         | No        |
| `dueAt`       | `string \| null (date-time)`                         | No        |
| `completedAt` | `string \| null (date-time)`                         | No        |
| `outcome`     | `string \| null`                                     | No        |
| `contactId`   | `string \| null`                                     | No        |
| `leadId`      | `string \| null`                                     | No        |
| `dealId`      | `string \| null`                                     | No        |
| `accountId`   | `string \| null`                                     | No        |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `type`, `subject`, `contact`, `lead`, `deal`, `account`, `owner`, `date`, `dueAt`, `completedAt`, `notes`, `outcome`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/crm/activities" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"type":"call","subject":"<subject>"}'
```

## Lee una actividad {#get-zen-crm-activities-objectid}

`GET /zen/crm/activities/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `objectId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `type`, `subject`, `contact`, `lead`, `deal`, `account`, `owner`, `date`, `dueAt`, `completedAt`, `notes`, `outcome`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/crm/activities/<objectId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Actualiza una actividad {#put-zen-crm-activities-objectid}

`PUT /zen/crm/activities/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `objectId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre        | Tipo                                                 | Requerido |
| ------------- | ---------------------------------------------------- | --------- |
| `type`        | `"call" \| "email" \| "meeting" \| "task" \| "note"` | Sí        |
| `subject`     | `string`                                             | Sí        |
| `notes`       | `string`                                             | No        |
| `date`        | `string \| null (date-time)`                         | No        |
| `dueAt`       | `string \| null (date-time)`                         | No        |
| `completedAt` | `string \| null (date-time)`                         | No        |
| `outcome`     | `string \| null`                                     | No        |
| `contactId`   | `string \| null`                                     | No        |
| `leadId`      | `string \| null`                                     | No        |
| `dealId`      | `string \| null`                                     | No        |
| `accountId`   | `string \| null`                                     | No        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `type`, `subject`, `contact`, `lead`, `deal`, `account`, `owner`, `date`, `dueAt`, `completedAt`, `notes`, `outcome`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/zen/crm/activities/<objectId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"type":"call","subject":"<subject>"}'
```

## Borra una actividad {#delete-zen-crm-activities-objectid}

`DELETE /zen/crm/activities/{objectId}`

**Acceso:** usuario con sesión.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `objectId` | ruta | `string` | Sí        |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/zen/crm/activities/<objectId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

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

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].name`, `results[].email`, `results[].phone`, `results[].company`, `results[].account`, `results[].title`, `results[].tags`, `results[].source`, `results[].score`, `results[].notes`, `results[].owner`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `count`.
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
| `accountId`   | `string \| null` | No        |
| `title`       | `string`         | No        |
| `tags`        | `string[]`       | No        |
| `source`      | `string`         | No        |
| `notes`       | `string`         | No        |
| `workspaceId` | `string \| null` | No        |
| `ACL`         | `object`         | No        |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `name`, `email`, `phone`, `company`, `account`, `title`, `tags`, `source`, `score`, `notes`, `owner`, `createdAt`, `updatedAt`, `ACL`.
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

- `200`: correcto. Campos: `objectId`, `name`, `email`, `phone`, `company`, `account`, `title`, `tags`, `source`, `score`, `notes`, `owner`, `createdAt`, `updatedAt`, `ACL`.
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
| `accountId`   | `string \| null` | No        |
| `title`       | `string`         | No        |
| `tags`        | `string[]`       | No        |
| `source`      | `string`         | No        |
| `notes`       | `string`         | No        |
| `workspaceId` | `string \| null` | No        |
| `ACL`         | `object`         | No        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `email`, `phone`, `company`, `account`, `title`, `tags`, `source`, `score`, `notes`, `owner`, `createdAt`, `updatedAt`, `ACL`.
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

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].title`, `results[].contacts`, `results[].contact`, `results[].account`, `results[].owner`, `results[].pipeline`, `results[].stage`, `results[].amount`, `results[].currency`, `results[].closeDate`, `results[].wonAt`, `results[].lostAt`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `count`.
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
| `contactId`   | `string \| null`     | No        |
| `accountId`   | `string \| null`     | No        |
| `workspaceId` | `string \| null`     | No        |
| `ACL`         | `object`             | No        |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `title`, `contacts`, `contact`, `account`, `owner`, `pipeline`, `stage`, `amount`, `currency`, `closeDate`, `wonAt`, `lostAt`, `createdAt`, `updatedAt`, `ACL`.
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

- `200`: correcto. Campos: `objectId`, `title`, `contacts`, `contact`, `account`, `owner`, `pipeline`, `stage`, `amount`, `currency`, `closeDate`, `wonAt`, `lostAt`, `createdAt`, `updatedAt`, `ACL`.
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
| `contactId`   | `string \| null`     | No        |
| `accountId`   | `string \| null`     | No        |
| `workspaceId` | `string \| null`     | No        |
| `ACL`         | `object`             | No        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `title`, `contacts`, `contact`, `account`, `owner`, `pipeline`, `stage`, `amount`, `currency`, `closeDate`, `wonAt`, `lostAt`, `createdAt`, `updatedAt`, `ACL`.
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

- `200`: correcto. Campos: `deal`, `deal.objectId`, `deal.title`, `deal.contacts`, `deal.contact`, `deal.account`, `deal.owner`, `deal.pipeline`, `deal.stage`, `deal.amount`, `deal.currency`, `deal.closeDate`, `deal.wonAt`, `deal.lostAt`, `deal.createdAt`, `deal.updatedAt`, `deal.ACL`, `leadId`, `converted`.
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

Deals que el usuario puede leer, agrupados por stage. totals separa cada moneda; totalAmount y grandTotal suman los importes tal cual. Cada stage trae sus 100 deals más nuevos, y en count cuántos hay. Con deals=0, sin la lista de deals.

**Parámetros**

| Nombre       | En       | Tipo         | Requerido |
| ------------ | -------- | ------------ | --------- |
| `pipelineId` | consulta | `string`     | No        |
| `deals`      | consulta | `"0" \| "1"` | No        |

**Respuestas**

- `200`: correcto. Campos: `stages`, `stages[].stage`, `stages[].count`, `stages[].totalAmount`, `stages[].totals`, `stages[].totals[].currency`, `stages[].totals[].amount`, `stages[].deals`, `stages[].deals[].objectId`, `stages[].deals[].title`, `stages[].deals[].amount`, `stages[].deals[].currency`, `totalDeals`, `grandTotal`, `totals`, `totals[].currency`, `totals[].amount`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/crm/pipeline/summary" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```
