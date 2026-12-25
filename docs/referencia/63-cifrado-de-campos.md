---
title: "Cifrado de campos (API)"
sidebar_label: "Cifrado de campos"
description: "Estado, migración de un campo a cifrado, rotación y reenvoltura de las claves de datos. Solo la master key."
tipo: referencia
sidebar_position: 63
generado: zen generate docs
---

# Cifrado de campos

Estado, migración de un campo a cifrado, rotación y reenvoltura de las claves de datos. Solo la master key.

:::note
Pieza opcional: estas rutas se montan con `features.fieldEncryption: true` en `zen.config.ts`.
:::

| Operación                                                                                         | Ruta                                 | Acceso |
| ------------------------------------------------------------------------------------------------- | ------------------------------------ | ------ |
| [Cifra los valores de un campo existente](#post-field-encryption-encrypt)                         | `POST /field-encryption/encrypt`     | Master |
| [Reenvuelve las claves de datos con la clave maestra vigente](#post-field-encryption-keys-rewrap) | `POST /field-encryption/keys/rewrap` | Master |
| [Crea una clave de datos nueva para un tenant](#post-field-encryption-keys-rotate)                | `POST /field-encryption/keys/rotate` | Master |
| [Destruye las claves de datos de un tenant](#post-field-encryption-keys-shred)                    | `POST /field-encryption/keys/shred`  | Master |
| [Recifra una clase con la clave de datos vigente](#post-field-encryption-reencrypt)               | `POST /field-encryption/reencrypt`   | Master |
| [Ajustes del cifrado de campos](#get-field-encryption-settings)                                   | `GET /field-encryption/settings`     | Master |
| [Cambia los ajustes del cifrado de campos](#put-field-encryption-settings)                        | `PUT /field-encryption/settings`     | Master |
| [Estado del cifrado de campos](#get-field-encryption-status)                                      | `GET /field-encryption/status`       | Master |

## Cifra los valores de un campo existente {#post-field-encryption-encrypt}

`POST /field-encryption/encrypt`

**Acceso:** master key.

Un paso de la migración: marca el campo sensible y cifra una página de valores. Se repite hasta `done`.

**Cuerpo** (`application/json`)

| Nombre       | Tipo      | Requerido |
| ------------ | --------- | --------- |
| `className`  | `string`  | Sí        |
| `field`      | `string`  | Sí        |
| `searchable` | `boolean` | No        |
| `skip`       | `integer` | No        |
| `limit`      | `integer` | No        |

**Respuestas**

- `200`: correcto. Campos: `done`, `next`, `read`, `written`, `waitMs`, `left`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/field-encryption/encrypt" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"className":"<className>","field":"<field>"}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Reenvuelve las claves de datos con la clave maestra vigente {#post-field-encryption-keys-rewrap}

`POST /field-encryption/keys/rewrap`

**Acceso:** master key.

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `total`, `rewrapped`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/field-encryption/keys/rewrap" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Crea una clave de datos nueva para un tenant {#post-field-encryption-keys-rotate}

`POST /field-encryption/keys/rotate`

**Acceso:** master key.

Los valores nuevos se cifran con ella; los viejos pasan con /field-encryption/reencrypt.

**Cuerpo** (`application/json`)

| Nombre     | Tipo     | Requerido |
| ---------- | -------- | --------- |
| `tenantId` | `string` | No        |

**Respuestas**

- `200`: correcto. Campos: `kid`, `tenant`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/field-encryption/keys/rotate" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Destruye las claves de datos de un tenant {#post-field-encryption-keys-shred}

`POST /field-encryption/keys/shred`

**Acceso:** master key.

Destruye las claves de datos de un tenant (RGPD art. 17)

Irreversible: borra cada generación de `_TenantKey` del tenant, deja una lápida que impide crearle otra y destruye su clave de cifrado de claves en el keyring (`dek.destroy`). Sus campos sensibles se leen como null.

**Cuerpo** (`application/json`)

| Nombre     | Tipo     | Requerido |
| ---------- | -------- | --------- |
| `tenantId` | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `tenant`, `tenantId`, `deleted`, `already`, `keyring`, `keyringKid`, `keyringImmediate`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/field-encryption/keys/shred" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"tenantId":"<tenantId>"}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Recifra una clase con la clave de datos vigente {#post-field-encryption-reencrypt}

`POST /field-encryption/reencrypt`

**Acceso:** master key.

Una página por llamada; se repite hasta `done`.

**Cuerpo** (`application/json`)

| Nombre      | Tipo      | Requerido |
| ----------- | --------- | --------- |
| `className` | `string`  | Sí        |
| `skip`      | `integer` | No        |
| `limit`     | `integer` | No        |

**Respuestas**

- `200`: correcto. Campos: `done`, `next`, `read`, `written`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/field-encryption/reencrypt" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"className":"<className>"}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Ajustes del cifrado de campos {#get-field-encryption-settings}

`GET /field-encryption/settings`

**Acceso:** master key.

`liveQueryOnSensitive` y de dónde sale: guardado, configuración o valor por defecto.

**Respuestas**

- `200`: correcto. Campos: `liveQueryOnSensitive`, `source`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/field-encryption/settings" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Cambia los ajustes del cifrado de campos {#put-field-encryption-settings}

`PUT /field-encryption/settings`

**Acceso:** master key.

`liveQueryOnSensitive`: `equality` (por defecto) o `any`. Se guarda y vale hasta el siguiente cambio; queda en la auditoría.

**Cuerpo** (`application/json`)

| Nombre                 | Tipo                  | Requerido |
| ---------------------- | --------------------- | --------- |
| `liveQueryOnSensitive` | `"equality" \| "any"` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `liveQueryOnSensitive`, `source`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/field-encryption/settings" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"liveQueryOnSensitive":"equality"}'
```

:::info
La master key solo se acepta desde localhost.
:::

## Estado del cifrado de campos {#get-field-encryption-status}

`GET /field-encryption/status`

**Acceso:** master key.

Clases con campos sensibles, campos en migración y claves de datos por tenant (sin la clave envuelta).

**Respuestas**

- `200`: correcto. Campos: `provider`, `keyring`, `classes`, `classes[].className`, `classes[].fields`, `classes[].fields[].name`, `classes[].fields[].searchable`, `classes[].fields[].encrypting`, `keys`, `keys[].kid`, `keys[].tenant`, `keys[].generation`, `keys[].alg`, `keys[].kek`, `keys[].createdAt`, `shredded`, `shredded[].tenant`, `shredded[].shreddedAt`, `settings`, `settings.liveQueryOnSensitive`, `settings.source`, `settings.updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/field-encryption/status" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
