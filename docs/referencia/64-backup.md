---
title: "Backup (API)"
sidebar_label: "Backup"
description: "Rutas de Backup."
tipo: referencia
sidebar_position: 64
generado: zen generate docs
---

# Backup

Rutas de Backup.

| Operación                                                                                   | Ruta                                 | Acceso |
| ------------------------------------------------------------------------------------------- | ------------------------------------ | ------ |
| [Lo que entra en una copia de la app y lo que no](#get-zen-backup)                          | `GET /zen/backup`                    | Master |
| [El contenido de un archivo, por el objectId de su \\_File](#get-zen-backup-files-objectid) | `GET /zen/backup/files/{objectId}`   | Master |
| [Filas de una clase o relación, tal como están guardadas](#get-zen-backup-rows-classname)   | `GET /zen/backup/rows/{className}`   | Master |
| [Guarda un archivo de una copia](#put-zen-restore-files-objectid)                           | `PUT /zen/restore/files/{objectId}`  | Master |
| [Guarda filas de una copia, con sus ids y sus fechas](#post-zen-restore-rows-classname)     | `POST /zen/restore/rows/{className}` | Master |

## Lo que entra en una copia de la app y lo que no {#get-zen-backup}

`GET /zen/backup`

**Acceso:** master key.

Clases y relaciones con su número de filas, los esquemas guardados, los campos sensibles (que salen descifrados) y, en `excluded`, lo que se queda fuera con su motivo.

**Respuestas**

- `200`: El inventario. Campos: `format`, `zenith`, `classes`, `schemas`, `sensitive`, `excluded`.

```bash
curl "http://localhost:1409/zen/backup" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## El contenido de un archivo, por el objectId de su \_File {#get-zen-backup-files-objectid}

`GET /zen/backup/files/{objectId}`

**Acceso:** master key.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `objectId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: El contenido. `application/octet-stream`.

```bash
curl "http://localhost:1409/zen/backup/files/<objectId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Filas de una clase o relación, tal como están guardadas {#get-zen-backup-rows-classname}

`GET /zen/backup/rows/{className}`

**Acceso:** master key.

NDJSON por partes. La última línea es `{"$end": {rows, next}}`: con `next`, la parte siguiente se pide con `?after=<next>`. Sin esa línea, la respuesta se cortó.

**Parámetros**

| Nombre      | En       | Tipo     | Requerido | Descripción                                            |
| ----------- | -------- | -------- | --------- | ------------------------------------------------------ |
| `className` | ruta     | `string` | Sí        | Una clase, o `_Join:<campo>:<clase>` para una relación |
| `after`     | consulta | `string` | No        | Empieza después de este objectId                       |

**Respuestas**

- `200`: Las filas. `application/x-ndjson`.

```bash
curl "http://localhost:1409/zen/backup/rows/<className>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Guarda un archivo de una copia {#put-zen-restore-files-objectid}

`PUT /zen/restore/files/{objectId}`

**Acceso:** master key.

Guarda un archivo de una copia: su registro y su contenido

La primera línea del cuerpo es `{file, sha256, bytes}` en JSON (`file`, la fila de `_File`); detrás va el contenido. Responde 400 si no coincide con su SHA-256.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `objectId` | ruta | `string` | Sí        |

**Cuerpo** (`application/octet-stream`)

El contenido del archivo, tal cual.

**Respuestas**

- `200`: `created`, `same` (ya estaba) o `different` (hay otro con ese id, y se deja). Campos: `result`.

```bash
curl -X PUT "http://localhost:1409/zen/restore/files/<objectId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
  -H "Content-Type: application/octet-stream" \
  --data-binary @archivo
```

:::info
La master key solo se acepta desde localhost.
:::

## Guarda filas de una copia, con sus ids y sus fechas {#post-zen-restore-rows-classname}

`POST /zen/restore/rows/{className}`

**Acceso:** master key.

Hasta 1000 filas en NDJSON, como las da `/zen/backup/rows`. No corren triggers ni validaciones. Una fila que ya está y es igual se deja; una distinta solo cambia con `mode=overwrite`; `mode=check` compara sin escribir.

**Parámetros**

| Nombre      | En       | Tipo                                 | Requerido | Descripción                                            |
| ----------- | -------- | ------------------------------------ | --------- | ------------------------------------------------------ |
| `className` | ruta     | `string`                             | Sí        | Una clase, o `_Join:<campo>:<clase>` para una relación |
| `mode`      | consulta | `"insert" \| "overwrite" \| "check"` | No        |                                                        |

**Cuerpo** (`application/x-ndjson`)

Un objeto JSON con los campos que quieras.

**Respuestas**

- `200`: Qué pasó con las filas. Campos: `created`, `same`, `replaced`, `missing`, `different`, `failed`.

```bash
curl -X POST "http://localhost:1409/zen/restore/rows/<className>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
