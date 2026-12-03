---
description: "Subir archivos desde una app o con la master key, con límites de tamaño y tipo, compartirlos con otros usuarios por su ACL y servirlos con URLs firmadas que caducan."
tipo: guia
---

# ¿Cómo subo, sirvo y comparto archivos?

Con `/files/:filename`, la ruta de Parse Server. Subir lo puede un usuario con sesión, desde el SDK de cliente, con
los límites de tamaño y tipo que fija la app, y la respuesta trae una URL firmada que vale una hora y se abre sin
cabeceras. Quien subió el archivo pide otra cuando caduca, y lo comparte con otros usuarios cambiando su ACL.
Descargar por nombre y borrar siguen siendo solo para la master key.

## Quién puede hacer qué

| Ruta                                             | Quién                                                                                                                                                                                                          |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /files/:filename`                          | Un usuario con sesión, una API key con el scope `files:write` o la master key. Sin credenciales, solo si la app pone `files.allowAnonymous: true`                                                              |
| `GET /files/:filename`                           | La master key                                                                                                                                                                                                  |
| `GET /zen/files/:filename/url` (URL firmada)     | La master key, para cualquier archivo; un usuario o una API key con `files:read`, para los archivos que su ACL le deja leer (los que subió). Un archivo que no puede leer responde 404, como uno que no existe |
| `PUT /zen/files/:filename/acl` (compartir)       | La master key; un usuario o una API key con `files:write`, si el ACL actual le deja escribir (quien lo subió). Si no puede ni leerlo, 404                                                                      |
| `GET /files/:objectId/:filename?expires=…&sig=…` | Quien tenga una URL firmada válida                                                                                                                                                                             |
| `DELETE /files/:filename`                        | La master key, como en Parse Server                                                                                                                                                                            |

`POST /files/:filename` figura como `public` para el router porque `allowAnonymous` lo puede abrir; la comprobación
de usuario, API key o master la hace su manejador, con la misma regla que una ruta `user`.

## Límites

Se configuran en `files`, en la configuración de la app (`zen.config.ts`):

```ts
files: {
  maxBytes: 20 * 1024 * 1024,           // por defecto, 10 MiB
  allowedTypes: ["image/png", "image/jpeg", "application/pdf"], // sustituye a la lista por defecto
  allowAnonymous: false,                // por defecto
},
```

- **`maxBytes`.** Se cuenta mientras llega el cuerpo, sin fiarse de `Content-Length`: al pasar el límite se corta
  la lectura y la respuesta es 413, así que una subida enorme nunca entra entera en memoria. Si `Content-Length` ya
  lo pasa, responde 413 sin leer nada.
- **`allowedTypes`.** Por defecto: `image/jpeg`, `image/png`, `image/gif`, `image/webp`, `image/avif`,
  `application/pdf`, `text/plain`, `audio/mpeg`, `audio/ogg`, `audio/wav`, `audio/webm`, `audio/mp4`, `video/mp4`,
  `video/webm` y `video/ogg`. Nada que un navegador muestre como página o ejecute: `text/html`, `image/svg+xml` o
  `application/javascript` solo entran si los pones en la lista tú.
- **El contenido tiene que ser lo que dice.** El tipo sale de `Content-Type`; si falta o es
  `application/octet-stream` (un `Blob` sin tipo), de la extensión del nombre. Para los formatos con firma (JPEG,
  PNG, GIF, WebP, AVIF, PDF, MP3, MP4, WebM, Ogg, WAV) los primeros bytes tienen que coincidir, y un contenido que
  empieza como HTML, SVG o XML se rechaza bajo cualquier tipo que no sea de marcado: un `image/png` que en realidad
  es una página sería un XSS almacenado en cuanto se sirviera.
- **Un valor inválido** (`maxBytes` que no es un entero positivo, un tipo que no es `tipo/subtipo`) para el arranque.

## Pasos

1. **Subir desde una app:** con el SDK de cliente y un usuario con sesión.

   ```ts
   import { ZenithFile } from "@zuccadev-labs/zenith-client";

   const file = await new ZenithFile("avatar.png", blob).save();
   console.log(file.name, file.url);
   ```

   **Con la master key**, los bytes tal cual con su `Content-Type`:

   ```bash
   curl -X POST http://localhost:1337/files/informe.pdf \
     -H "X-Parse-Application-Id: miapp" -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY" \
     -H "Content-Type: application/pdf" --data-binary @informe.pdf
   ```

   Responde 201 con `{ "name": "…", "url": "/files/<id>/<nombre>?expires=…&sig=…&appId=…" }` y la misma URL en
   `Location`, como Parse Server. La `url` es firmada: se abre sin cabeceras durante una hora. El nombre
   guardado lleva delante 32 caracteres aleatorios y un `_` (`3f9c…_informe.pdf`), y del nombre original solo quedan
   letras, dígitos, `.`, `_` y `-`, hasta 128 caracteres: dos subidas de `informe.pdf` no chocan, y nadie puede
   adivinar el nombre de un archivo ajeno. Detrás de un proxy que manda `X-Forwarded-Prefix`, la `url` empieza por ese
   prefijo.

   El registro de `_File` guarda en `metadata` el `owner` (el `objectId` del usuario que subió, o `null`), el nombre
   original y, si subió una API key, su id. Su ACL solo deja leer y escribir a ese usuario.

2. **Descargar:** `GET /files/<nombre guardado>`, con la master key.

3. **Compartir:** pide una URL firmada. `expiresIn` va en segundos, de 1 a 604800 (7 días); por defecto, 3600. Fuera
   de ese rango responde 400 con código 142, y un archivo que no existe, 404 con código 101.

   ```bash
   curl "http://localhost:1337/zen/files/<nombre guardado>/url?expiresIn=86400" \
     -H "X-Parse-Application-Id: miapp" -H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"
   ```

   Responde `{"url": "…", "expiresIn": 86400}`. La `url` es una ruta relativa al servidor:
   `/files/:objectId/:filename?expires=…&sig=…&appId=miapp`. Esa ruta es pública y lleva el Application ID en la
   query, así que un navegador la abre tal cual, sin cabeceras. Detrás de un proxy que manda `X-Forwarded-Prefix`
   (el servidor multi-app monta las apps bajo `/parse`), la ruta empieza por ese prefijo. El tope de 7 días es el
   mismo que el de las URLs prefirmadas de S3 (SigV4).

4. **Compartir con otros usuarios:** quien puede escribir el ACL del archivo lo sustituye. El ACL va en la forma de
   Parse (`read`/`write`), y las entradas válidas son `*`, un `objectId` de usuario o `role:Nombre`.

   ```bash
   curl -X PUT "http://localhost:1337/zen/files/<nombre guardado>/acl" \
     -H "X-Parse-Application-Id: miapp" -H "X-Parse-Session-Token: $SESION" \
     -H "Content-Type: application/json" \
     -d '{"ACL": {"<mi id>": {"read": true, "write": true}, "<id de Bob>": {"read": true}}}'
   ```

   Responde `{"name": "…", "ACL": {…}}` con el ACL guardado. Desde ahí Bob pide su propia URL firmada con
   `GET /zen/files/<nombre guardado>/url`, y un usuario que no está en el ACL sigue recibiendo 404. Quien solo puede
   leer no lo vuelve a compartir: 403 con código 119. Un ACL mal formado responde 400 con código 123. El ACL nuevo
   sustituye al anterior entero: si quitas tu propio `write`, solo la master key lo puede volver a cambiar.

5. **Borrar:** `DELETE /files/<nombre guardado>`, con la master key.

## Dónde se guardan

El contenido va al disco, en `ZENITH_FILES_DIR` (por defecto `./.zenith-storage`), con un nombre aleatorio. El
registro va a la clase `_File` de la base de datos. En varias réplicas, esa carpeta tiene que ser compartida.

El motor también compone un adaptador S3 para RustFS (pieza `objectStorage`), pero `/files` no lo usa hoy.

## Triggers

`Zen.Cloud.beforeSaveFile`, `afterSaveFile`, `beforeDeleteFile` y `afterDeleteFile` se ejecutan alrededor de la
subida y el borrado, como en Parse Server. Corren después de las comprobaciones de tamaño y tipo.

## Problemas frecuentes

| Síntoma                                                          | Causa                                                                                                                           | Solución                                                                                         |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 401 `{ "code": 209 }` al subir                                   | Sin sesión, API key ni master key                                                                                               | Iniciar sesión antes de `save()`, o `files.allowAnonymous: true` si de verdad lo quieres abierto |
| 403 `{ "code": 119 }` al subir con una API key                   | La key no tiene `files:write`                                                                                                   | Darle ese scope                                                                                  |
| 413 `{ "code": 130 }`                                            | El archivo pasa de `files.maxBytes`                                                                                             | Subir el límite o reducir el archivo                                                             |
| 415 `{ "code": 130 }`                                            | Tipo fuera de `files.allowedTypes`, sin tipo ni extensión, o contenido que no coincide con su tipo                              | Mandar el `Content-Type` correcto o añadir el tipo a la lista                                    |
| 400 `{ "code": 122 }`                                            | El nombre no deja nada usable (`....`, solo símbolos)                                                                           | Usar un nombre con letras o dígitos                                                              |
| 403 `{ "code": 119, "error": "Invalid or expired signed URL." }` | Firma inválida, URL caducada o archivo que no existe. La respuesta es la misma en los tres casos para que la URL no revele nada | Pedir otra URL                                                                                   |
| Las URLs firmadas dejan de valer al reiniciar                    | Falta `FILE_SIGNING_KEY`                                                                                                        | Fijarla, igual en todas las réplicas                                                             |

## Lo que falta

- Que un usuario borre sus propios archivos sin la master key: hoy lo hace un backend de confianza, o una función
  de Cloud Code con `useMasterKey` que compruebe el ACL antes.
- Cuotas por usuario: el límite es por archivo, y el de peticiones por IP es el global del servidor.

## Relacionado

- [Acceso y API keys](./04-acceso-y-api-keys.md).
- [Lo que falta](../development/10-lo-que-falta.md).
