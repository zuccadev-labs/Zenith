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

**Metadatos y etiquetas propios.** Con el SDK de Parse, `file.addMetadata("origen", "móvil")` y `file.addTag("tipo", "factura")`
antes de guardar. Con `fetch`, la cabecera `Zen-File-Data`: `{"metadata": {"origen": "movil"}, "tags": {"tipo": "factura"}}`, en
ASCII. Son textos, números o booleanos: 50 de cada como mucho y 8 KB en total; si no, la subida responde 400 (130). Vuelven en
[tu lista de archivos](#los-archivos-de-cada-usuario), y los triggers los ven en `file.metadata.custom` y `file.metadata.tags`.
No llegan al bucket, ni los lleva una subida por partes.

Sin credenciales, la subida responde 401 con el código 209. Si de verdad quieres subidas anónimas, pon
`files.allowAnonymous: true`.

## Subir archivos grandes por partes

Un vídeo de varios GiB por una conexión mala no puede empezar de cero en cada corte. `ZenithUpload` lo manda por partes y
sigue desde el último byte que tiene el servidor, también si el servidor se reinicia o si responde otra réplica:

```ts title="SDK"
import { ZenithUpload } from "@zuccadev-labs/zenith-client";

const upload = new ZenithUpload("video.mp4", blob, {
  onProgress: ({ loaded, total }) => (bar.value = loaded / total),
});
const { name, url } = await upload.start(); // pause(), resume() y cancel() mientras tanto
post.set("video", upload.toJSON());
```

Tras un corte lo intenta de nuevo solo, con esperas cada vez más largas. Para seguir después de recargar la página, guarda
`upload.id` cuando empiece y pásalo como `id` con el mismo archivo.

Por debajo es el protocolo abierto [tus 1.0.0](https://tus.io/protocols/resumable-upload), con las extensiones `creation`,
`expiration` y `termination`, así que también sirve cualquier cliente de tus con `/zen/uploads` como dirección y las
cabeceras de Parse:

| Petición                  | Qué hace                                                                                                                                                |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /zen/uploads`       | Empieza una. `Upload-Length` es el tamaño y `Upload-Metadata`, `filename` y `filetype` en base64. Su dirección vuelve en `Location`                     |
| `PATCH /zen/uploads/:id`  | Añade bytes desde `Upload-Offset`, con `Content-Type: application/offset+octet-stream`. Con el último crea el archivo: `Zen-File-Name` y `Zen-File-Url` |
| `HEAD /zen/uploads/:id`   | Dice por dónde va (`Upload-Offset`) y, si ya terminó, el archivo                                                                                        |
| `DELETE /zen/uploads/:id` | La cancela y borra lo que llegó. Si ya terminó, borra el archivo, si su ACL te deja escribirlo                                                          |

Puede empezar una quien puede subir un archivo, y solo quien la empezó, con el mismo cliente (`Zen-Tenant-Id`), sigue con
ella: para los demás responde 404. El archivo no existe hasta el último byte; entonces pasa las mismas comprobaciones y los
mismos triggers que una subida normal. Lo que llega se guarda donde los demás archivos: en la carpeta, o como subida por
partes en el bucket.

```ts title="zen.config.ts"
files: {
  resumable: {
    maxBytes: 5 * 1024 ** 3, // por defecto, files.maxBytes
    maxUnfinished: 20, // a la vez, por usuario, API key o dirección si es anónima
    expiresHours: 24, // sin avanzar, y se borra
  },
},
```

`resumable: false` las apaga. Una subida de más da 413; demasiadas sin terminar, 429 con el código 155; y una caducada, 410
hasta que se borra (se limpia al arrancar y cada 10 minutos).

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
  el límite. El contenido pasa al disco o al bucket según llega y se sirve igual, así que con un `maxBytes` de varios
  GiB cada subida ocupa unos MiB de memoria. La excepción es la subida en base64 del SDK de JavaScript de Parse, que va
  entera en memoria: 100 MiB como máximo.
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

| Ruta                                             | Quién                                   |
| ------------------------------------------------ | --------------------------------------- |
| `GET /files/:objectId/:filename?expires=…&sig=…` | Quien tenga una URL firmada válida      |
| `GET /files/:filename`                           | La master key                           |
| `DELETE /files/:filename`                        | La master key                           |
| `GET /zen/files/:filename/url`                   | Quien puede leer el archivo por su ACL  |
| `PUT /zen/files/:filename/acl`                   | Quien puede escribirlo por su ACL       |
| `GET /zen/files`                                 | Un usuario o una API key: los que subió |
| `DELETE /zen/files/:filename`                    | Quien puede escribirlo por su ACL       |

Una API key necesita `files:read` para listar o pedir una URL y `files:write` para subir, borrar o cambiar el ACL.

:::note[Diferente de Parse]

En Parse, la URL de un archivo es pública para siempre. En Zenith, descargar por nombre es de la master key; el
acceso público es siempre una URL firmada que caduca, y un archivo es solo de quien lo sube salvo
`files.publicRead: true` o un ACL que lo comparta. Con la pieza [`cdn`](./27-cdn.md), un archivo público sí tiene una
URL que no caduca, en tu CDN.

:::

### Los archivos de cada usuario

```ts title="SDK"
const files = await ZenithFile.list({ limit: 50 }); // los que subió, del más nuevo al más antiguo
await ZenithFile.delete(files[0].name);
```

`GET /zen/files` da los que subió quien pregunta, un usuario o una API key; con la master key, todos. `limit` va de 1 a 1000
(100 por defecto) y `skip` salta los primeros. `DELETE /zen/files/:filename` borra uno que la ACL te deja escribir: responde
404 si no lo ves y 403 con el código 119 si solo lo puedes leer. Corren los mismos triggers que con la master key.

Una API key llega siempre a lo que subió ella, aunque no esté en la ACL, y no a lo de otra key. No hay cuotas por usuario: el
límite es por archivo.

### Si vienes de Firebase o de Supabase

| Allí                                    | Aquí                                                                                                    |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Bucket privado                          | Lo normal: un archivo solo lo lee quien lo subió                                                        |
| Bucket público                          | `files.publicRead: true`, o `*` en la ACL del archivo                                                   |
| Reglas por usuario (`request.auth.uid`) | La ACL de cada archivo: usuarios y roles                                                                |
| Reglas por ruta o carpeta               | No hay carpetas. Las condiciones propias al subir o borrar van en `beforeSaveFile` y `beforeDeleteFile` |
| Archivos por organización               | La pieza `multiTenant` ([Archivos de un cliente](#archivos-de-un-cliente))                              |
| `createSignedUrl`                       | `ZenithFile.signedUrl`, 7 días como máximo                                                              |

Una URL firmada no se puede retirar antes de que caduque, salvo borrando el archivo. Para algo delicado, pídela corta.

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
tiene que ser compartida, o usa un bucket; y `FILE_SIGNING_KEY`, igual en todas
([Producción](./13-produccion.md#varias-réplicas)).

### En un bucket S3

Con `files.s3`, el contenido va a un bucket de cualquier servidor S3: AWS S3, Cloudflare R2, MinIO, RustFS… El bucket
tiene que existir y ser privado; Zenith no lo crea, y las descargas siguen pasando por Zenith, que comprueba quién puede
leer.

```ts title="zen.config.ts"
files: {
  maxBytes: 2 * 1024 ** 3,
  s3: {
    bucket: "mi-app-archivos",
    endpoint: "https://<cuenta>.r2.cloudflarestorage.com", // sin él, AWS S3
    region: "auto", // la de tu bucket; obligatoria en AWS
  },
},
```

| Opción            | Variable                     | Por defecto                                                               |
| ----------------- | ---------------------------- | ------------------------------------------------------------------------- |
| `bucket`          | `ZENITH_FILES_S3_BUCKET`     | Obligatorio                                                               |
| `endpoint`        | `ZENITH_FILES_S3_ENDPOINT`   | AWS S3                                                                    |
| `region`          | `ZENITH_FILES_S3_REGION`     | `us-east-1` con `endpoint`; obligatoria en AWS                            |
| `prefix`          | `ZENITH_FILES_S3_PREFIX`     | `<appId>/`, así varias apps comparten un bucket                           |
| `forcePathStyle`  | `ZENITH_FILES_S3_PATH_STYLE` | `true` con `endpoint` (`host/bucket/…`); `false` en AWS (`bucket.host/…`) |
| `credentials.env` | —                            | `ZENITH_FILES_S3`: el principio de las variables de abajo                 |

Las variables solo cuentan si la configuración no tiene `files.s3`. Las credenciales no van en la configuración: se leen de
`ZENITH_FILES_S3_ACCESS_KEY_ID` y `ZENITH_FILES_S3_SECRET_ACCESS_KEY`, y `ZENITH_FILES_S3_SESSION_TOKEN` si son
temporales. En AWS puedes no darlas: se usa la cadena del SDK de AWS (`AWS_*`, el rol de la máquina o del pod). Dales
permiso solo sobre ese bucket: leer, escribir y borrar objetos, y abortar subidas por partes.

- **Al activarlo** sobre una app que ya tiene archivos, los nuevos van al bucket y los anteriores se siguen leyendo de la
  carpeta: no la borres. Cambiar `bucket` o `prefix` no mueve lo que ya hay.
- **Si el bucket no responde**, subir y descargar dan 503 con el código 130, y el log dice por qué sin mostrar las
  credenciales. Una configuración inválida o sin credenciales detiene el arranque.
- **Un corte del servidor a mitad de una subida** normal puede dejar partes sueltas en el bucket. Pon una regla de ciclo de
  vida que borre las subidas incompletas, con más días que `files.resumable.expiresHours`.

### El bucket de cada organización

Si tu app da servicio a varias organizaciones ([`multiTenant`](./20-micro-apps.md)), cada una puede guardar sus archivos en
un bucket suyo. Lo mueve `engine-storage`, un motor de syncbin:

```ts title="zen.config.ts"
files: { tenantStorage: true }, // o { libDir, allowHosts }
// entorno: ZENITH_CHANNEL_SECRETS_KEY (32 caracteres o más) y SYNCBIN_LIB_DIR, la carpeta con la biblioteca del motor
```

Sin el motor, Zenith no arranca. La organización crea el bucket y una clave que solo pueda listar, leer, escribir y borrar
objetos en él, y abortar subidas por partes. Tú los guardas desde su ficha en el
[panel del negocio](./64-clientes-y-dinero.md#el-almacén-de-archivos-de-un-cliente), con la master key en
`PUT /zen/files/tenants/<tenantId>/bucket`, o desde una función tuya. **`Zen.Files.tenants` no comprueba permisos: hazlo tú
antes**:

```ts
Zen.Cloud.define("guardar_bucket", async (req) => {
  await exigirAdministrador(req); // tu comprobación
  return await Zen.Files.tenants.set(req.tenantId!, {
    bucket: String(req.params.bucket),
    endpoint: req.params.servidor as string | undefined, // https://host; sin él, AWS S3
    region: req.params.region as string | undefined, // obligatoria en AWS; Cloudflare R2 usa "auto"
    accessKeyId: String(req.params.id),
    secretAccessKey: String(req.params.secreto),
  });
}, { requireUser: true });
```

- **Antes de guardar se prueba**: escribe, lee y borra un objeto. Si algo falla responde 400, con el motivo en `reason`
  (`bucket_bad_key`, `bucket_request_refused`…), y no cambia nada.
- **La clave** se guarda cifrada y no vuelve a salir. Sin `accessKeyId` ni `secretAccessKey` se conserva la que hay, salvo que
  cambien el bucket o la dirección.
- **Qué va a ese bucket:** lo que se suba desde entonces con esa organización en la petición, por `/files` o por partes, y las
  [variantes de sus imágenes](./47-imagenes.md), en `<appId>/<tenantId>/`. Lo que ya tenía se queda donde está.
- **Qué no va:** las grabaciones de llamadas, los objetos R2 de las celdas y lo que se recupera de una copia. Todo eso sigue
  en el sitio del proyecto.
- **Cambiar de bucket o quitarlo** responde 409 mientras tenga archivos en él: bórralos antes. Cambiar solo la clave se puede
  siempre.
- **Al borrar la organización** se borra su clave y, con `eraseData=true`, también sus archivos. Si su bucket ya no nos deja
  entrar, el borrado sigue y el log dice qué contenidos se quedan allí. Sin `eraseData`, los registros de sus archivos se
  quedan, pero ya no se pueden descargar.
- **La red:** la dirección la escribe la organización, así que solo se conecta a direcciones públicas con `https`. Para un
  servidor de tu red, ponlo tú en `allowHosts: ["http://10.0.0.5:9000"]`.
- **La velocidad:** cada trozo pasa por un archivo temporal, con 4 llamadas a la vez por organización y 12 por proceso. Las
  demás esperan.

La pieza `objectStorage` (`RUSTFS_URI`) es otra cosa: un adaptador S3 para el código del motor, que `/files` no usa.

## Triggers

`Zen.Cloud.beforeSaveFile`, `afterSaveFile`, `beforeDeleteFile` y `afterDeleteFile` corren alrededor de la subida y
el borrado, como en Parse Server, después de comprobar tamaño y tipo ([Cloud Code](./07-cloud-code.md)). Al subir reciben
`file`, `fileSize`, `user` y `master`. `beforeSaveFile` recibe también el contenido, que en ese momento ya está guardado
pero nadie puede leer; si lanza un error, se borra y la subida responde 400 con el código 142:

```ts
Zen.Cloud.beforeSaveFile(async (req) => {
  for await (const chunk of await req.stream()) scanner.update(chunk); // cualquier tamaño, sin cargarlo entero
  if (scanner.infected()) throw new Error("El archivo no pasa el antivirus.");
});
```

`req.data` tiene los bytes completos hasta 32 MiB. En un archivo mayor, leer `req.data` lanza un error y rechaza la subida:
usa `req.stream()`.

## Problemas frecuentes

| Síntoma                                    | Causa                                            | Solución                                           |
| ------------------------------------------ | ------------------------------------------------ | -------------------------------------------------- |
| 401 `{ "code": 209 }` al subir             | Sin sesión, API key ni master key                | Iniciar sesión antes de `save()`                   |
| 403 `{ "code": 119 }` al subir con API key | La key no tiene `files:write`                    | Darle ese scope                                    |
| 413 `{ "code": 130 }`                      | El archivo pasa de `files.maxBytes`              | Subir el límite o reducir el archivo               |
| 415 `{ "code": 130 }`                      | Tipo no permitido o contenido que no coincide    | Mandar el `Content-Type` correcto o añadir el tipo |
| 429 `{ "code": 155 }` en `/zen/uploads`    | Demasiadas subidas por partes sin terminar       | Terminarlas o cancelarlas                          |
| 503 `{ "code": 130 }`                      | El bucket no responde o rechaza                  | Mirar el log (`[Files] …`) y las credenciales      |
| 400 `{ "code": 122 }`                      | El nombre no deja nada usable (`....`)           | Usar letras o dígitos en el nombre                 |
| 403 `Invalid or expired signed URL.`       | Firma mala, URL caducada o archivo que no existe | Pedir otra URL                                     |
| Las URLs dejan de valer al reiniciar       | Falta `FILE_SIGNING_KEY`                         | Fijarla, igual en todas las réplicas               |

La respuesta a una URL inválida es la misma en los tres casos, para que la URL no revele si el archivo existe.

## Relacionado

- [Seguridad](./05-seguridad.md): ACL y API keys.
- [Imágenes](./47-imagenes.md): servirlas redimensionadas y en WebP o AVIF.
- Código: `zenith-backend/src/traits/storage/storage.trait.ts`, `zenith-backend/src/traits/storage/resumable.ts`, `zenith-backend/src/traits/storage/tenant-connections.ts` y `zenith-backend/src/adapters/storage/s3-content.ts`.

## Lo que no he comprobado

`files.s3` y `files.tenantStorage` están probados contra RustFS 1.1.0. Las direcciones que genera para AWS S3 y Cloudflare R2 están comprobadas, pero
no he subido archivos a ninguno de los dos, ni a MinIO.

Las subidas por partes están probadas con `ZenithUpload` y con `tus-js-client` 4.3.1 desde Node, matando el servidor a mitad
de 120 MiB, en disco y en RustFS. No las he probado desde un navegador, desde un móvil ni detrás de un proxy.
