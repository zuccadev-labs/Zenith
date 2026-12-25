---
title: "Shell (API)"
sidebar_label: "Shell"
description: "Ejecutar comandos de una lista permitida y consultar el historial."
tipo: referencia
sidebar_position: 26
generado: zen generate docs
---

# Shell

Ejecutar comandos de una lista permitida y consultar el historial.

| Operación                                                   | Ruta                 | Acceso |
| ----------------------------------------------------------- | -------------------- | ------ |
| [Ejecuta un comando de shell permitido](#post-shell-exec)   | `POST /shell/exec`   | Master |
| [Lee el historial de comandos de shell](#get-shell-history) | `GET /shell/history` | Master |

## Ejecuta un comando de shell permitido {#post-shell-exec}

`POST /shell/exec`

**Acceso:** master key.

**Cuerpo** (`application/json`)

| Nombre    | Tipo      | Requerido |
| --------- | --------- | --------- |
| `command` | `string`  | Sí        |
| `timeout` | `integer` | No        |

**Respuestas**

- `200`: correcto. Campos: `output`, `exitCode`, `durationMs`, `allowed`, `timedOut`, `truncated`.
- `403`: Forbidden. Campos: `output`, `exitCode`, `durationMs`, `allowed`, `timedOut`, `truncated`.
- Errores: `400`, `401`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/shell/exec" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"command":"<command>"}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Lee el historial de comandos de shell {#get-shell-history}

`GET /shell/history`

**Acceso:** master key.

**Respuestas**

- `200`: correcto. Campos: `history`, `history[].command`, `history[].output`, `history[].exitCode`, `history[].timestamp`, `history[].userId`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/shell/history" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
