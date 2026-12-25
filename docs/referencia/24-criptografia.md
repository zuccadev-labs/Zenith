---
title: "Criptografía (API)"
sidebar_label: "Criptografía"
description: "Hash de contraseñas con Argon2id y firmas HMAC."
tipo: referencia
sidebar_position: 24
generado: zen generate docs
---

# Criptografía

Hash de contraseñas con Argon2id y firmas HMAC.

| Operación                                                           | Ruta                | Acceso |
| ------------------------------------------------------------------- | ------------------- | ------ |
| [Calcula el hash de una contraseña con Argon2id](#post-crypto-hash) | `POST /crypto/hash` | Master |
| [Firma un mensaje con HMAC-SHA256/512](#post-crypto-hmac)           | `POST /crypto/hmac` | Master |

## Calcula el hash de una contraseña con Argon2id {#post-crypto-hash}

`POST /crypto/hash`

**Acceso:** master key.

**Cuerpo** (`application/json`)

| Nombre     | Tipo     | Requerido |
| ---------- | -------- | --------- |
| `password` | `string` | Sí        |

**Respuestas**

- `2XX`: correcto. La especificación no describe lo que devuelve.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/crypto/hash" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"password":"<password>"}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Firma un mensaje con HMAC-SHA256/512 {#post-crypto-hmac}

`POST /crypto/hmac`

**Acceso:** master key.

**Cuerpo** (`application/json`)

| Nombre      | Tipo                     | Requerido |
| ----------- | ------------------------ | --------- |
| `key`       | `string`                 | Sí        |
| `message`   | `string`                 | Sí        |
| `algorithm` | `"SHA-256" \| "SHA-512"` | No        |

**Respuestas**

- `2XX`: correcto. La especificación no describe lo que devuelve.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/crypto/hmac" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"key":"<key>","message":"<message>"}'
```

:::info
La master key solo se acepta desde localhost.
:::
