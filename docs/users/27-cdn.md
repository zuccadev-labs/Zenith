---
description: "Cómo poner tu CDN delante de los archivos públicos de Zenith: la URL, qué se guarda en caché y qué nunca, y cómo se purga con un webhook, Cloudflare, Fastly o CloudFront."
tipo: guia
---

# ¿Cómo pongo mi CDN delante de los archivos?

Zenith no es una CDN: funciona detrás de la tuya. Con la pieza `cdn`, los archivos públicos salen con una URL de tu
CDN que no caduca, con cabeceras para que la CDN los guarde, y se purgan cuando los borras o los cierras. Todo lo
demás sigue igual y ninguna caché compartida puede guardarlo.

## Encenderla

```ts title="zen.config.ts"
export default {
  // …
  features: { cdn: true },
  cdn: {
    publicBaseURL: "https://cdn.example.com",
    purge: { provider: "cloudflare", zoneId: "<id de la zona>" },
  },
};
```

En tu CDN:

1. Pon como origen la URL de tu app, con su ruta de montaje (`https://api.example.com/parse`).
2. Manda al origen **solo** `/cdn/files/*`. El resto de la API no gana nada pasando por la CDN.
3. Respeta el `Cache-Control` del origen. No fuerces un tiempo de caché propio: guardaría también los errores.
4. Si varias apps comparten la ruta de montaje, añade la cabecera `Zen-Application-Id` a lo que pide al origen.

Con la pieza encendida y sin `publicBaseURL`, o si falta una credencial en el entorno, el servidor no arranca y dice
qué falta.

| Campo           | Qué es                                                  | Por defecto                         |
| --------------- | ------------------------------------------------------- | ----------------------------------- |
| `publicBaseURL` | Dónde sirve tu CDN la app                               | Obligatorio                         |
| `maxAgeSeconds` | Segundos que una caché puede guardar un archivo público | Un año con `purge`, una hora sin él |
| `purge`         | Cómo purgar ([Purgar](#purgar))                         | No se purga nada                    |
| `hosts`         | Otros hosts de la misma CDN cuyas URLs se pueden purgar | Solo el de `publicBaseURL`          |

## Qué archivos salen por la CDN

Solo los que cualquiera puede leer: su ACL dice `{"*": {"read": true}}`. Es así con `files.publicRead: true` o si lo
[compartes con `*`](./06-archivos.md). El resto conserva su URL firmada.

La URL tiene esta forma, y es la que devuelven la subida y los campos `File` de cada objeto. No se guarda en la base
de datos, así que cambiar de CDN o apagar la pieza no toca tus datos:

```text
https://cdn.example.com/cdn/files/<objectId>/<versión>/<name>
```

El contenido de un archivo no cambia nunca bajo la misma URL. Para sustituirlo, sube otro y borra el anterior.

## Qué se guarda en caché y qué no

| Respuesta                                                        | `Cache-Control`                         |
| ---------------------------------------------------------------- | --------------------------------------- |
| Un archivo público por `/cdn/files/…`                            | `public, max-age=<segundos>, immutable` |
| Una URL firmada, también la de un archivo público                | `private, no-store`                     |
| Un archivo privado, borrado o inexistente en `/cdn/files/` (404) | `private, no-store`                     |
| Cualquier error y cualquier respuesta de la API que no diga otra | `private, no-store`                     |

Las dos últimas filas valen con la pieza apagada. La respuesta de un archivo público es idéntica para todos: no
depende de la sesión, de la API key ni del origen de la página.

Los archivos llevan `ETag` y `Last-Modified`, y admiten `If-None-Match`, `If-Modified-Since` y un rango (`Range`).

## Purgar

Borrar un archivo público, o quitarle la lectura a `*`, encola una purga de su URL y de su etiqueta antes de hacer el
cambio. Corre unos cinco segundos después, sobrevive a un reinicio y se reintenta hasta diez veces, unos 17 minutos.
Si no se puede encolar, el archivo no se borra ni se cierra. El resultado está en `GET /queue/jobs`, con el tipo
`cdn.purge`.

| `provider`   | Qué más pide                    | Variables                                                                                 | Permiso mínimo                  |
| ------------ | ------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------- |
| `webhook`    | `url`                           | `ZENITH_CDN_SECRET` (`whsec_…`)                                                           | —                               |
| `cloudflare` | `zoneId`                        | `ZENITH_CDN_TOKEN`                                                                        | Cache Purge, en esa zona        |
| `fastly`     | `serviceId`                     | `ZENITH_CDN_TOKEN`                                                                        | Scope `purge_select`            |
| `cloudfront` | `distributionId`, `tagHeader`\* | `ZENITH_CDN_ACCESS_KEY_ID`, `ZENITH_CDN_SECRET_ACCESS_KEY` y `ZENITH_CDN_SESSION_TOKEN`\* | `cloudfront:CreateInvalidation` |

\* Opcional. `tagHeader` es la cabecera de etiquetas que configuraste en la distribución; sin ella, CloudFront solo
purga por URL. Cada purga de CloudFront es una invalidación, que AWS puede cobrar.

Las credenciales nunca van en `zen.config.ts`. Para otro prefijo de variables, `credentials: { env: "SHOP_CDN" }`.
Para leerlas de Vault en cada purga, `credentials: { vault: "zenith/miapp/cdn" }` (ruta KV v2, sin el montaje), con los campos `token`, `secret`, o
`accessKeyId`, `secretAccessKey` y `sessionToken`.

El webhook sirve para cualquier otra CDN. Recibe un `POST` firmado con
[Standard Webhooks](./09-webhooks-y-hooks.md); responde 2xx cuando la purga esté hecha:

```json
{ "type": "cdn.purge", "timestamp": "…", "data": { "urls": ["https://…"], "tags": ["blog"] } }
```

### Purgar otras URLs

Para una página tuya servida por la misma CDN, desde Cloud Code o con la master key:

```ts
await Zen.CDN.purge({ urls: ["https://www.example.com/blog/hola"], tags: ["blog"] });
```

```bash
curl -X POST http://localhost:1409/zen/cdn/purge \
  -H "X-Parse-Application-Id: miapp" -H "X-Parse-Master-Key: $MASTER" \
  -d '{"urls": ["https://www.example.com/blog/hola"]}'
```

Responde 202 con `{"jobs": ["…"]}`. Admite 1000 elementos por llamada, sin comodines, y solo URLs de `publicBaseURL`
o de `cdn.hosts`. Las etiquetas no distinguen mayúsculas; `Zen.CDN.tagHeaders(["blog"])` da la cabecera con la que tu
respuesta las lleva a la CDN.

## Límite de peticiones

Una CDN pide los archivos de todos tus visitantes desde pocas direcciones y puede agotar el límite por IP. Pon un
secreto largo en `ZENITH_CDN_ORIGIN_SECRET` y haz que la CDN lo mande al origen en la cabecera `Zen-CDN-Secret`: con
él, `/cdn/files/*` no cuenta para ese límite. En las demás rutas no cambia nada.

## Límites

- **Lo que alguien ya descargó no se puede retirar.** Una purga vacía la CDN, no los navegadores, que con
  `immutable` conservan su copia hasta `maxAgeSeconds`. No hagas público un archivo que quizá quieras retirar, o baja
  ese tiempo.
- **Cambiar el ACL o borrar tarda en notarse** lo que tarde la purga. Sin `purge`, hasta `maxAgeSeconds`.
- **Encender `purge` no alcanza lo anterior** que borraste sin él.
- **Cloudflare** guarda copias aparte para las peticiones con `Origin`, y una purga por URL puede dejarlas. Para los
  archivos purgo también por etiqueta; para tus páginas, etiquétalas.
- **Desde el navegador, pide los archivos sin credenciales** (lo normal en un `<img>` o en `fetch`): responden
  `Access-Control-Allow-Origin: *`, que un `fetch` con `credentials: "include"` rechaza.
- **No transforma imágenes**, no sirve HTML desde `/cdn/files` (se descarga) y no admite varios rangos a la vez.

## Lo que no he comprobado

**Solo Cloudflare se ha probado contra el servicio real** (plan gratuito, 2026-12-24, un archivo PNG): la segunda
petición salió de su caché, y al borrar el archivo, su URL dejó de responder en unos 7 segundos, también la copia para
peticiones con `Origin`. Los demás proveedores no: sus peticiones siguen la documentación oficial y las pruebas las
comprueban contra un servidor HTTP local; la firma de AWS, además, contra un vector publicado. Antes de fiarte, borra un
archivo de prueba y mira que su URL deje de responder.

## Relacionado

- [Archivos](./06-archivos.md): subir y compartir.
- [Producción](./13-produccion.md): las variables de entorno.
- Código: `zenith-backend/src/traits/cdn/`.
