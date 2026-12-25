---
title: "MCP (API)"
sidebar_label: "MCP"
description: "El servidor MCP: funciones de Cloud Code como herramientas para agentes, y los metadatos OAuth de cada cliente."
tipo: referencia
sidebar_position: 57
generado: zen generate docs
---

# MCP

El servidor MCP: funciones de Cloud Code como herramientas para agentes, y los metadatos OAuth de cada cliente.

:::note
Pieza opcional: estas rutas se montan con `features.mcp: true` en `zen.config.ts`.
:::

| Operación                                                                                  | Ruta                                                         | Acceso  |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------ | ------- |
| [Metadatos del recurso protegido](#get-well-known-oauth-protected-resource-t-tenantid-mcp) | `GET /.well-known/oauth-protected-resource/t/{tenantId}/mcp` | Pública |
| [Responde 405](#get-mcp)                                                                   | `GET /mcp`                                                   | Pública |
| [Servidor MCP](#post-mcp)                                                                  | `POST /mcp`                                                  | Pública |
| [Responde 405](#get-t-tenantid-mcp)                                                        | `GET /t/{tenantId}/mcp`                                      | Pública |
| [Servidor MCP de un cliente](#post-t-tenantid-mcp)                                         | `POST /t/{tenantId}/mcp`                                     | Pública |

## Metadatos del recurso protegido {#get-well-known-oauth-protected-resource-t-tenantid-mcp}

`GET /.well-known/oauth-protected-resource/t/{tenantId}/mcp`

**Acceso:** pública, sin credenciales.

Metadatos del recurso protegido (RFC 9728)

El servidor de autorización del cliente para su /t/:tenantId/mcp.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `resource`, `authorization_servers`, `scopes_supported`, `bearer_methods_supported`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/.well-known/oauth-protected-resource/t/<tenantId>/mcp" \
  -H "X-Parse-Application-Id: miapp"
```

## Responde 405 {#get-mcp}

`GET /mcp`

**Acceso:** pública, sin credenciales.

Responde 405: el servidor no abre flujo SSE

**Respuestas**

- Errores: `400`, `401`, `403`, `404`, `405`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/mcp" \
  -H "X-Parse-Application-Id: miapp"
```

## Servidor MCP {#post-mcp}

`POST /mcp`

**Acceso:** pública, sin credenciales.

Servidor MCP (Streamable HTTP, sin estado)

JSON-RPC 2.0: initialize, ping, tools/list y tools/call. Con una API key con functions:invoke o una sesión.

**Cuerpo** (`application/json`)

| Nombre    | Tipo                | Requerido | Descripción                               |
| --------- | ------------------- | --------- | ----------------------------------------- |
| `jsonrpc` | `"2.0"`             | Sí        |                                           |
| `id`      | `string \| integer` | No        | Sin id es una notificación                |
| `method`  | `string`            | Sí        | initialize, ping, tools/list o tools/call |
| `params`  | `object`            | No        |                                           |

**Respuestas**

- `200`: correcto. Campos: `jsonrpc`, `id`, `result`, `error`, `error.code`, `error.message`.
- `202`: aceptado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/mcp" \
  -H "X-Parse-Application-Id: miapp" \
  -H "Content-Type: application/json" \
  -d '{"method":"<method>","jsonrpc":"2.0"}'
```

## Responde 405 {#get-t-tenantid-mcp}

`GET /t/{tenantId}/mcp`

**Acceso:** pública, sin credenciales.

Responde 405: el servidor no abre flujo SSE

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

**Respuestas**

- Errores: `400`, `401`, `403`, `404`, `405`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/t/<tenantId>/mcp" \
  -H "X-Parse-Application-Id: miapp"
```

## Servidor MCP de un cliente {#post-t-tenantid-mcp}

`POST /t/{tenantId}/mcp`

**Acceso:** pública, sin credenciales.

Como /mcp, y además acepta tokens OAuth del proveedor de identidad del cliente (multiTenant).

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre    | Tipo                | Requerido | Descripción                               |
| --------- | ------------------- | --------- | ----------------------------------------- |
| `jsonrpc` | `"2.0"`             | Sí        |                                           |
| `id`      | `string \| integer` | No        | Sin id es una notificación                |
| `method`  | `string`            | Sí        | initialize, ping, tools/list o tools/call |
| `params`  | `object`            | No        |                                           |

**Respuestas**

- `200`: correcto. Campos: `jsonrpc`, `id`, `result`, `error`, `error.code`, `error.message`.
- `202`: aceptado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/t/<tenantId>/mcp" \
  -H "X-Parse-Application-Id: miapp" \
  -H "Content-Type: application/json" \
  -d '{"method":"<method>","jsonrpc":"2.0"}'
```
