---
title: "Plugins (API)"
sidebar_label: "Plugins"
description: "Catálogo, instalación, configuración y estado de los plugins."
tipo: referencia
sidebar_position: 43
generado: zen generate docs
---

# Plugins

Catálogo, instalación, configuración y estado de los plugins.

| Operación                                                                                       | Ruta                                             | Acceso |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------ | ------ |
| [Lista el catálogo de plugins](#get-zen-plugins-catalog)                                        | `GET /zen/plugins/catalog`                       | Master |
| [Instala un plugin](#post-zen-plugins-install)                                                  | `POST /zen/plugins/install`                      | Master |
| [Lista los plugins instalados](#get-zen-plugins-installed)                                      | `GET /zen/plugins/installed`                     | Master |
| [Lee el estado de un plugin instalado](#get-zen-plugins-installed-pluginid)                     | `GET /zen/plugins/installed/{pluginId}`          | Master |
| [Desinstala un plugin](#delete-zen-plugins-installed-pluginid)                                  | `DELETE /zen/plugins/installed/{pluginId}`       | Master |
| [Actualiza la configuración de un plugin instalado](#put-zen-plugins-installed-pluginid-config) | `PUT /zen/plugins/installed/{pluginId}/config`   | Master |
| [Desactiva un plugin](#post-zen-plugins-installed-pluginid-disable)                             | `POST /zen/plugins/installed/{pluginId}/disable` | Master |
| [Activa un plugin desactivado](#post-zen-plugins-installed-pluginid-enable)                     | `POST /zen/plugins/installed/{pluginId}/enable`  | Master |

## Lista el catálogo de plugins {#get-zen-plugins-catalog}

`GET /zen/plugins/catalog`

**Acceso:** master key.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/plugins/catalog" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Instala un plugin {#post-zen-plugins-install}

`POST /zen/plugins/install`

**Acceso:** master key.

Cuerpo `{pluginId, config?}`. Solo apunta el plugin y su configuración en la base de datos: no descarga ni carga código.

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/plugins/install" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Lista los plugins instalados {#get-zen-plugins-installed}

`GET /zen/plugins/installed`

**Acceso:** master key.

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/plugins/installed" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Lee el estado de un plugin instalado {#get-zen-plugins-installed-pluginid}

`GET /zen/plugins/installed/{pluginId}`

**Acceso:** master key.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `pluginId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/zen/plugins/installed/<pluginId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Desinstala un plugin {#delete-zen-plugins-installed-pluginid}

`DELETE /zen/plugins/installed/{pluginId}`

**Acceso:** master key.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `pluginId` | ruta | `string` | Sí        |

**Respuestas**

- `204`: sin contenido.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/zen/plugins/installed/<pluginId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Actualiza la configuración de un plugin instalado {#put-zen-plugins-installed-pluginid-config}

`PUT /zen/plugins/installed/{pluginId}/config`

**Acceso:** master key.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `pluginId` | ruta | `string` | Sí        |

La especificación no describe el cuerpo.

**Respuestas**

- `200`: Updated.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/zen/plugins/installed/<pluginId>/config" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Desactiva un plugin {#post-zen-plugins-installed-pluginid-disable}

`POST /zen/plugins/installed/{pluginId}/disable`

**Acceso:** master key.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `pluginId` | ruta | `string` | Sí        |

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/plugins/installed/<pluginId>/disable" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::

## Activa un plugin desactivado {#post-zen-plugins-installed-pluginid-enable}

`POST /zen/plugins/installed/{pluginId}/enable`

**Acceso:** master key.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `pluginId` | ruta | `string` | Sí        |

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/zen/plugins/installed/<pluginId>/enable" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
```

:::info
La master key solo se acepta desde localhost.
:::
