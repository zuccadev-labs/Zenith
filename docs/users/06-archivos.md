---
description: "Subir archivos desde una app con límites de tamaño y tipo, servirlos con URLs firmadas que caducan y compartirlos con otros usuarios por su ACL."
tipo: guia
---

# Archivos

Tus usuarios suben archivos con `ZenithFile` o con `POST /files/:filename`, como en Parse Server. Cada subida
devuelve una URL absoluta y firmada: un enlace que se abre sin cabeceras durante una hora, así que `file.url`
sirve en un `<img>`. Cada vez que lees un objeto que apunta al archivo, la respuesta trae una URL nueva, si puedes
leer el archivo.

## Subir un archivo

Hace falta una sesión de usuario, una API key con el scope `files:write` o la master key.

```ts title="SDK"
import { ZenithFile } from "@zuccadev-labs/zenith-client";

const file = await new ZenithFile("avatar.png", blob).save();
console.log(file.name, file.url);
```

```bash title="curl"
curl -X POST http://localhost:1409/files/avatar.png \
  -H "X-Parse-Application-Id: miapp" -H "X-Parse-Session-Token: $SESSION" \
  -H "Content-Type: image/png" --data-binary @avatar.png
```

Responde 201, con la misma `url` en la cabecera `Location`:

```json
{
  "name": "3f9c…_avatar.png",
  "url": "https://api.example.com/parse/files/6750c3…/3f9c…_avatar.png?expires=…&sig=…&appId=miapp"
}
```

- **`name`** es el nombre guardado: 32 caracteres aleatorios, `_` y tu nombre limpio (letras, dígitos, `.`, `_` y `-`,
  hasta 128). Dos subidas de `avatar.png` no chocan, y nadie adivina el nombre de un archivo ajeno.
- **`url`** es absoluta y caduca en una hora o algo más: la caducidad se redondea al cuarto de hora siguiente,
  para que dos lecturas seguidas den la misma URL. Ninguna caché guarda esa respuesta (`private, no-store`). Empieza por
  `publicServerURL` si tu app lo fija (`"https://api.example.com/parse"`, con la ruta de montaje); si no, por el
  origen al que llegó la petición y el prefijo de `X-Forwarded-Prefix`. En producción, detrás de un proxy que
  termina TLS, fija `publicServerURL`: sin él la URL puede salir con `http://`, y el servidor lo avisa al arrancar.

Sin credenciales, la subida responde 401 con el código 209. Si de verdad quieres subidas anónimas, pon
`files.allowAnonymous: true`.

## Enlazar un archivo desde un objeto

Guarda `file.toJSON()` en un campo: `todo.set("attachment", file.toJSON())`. Al leer el objeto (`GET /classes`,
`/batch`, `include`), Zenith cambia la `url` de cada campo `{"__type": "File"}`, como hace Parse Server:

- **Si quien lee puede leer el archivo** por su ACL, recibe una URL firmada nueva.
- **Si no**, el campo vuelve con su `name` y sin `url`. La `url` guardada en el objeto nunca se devuelve, así que
  escribir en tu objeto el nombre de un archivo ajeno no da nada que descargar.

Por defecto un archivo es solo de quien lo sube, así que los demás lectores de un objeto público no ven su URL.
Para un archivo público, como el avatar de un perfil, compártelo con `*`
([Compartir con otros usuarios](#compartir-con-otros-usuarios)), o pon `files.publicRead: true` para que todas las
subidas nuevas sean públicas, como en Parse.

### ¿Por qué URLs firmadas?

Parse sirve cada archivo a quien conozca su URL, para siempre. Elegí URLs firmadas que caducan porque mantienen lo
que necesita un SDK de Parse (una `url` que se abre sin cabeceras en un `<img>`) sin que una URL filtrada en un log,
un correo o el historial del navegador abra el archivo para siempre. Renovarla al leer el objeto evita guardar URLs
que caducan dentro de los datos, y comprobar el ACL del archivo en ese momento impide usar un objeto propio para
conseguir la URL de un archivo ajeno.

## Límites de tamaño y tipo

Los fijas en `files`, en `zen.config.ts`:

```ts
files: {
  maxBytes: 20 * 1024 * 1024, // por defecto, 10 MiB
  allowedTypes: ["image/png", "image/jpeg", "application/pdf"], // sustituye a la lista por defecto
  allowAnonymous: false, // por defecto
  publicRead: false, // por defecto; true hace públicas las subidas nuevas, como en Parse
},
```

| Opción           | Por defecto                                       | Al pasarlo |
| ---------------- | ------------------------------------------------- | ---------- |
| `maxBytes`       | 10 MiB                                            | 413, 130   |
| `allowedTypes`   | Imágenes, PDF, texto plano, audio y vídeo comunes | 415, 130   |
| `allowAnonymous` | `false`                                           | 401, 209   |

- **Tamaño.** Se cuenta mientras llegan los bytes, sin fiarse de `Content-Length`: una subida enorme se corta al pasar
  el límite y nunca entra entera en memoria.
- **Tipos por defecto:** `image/jpeg`, `image/png`, `image/gif`, `image/webp`, `image/avif`, `application/pdf`,
  `text/plain`, `audio/mpeg`, `audio/ogg`, `audio/wav`, `audio/webm`, `audio/mp4`, `video/mp4`, `video/webm` y
  `video/ogg`. `text/html`, `image/svg+xml` o `application/javascript` solo entran si los añades tú, porque un
  navegador los mostraría como página o los ejecutaría.
- **El contenido tiene que ser lo que dice.** El tipo sale de `Content-Type`, o de la extensión si falta o es
  `application/octet-stream`. En los formatos con firma (JPEG, PNG, GIF, WebP, AVIF, PDF, MP3, MP4, WebM, Ogg, WAV),
  los primeros bytes tienen que coincidir. Un archivo que empieza como HTML, SVG o XML se rechaza con cualquier otro
  tipo: un `image/png` que en realidad es una página sería un ataque XSS en cuanto se sirviera.
- **Un valor inválido** en la configuración (un `maxBytes` que no es un entero positivo, un tipo sin la forma
  `tipo/subtipo`) detiene el arranque.

## Pedir otra URL firmada

Cuando la URL caduca, su dueño pide otra. `expiresIn` va en segundos, de 1 a 604 800 (7 días); por defecto, 3600.

```bash title="curl"
curl "http://localhost:1409/zen/files/3f9c…_avatar.png/url?expiresIn=86400" \
  -H "X-Parse-Application-Id: miapp" -H "X-Parse-Session-Token: $SESSION"
```

```json
{
  "url": "https://api.example.com/parse/files/6750c3…/3f9c…_avatar.png?expires=…&sig=…&appId=miapp",
  "expiresIn": 86400
}
```

La URL lleva el Application ID en la query, así que un navegador la abre tal cual. Un `expiresIn` fuera de rango
responde 400 con el código 142. Un archivo que no existe, o que tu ACL no te deja leer, responde 404 con el código
101: no se distingue uno del otro.

## Compartir con otros usuarios

Al subirlo, el archivo solo lo lee y lo cambia quien lo subió. Para compartirlo, sustituye su ACL; las entradas
válidas son `*`, un `objectId` de usuario o `role:Nombre`.

```bash title="curl"
curl -X PUT "http://localhost:1409/zen/files/3f9c…_avatar.png/acl" \
  -H "X-Parse-Application-Id: miapp" -H "X-Parse-Session-Token: $SESSION" \
  -H "Content-Type: application/json" \
  -d '{"ACL": {"<tu id>": {"read": true, "write": true}, "<id de Bob>": {"read": true}}}'
```

Responde `{"name": "…", "ACL": {…}}`. Desde ahí Bob pide su propia URL firmada con `GET /zen/files/:filename/url`.

- El ACL nuevo sustituye al anterior entero: si quitas tu propio `write`, solo la master key lo vuelve a cambiar.
- Quien solo puede leer no lo comparte: 403 con el código 119.
- Un ACL mal formado responde 400 con el código 123.

## Descargar y borrar

| Ruta                                             | Quién                                  |
| ------------------------------------------------ | -------------------------------------- |
| `GET /files/:objectId/:filename?expires=…&sig=…` | Quien tenga una URL firmada válida     |
| `GET /files/:filename`                           | La master key                          |
| `DELETE /files/:filename`                        | La master key                          |
| `GET /zen/files/:filename/url`                   | Quien puede leer el archivo por su ACL |
| `PUT /zen/files/:filename/acl`                   | Quien puede escribirlo por su ACL      |

Una API key necesita `files:read` para pedir una URL y `files:write` para subir o cambiar el ACL.

:::note[Diferente de Parse]

En Parse, la URL de un archivo es pública para siempre. En Zenith, descargar por nombre es de la master key; el
acceso público es siempre una URL firmada que caduca, y un archivo es solo de quien lo sube salvo
`files.publicRead: true` o un ACL que lo comparta. Con la pieza [`cdn`](./27-cdn.md), un archivo público sí tiene una
URL que no caduca, en tu CDN.

:::

Para que un usuario borre sus propios archivos, escribe una función de Cloud Code con `requireUser: true` que
compruebe el ACL del archivo y lo borre con la master key. No hay cuotas por usuario: el límite es por archivo.

## Archivos de un cliente

Con la pieza `multiTenant` ([Micro-apps](./20-micro-apps.md)), un archivo guarda el cliente de la petición que lo subió,
en `tenantId`. Desde entonces:

- Solo llegan a él las peticiones de ese cliente y la master key. Ana es miembro de `acme` y de `zeta`: el archivo que
  subió para `acme` no tiene `url` cuando lee sus datos como `zeta`, ni sin `Zen-Tenant-Id`, aunque su ACL la nombre.
- Un archivo público (`"*": { "read": true }`) lo lee cualquiera, también fuera del cliente.
- `zen tenants delete --id acme --yes --erase-data` borra también sus archivos.

Un archivo subido sin cliente, o antes de la 0.8.0, no lleva `tenantId` y solo depende de su ACL. Una URL firmada ya
entregada vale hasta que caduca, la pida quien la pida.

## Dónde se guardan

El contenido va al disco, a `ZENITH_FILES_DIR` (por defecto `./.zenith-storage`), con un nombre aleatorio. El
registro, con el dueño y el nombre original en `metadata`, va a la clase `_File`. Con varias réplicas, esa carpeta
tiene que ser compartida, y `FILE_SIGNING_KEY` igual en todas ([Producción](./13-produccion.md#varias-réplicas)).

El motor trae también un adaptador S3 para RustFS (la pieza `objectStorage`), pero `/files` no lo usa hoy.

## Triggers

`Zen.Cloud.beforeSaveFile`, `afterSaveFile`, `beforeDeleteFile` y `afterDeleteFile` corren alrededor de la subida y
el borrado, como en Parse Server, después de comprobar tamaño y tipo ([Cloud Code](./07-cloud-code.md)).

## Problemas frecuentes

| Síntoma                                    | Causa                                            | Solución                                           |
| ------------------------------------------ | ------------------------------------------------ | -------------------------------------------------- |
| 401 `{ "code": 209 }` al subir             | Sin sesión, API key ni master key                | Iniciar sesión antes de `save()`                   |
| 403 `{ "code": 119 }` al subir con API key | La key no tiene `files:write`                    | Darle ese scope                                    |
| 413 `{ "code": 130 }`                      | El archivo pasa de `files.maxBytes`              | Subir el límite o reducir el archivo               |
| 415 `{ "code": 130 }`                      | Tipo no permitido o contenido que no coincide    | Mandar el `Content-Type` correcto o añadir el tipo |
| 400 `{ "code": 122 }`                      | El nombre no deja nada usable (`....`)           | Usar letras o dígitos en el nombre                 |
| 403 `Invalid or expired signed URL.`       | Firma mala, URL caducada o archivo que no existe | Pedir otra URL                                     |
| Las URLs dejan de valer al reiniciar       | Falta `FILE_SIGNING_KEY`                         | Fijarla, igual en todas las réplicas               |

La respuesta a una URL inválida es la misma en los tres casos, para que la URL no revele si el archivo existe.

## Relacionado

- [Seguridad](./05-seguridad.md): ACL y API keys.
- Código: `zenith-backend/src/traits/storage/storage.trait.ts`.
