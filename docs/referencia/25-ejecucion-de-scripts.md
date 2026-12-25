---
title: "Ejecución de scripts (API)"
sidebar_label: "Ejecución de scripts"
description: "Ejecutar un script en un sandbox y ver las ejecuciones activas."
tipo: referencia
sidebar_position: 25
generado: zen generate docs
---

# Ejecución de scripts

Ejecutar un script en un sandbox y ver las ejecuciones activas.

| Operación                                               | Ruta                   | Acceso |
| ------------------------------------------------------- | ---------------------- | ------ |
| [Lista los scripts en ejecución](#get-runner-active)    | `GET /runner/active`   | Master |
| [Ejecuta un script en un sandbox](#post-runner-execute) | `POST /runner/execute` | Master |

## Lista los scripts en ejecución {#get-runner-active}

`GET /runner/active`

**Acceso:** master key.

**Respuestas**

- `200`: correcto. Campos: `activeRuns`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/runner/active" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Ejecuta un script en un sandbox {#post-runner-execute}

`POST /runner/execute`

**Acceso:** master key.

**Cuerpo** (`application/json`)

| Nombre     | Tipo      | Requerido |
| ---------- | --------- | --------- |
| `code`     | `string`  | Sí        |
| `timeout`  | `integer` | No        |
| `memoryMb` | `integer` | No        |

**Respuestas**

- `200`: correcto. Campos: `output`, `error`, `durationMs`.
- `500`: Internal Server Error. Campos: `output`, `error`, `durationMs`.
- Errores: `400`, `401`, `403`, `404`, `429`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/runner/execute" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"code":"<code>"}'
```

:::info
La master key solo se acepta desde localhost.
:::
