---
title: "Configuración de la app (API)"
sidebar_label: "Configuración de la app"
description: "Los parámetros de la app (Parse Config), los que solo ve la master key, y la versión y funciones del servidor."
tipo: referencia
sidebar_position: 61
generado: zen generate docs
---

# Configuración de la app

Los parámetros de la app (Parse Config), los que solo ve la master key, y la versión y funciones del servidor.

| Operación                                                          | Ruta                       | Acceso  |
| ------------------------------------------------------------------ | -------------------------- | ------- |
| [Lee los parámetros de la app](#get-config)                        | `GET /config`              | Pública |
| [Cambia parámetros de la app](#put-config)                         | `PUT /config`              | Master  |
| [Parse.Analytics](#post-events-eventname)                          | `POST /events/{eventName}` | Pública |
| [Informe de seguridad del servidor, como en Parse](#get-security)  | `GET /security`            | Master  |
| [Versión y funciones del servidor, como en Parse](#get-serverinfo) | `GET /serverInfo`          | Master  |

## Lee los parámetros de la app {#get-config}

`GET /config`

**Acceso:** pública, sin credenciales.

Lee los parámetros de la app (Parse Config)

Los parámetros solo de master no salen sin la master key.

**Respuestas**

- `200`: correcto. Campos: `params`, `masterKeyOnly`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/config" \
  -H "X-Parse-Application-Id: miapp"
```

## Cambia parámetros de la app {#put-config}

`PUT /config`

**Acceso:** master key.

Cada parámetro se pone o se borra con `{"__op": "Delete"}`; los demás se quedan.

**Cuerpo** (`application/json`)

| Nombre          | Tipo     | Requerido | Descripción                                               |
| --------------- | -------- | --------- | --------------------------------------------------------- |
| `params`        | `object` | Sí        | Cada parámetro con su valor nuevo, o `{"__op": "Delete"}` |
| `masterKeyOnly` | `object` | No        | Los parámetros que solo ve la master key                  |

**Respuestas**

- `200`: correcto. Campos: `result`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/config" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"params":{}}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Parse.Analytics {#post-events-eventname}

`POST /events/{eventName}`

**Acceso:** pública, sin credenciales.

Parse.Analytics: responde `{}` y no guarda nada, como Parse Server sin adaptador de analítica

**Parámetros**

| Nombre      | En   | Tipo     | Requerido |
| ----------- | ---- | -------- | --------- |
| `eventName` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

dimensions y at, que nadie lee.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/events/<eventName>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Informe de seguridad del servidor, como en Parse {#get-security}

`GET /security`

**Acceso:** master key.

`{ report: { version, state, groups: [{ name, state, checks }] } }`. Hay que encenderlo con security.enableCheck.

**Respuestas**

- `200`: correcto. Campos: `report`, `report.version`, `report.state`, `report.groups`, `report.groups[].name`, `report.groups[].state`, `report.groups[].checks`, `report.groups[].checks[].title`, `report.groups[].checks[].state`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/security" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Versión y funciones del servidor, como en Parse {#get-serverinfo}

`GET /serverInfo`

**Acceso:** master key.

Además, en `zenith`: las piezas, los ajustes y los límites en vigor.

**Respuestas**

- `200`: correcto. Campos: `parseServerVersion`, `server`, `features`, `zenith`, `zenith.version`, `zenith.deno`, `zenith.readOnly`, `zenith.production`, `zenith.allowClientClassCreation`, `zenith.masterKeyOverHttp`, `zenith.liveQueryClasses`, `zenith.users`, `zenith.limits`, `zenith.pieces`, `zenith.pieces[].id`, `zenith.pieces[].group`, `zenith.pieces[].summary`, `zenith.pieces[].required`, `zenith.pieces[].loaded`, `zenith.pieces[].enabled`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/serverInfo" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
