---
description: "Un CMS con panel de edición y API: tipos de contenido con campos validados, borradores y versión publicada, historial, publicación programada, idiomas, referencias, búsqueda por palabras, enlaces de vista previa y una API pública de lectura."
tipo: guia
---

# ¿Cómo publico contenido con borradores, versiones e idiomas?

Con la pieza `cms`. Defines un tipo de contenido (un artículo, una página, los ajustes de un sitio), tus editores
escriben entradas en borrador y tu web lee por una API pública solo lo publicado. Cambiar el borrador de algo ya
publicado no toca lo que ve el público hasta que se publica otra vez.

Tus editores pueden usar el [panel del negocio](./62-contenidos.md), [el que trae el motor](#el-panel-de-edición) o el
que hagas tú con la API. Viene apagada y
necesita MongoDB.

```ts
createZenithApp({
  // …
  features: { cms: true },
});
```

## Un ejemplo completo

Las llamadas de editor van con la sesión de un usuario cuyo rol tenga los permisos `cms:*`, o con la master key desde
el propio servidor. Todas llevan `X-Parse-Application-Id`.

1. Define el tipo:

   ```bash
   curl -X POST http://localhost:1409/zen/cms/types \
     -H "X-Parse-Application-Id: myApp" -H "X-Parse-Session-Token: r:…" \
     -H "Content-Type: application/json" \
     -d '{
       "name": "post",
       "public": true,
       "locales": ["es", "en"], "defaultLocale": "es",
       "slugFrom": "title",
       "fields": [
         {"name": "title", "type": "String", "required": true, "localized": true},
         {"name": "body", "type": "RichText", "localized": true},
         {"name": "views", "type": "Number"},
         {"name": "notes", "type": "String", "private": true}
       ]
     }'
   ```

2. Crea una entrada. Nace en borrador:

   ```bash
   curl -X POST http://localhost:1409/zen/cms/entries \
     -H "X-Parse-Application-Id: myApp" -H "X-Parse-Session-Token: r:…" \
     -H "Content-Type: application/json" \
     -d '{"type": "post", "fields": {"title": {"es": "Hola mundo", "en": "Hello world"}, "notes": "revisar"}}'
   ```

3. Publícala con el `objectId` de la respuesta:

   ```bash
   curl -X POST http://localhost:1409/zen/cms/entries/ID/publish \
     -H "X-Parse-Application-Id: myApp" -H "X-Parse-Session-Token: r:…"
   ```

4. Léela sin sesión:

   ```bash
   curl "http://localhost:1409/zen/cms/content/post/hello-world?locale=en" \
     -H "X-Parse-Application-Id: myApp"
   ```

   ```json
   {
     "objectId": "…",
     "type": "post",
     "locale": "en",
     "slug": "hello-world",
     "fields": { "title": "Hello world" },
     "publishedAt": "2026-12-24T10:00:00.000Z",
     "firstPublishedAt": "2026-12-24T10:00:00.000Z"
   }
   ```

   `notes` no sale: es `private`.

## Tipos de contenido

Los tipos son del proyecto y los comparten todos los clientes. Los campos usan los tipos de los objetos
personalizados de la pieza `metadata`, más `File`:

| Tipo                    | Valor                                                                                    |
| ----------------------- | ---------------------------------------------------------------------------------------- |
| `String`, `Text`        | Texto de hasta 1000 y 100 000 caracteres; `maxLength` lo baja                            |
| `RichText`, `JSON`      | El JSON de tu editor, guardado y devuelto tal cual                                       |
| `Number`, `Boolean`     | Número finito, `true` o `false`                                                          |
| `Date`, `DateTime`      | `2026-12-24`; fecha y hora ISO 8601 con zona, que se guarda en UTC                       |
| `Email`, `URL`          | Un correo; una URL `http` o `https`                                                      |
| `Select`, `MultiSelect` | Uno o varios de `options` (`[{ "value": "a", "label": "A" }]`)                           |
| `Array`                 | Lista de textos de 1 a 200 caracteres                                                    |
| `Pointer`, `Relation`   | El `objectId` de otra entrada, o una lista; `targetClass` es el tipo al que apuntan      |
| `File`                  | `{ "__type": "File", "name": "…" }`, un archivo ya subido ([Archivos](./06-archivos.md)) |

Un campo admite `required` (se exige al publicar, en el idioma por defecto), `localized` (un valor por idioma) y
`private` (solo para editores). El tipo admite:

- `public`: si la API pública lo sirve. Por defecto `false`.
- `singleton`: una sola entrada, para los ajustes de un sitio. No lleva slug salvo que pongas `"slug": true`.
- `slugFrom`: el campo del que sale el slug al publicar, si no lo has puesto tú. No puede ser `private`.

`PUT /zen/cms/types/:type` sustituye la definición entera. Con entradas ya creadas no se puede cambiar el tipo de un
campo, `localized`, `targetClass`, `singleton`, `slug` ni `defaultLocale`. Quitar un campo, o hacerlo `private`, lo
retira al momento también de lo publicado.

## Borradores, publicación y versiones

- `PUT /zen/cms/entries/:objectId` cambia solo los campos que nombras; `null` borra uno. Manda el `rev` que leíste y
  recibirás un 409 si alguien la cambió antes; sin `rev`, gana el último.
- `POST …/publish` publica el borrador y `POST …/unpublish` lo retira sin perder nada. `status` dice cómo está:
  `draft`, `published` o `modified` (publicada, con cambios en el borrador). En el contenido del proyecto, `names` trae
  el nombre de quien la escribió y la publicó.
- `GET …/versions` lista las versiones publicadas. Se guardan las 50 últimas (`cms.maxVersions`, hasta 500).
- `POST …/versions/:version/restore` copia una al borrador. No publica: eso es otra llamada.
- `GET …/preview` devuelve el borrador con la forma de la API pública, para quien tenga `cms:read`. Para quien no
  tiene cuenta, crea un [enlace](#enseñar-un-borrador-a-quien-no-tiene-cuenta).

El slug es único por tipo, idioma y cliente, también frente a borradores: si ya está cogido, la respuesta es 409 con
el código 137.

## El panel de edición

```ts
createZenithApp({
  // …
  features: { cms: true },
  cms: { panel: true },
});
```

Ábrelo en `/zen/cms/panel` (con varias apps en un servidor, `/zen/cms/panel?appId=myApp`) y entra con una cuenta que
tenga `cms:read`. Cada uno ve los botones de lo que puede hacer.

- **Tipos de contenido:** quien tenga `cms:types` los crea y los cambia en «Tipos de contenido». Cuando un tipo ya
  tiene entradas, el panel no deja tocar lo que guarda cada campo ni qué campos se traducen.
- **Hace:** buscar y editar entradas en todos los idiomas, subir archivos, publicar, retirar, programar, volver a una
  versión y crear enlaces de vista previa. Con clientes, se elige de cuál es el contenido.
- **Entrar:** con contraseña o, si tienes `engineAuth.passkeys`, con una
  [llave de acceso](./04-usuarios-y-sesiones.md#llaves-de-acceso-passkeys). Como segundo factor vale esa llave, el
  código de la app de autenticación o uno de recuperación. No deja entrar con un proveedor (Google, GitHub…).
- **Texto enriquecido:** guarda el JSON de Tiptap (ProseMirror), con párrafos, dos niveles de título, listas, citas,
  negrita, cursiva y enlaces. Lo que escribió otro editor, o tiene algo más, se edita como JSON para no perder nada.
- **Archivos:** el que subes entra en la [biblioteca](#la-biblioteca-de-archivos), y el de un campo público de un tipo
  `public` queda abierto a cualquiera.
- **Dos personas a la vez:** si otra guardó antes, no se pisa nada: avisa y ofrece cargar lo último.

Usa las mismas rutas que cualquier cliente, así que no abre nada que la API no abra ya. No carga nada de fuera y su
política de contenido solo deja correr su propio script. La sesión dura lo que la pestaña.

## Enseñar un borrador a quien no tiene cuenta

```bash
curl -X POST http://localhost:1409/zen/cms/entries/ID/preview-link \
  -H "X-Parse-Application-Id: myApp" -H "X-Parse-Session-Token: r:…" \
  -d '{"expiresIn": 86400}'
```

Responde `{ token, expiresAt, url }`. Quien tenga el enlace ve el borrador tal como esté al abrirlo, sin los campos
`private`, y las referencias solo si están publicadas. Vale 7 días si no dices otra cosa, y 30 como mucho.

`url` abre el JSON de `GET /zen/cms/preview/:token`, que admite `locale` e `include`. Para enseñarlo con el aspecto de
tu web, di qué página lo pinta: `cms: { previewUrl: "https://www.example.com/vista-previa?token={token}" }`. Esa página
pide el JSON con el token.

`DELETE …/preview-link` anula todos los enlaces de esa entrada. Uno anulado, caducado o falso responde 404.

## La biblioteca de archivos

Los archivos que comparten los editores. Uno entra cuando quien puede escribirlo lo pone, normalmente quien lo acaba de
subir; desde entonces lo ven y lo usan en sus entradas los demás editores, aunque su ACL no se lo permitiera.

```bash
curl -X POST http://localhost:1409/files/foto.png \
  -H "X-Parse-Application-Id: myApp" -H "X-Parse-Session-Token: r:…" --data-binary @foto.png
curl -X POST http://localhost:1409/zen/cms/media \
  -H "X-Parse-Application-Id: myApp" -H "X-Parse-Session-Token: r:…" \
  -H "Content-Type: application/json" -d '{"name": "NOMBRE_DEVUELTO", "title": "El taller", "public": true}'
```

| Ruta                          | Permiso    | Qué hace                                                                                                  |
| ----------------------------- | ---------- | --------------------------------------------------------------------------------------------------------- |
| `GET /zen/cms/media`          | `cms:read` | Los archivos, el más nuevo primero: `q`, `kind` (`image`, `video`, `audio`, `document`), `names` y página |
| `POST /zen/cms/media`         | `cms:edit` | Pone uno en la biblioteca; con `public: true` lo abre a cualquiera                                        |
| `PUT /zen/cms/media/:name`    | `cms:edit` | Cambia su título, o lo abre. No lo vuelve a cerrar                                                        |
| `DELETE /zen/cms/media/:name` | `cms:edit` | Lo borra. 409 si está en el borrador, en lo publicado o en lo programado de alguna entrada                |

La biblioteca es de sus editores: con `cms:edit` se cambia o se borra también lo que subió otro. Cada cliente tiene la
suya. La `url` de cada archivo va firmada y caduca.

## Programar

```bash
curl -X POST http://localhost:1409/zen/cms/entries/ID/schedule \
  -H "X-Parse-Application-Id: myApp" -H "X-Parse-Session-Token: r:…" \
  -H "Content-Type: application/json" \
  -d '{"publishAt": "2027-01-01T09:00:00+01:00", "unpublishAt": "2027-02-01T09:00:00+01:00"}'
```

Sale el borrador **tal como está al programarlo**: lo que se escriba después no entra, para que quien no puede
publicar no cuele cambios. `null` quita una fecha, y publicar a mano quita la programación de publicación.

Con varias réplicas lo hace una sola, y sobrevive a reinicios. Se revisa cada minuto, así que cuenta con uno o dos de
retraso. Si al llegar la hora no se puede publicar (falta un campo que ahora es obligatorio), no se reintenta y el
motivo queda en `scheduleError`.

## Leer lo publicado

| Ruta                                       | Qué da                                      |
| ------------------------------------------ | ------------------------------------------- |
| `GET /zen/cms/content/:type`               | Una página de entradas                      |
| `GET /zen/cms/content/:type/:slug`         | Una, por su slug en ese idioma o `objectId` |
| `GET /t/:tenantId/cms/content/:type`       | Lo mismo, de un cliente                     |
| `GET /t/:tenantId/cms/content/:type/:slug` | Lo mismo, de un cliente                     |

| Parámetro       | Valor                                                                                            |
| --------------- | ------------------------------------------------------------------------------------------------ |
| `locale`        | Un idioma del tipo. `en-GB` cae en `en`, y uno desconocido, en el de por defecto                 |
| `q`             | Palabras que debe tener la entrada, 8 como mucho ([Buscar](#buscar-por-palabras))                |
| `include`       | Hasta 5 referencias que se traen enteras, un solo nivel                                          |
| `where`         | JSON con igualdad, `$ne`, `$in`, `$nin`, `$gt`, `$gte`, `$lt`, `$lte`, `$exists`, `$or` y `$and` |
| `order`         | Hasta 3 campos, `-` para descendente. Por defecto `-publishedAt`                                 |
| `limit`, `skip` | De 1 a 100 (20 por defecto) y hasta 10 000                                                       |
| `count=1`       | Añade el total                                                                                   |

- Un campo sin traducir sale en el idioma por defecto, y se filtra por ese valor.
- No se filtra por `Text`, `RichText`, `JSON`, `File` ni campos `private`, ni con expresiones regulares.
- Una referencia a una entrada sin publicar sale `null`, o falta de la lista.
- El texto enriquecido es JSON: Zenith no genera HTML. Escápalo al pintarlo, porque lo escribió un usuario.
- Un archivo de un campo público tiene que poder leerlo cualquiera (`"*"` en su ACL) para publicar la entrada. Su URL
  firmada caduca (una hora por defecto): no guardes la respuesta en una caché más tiempo que eso.

### Buscar por palabras

`GET /zen/cms/content/post?q=cancion oto` encuentra «Canción de otoño»: todas las palabras, enteras o su principio, en
cualquier orden y sin mirar acentos ni mayúsculas. Busca en los campos `String`, `Text`, `RichText`, `Array`, `Email` y
`URL` que no son `private`, en el idioma pedido. Se combina con `where` y `order`.

- No ordena por parecido: salen por fecha de publicación, o por el `order` que pidas.
- No corrige erratas ni junta «canción» con «canciones». Para eso está la [búsqueda](./10-piezas.md) con un motor
  propio.
- De cada entrada se guardan las 5000 primeras palabras distintas por idioma.
- `GET /zen/cms/entries?q=` busca en los borradores, en todos los idiomas y también en los campos `private`.
- Lo escrito antes de la 0.8.0 se prepara solo al arrancar; hasta que acaba, esas entradas no salen al buscar.

## Quién puede qué

| Permiso       | Abre                                                      |
| ------------- | --------------------------------------------------------- |
| `cms:read`    | Ver tipos, borradores, versiones y la vista previa        |
| `cms:edit`    | Crear y cambiar borradores, restaurar, borrar un borrador |
| `cms:publish` | Publicar, retirar, programar y borrar algo publicado      |
| `cms:types`   | Definir los tipos                                         |

Van en los roles de `_Role` ([Seguridad](./05-seguridad.md#roles-y-permisos)). De los roles base, `superadmin` los
tiene todos, `admin` trae `cms:*` y `viewer` (`*:read`) ve también los borradores. Un `admin` creado antes de la 0.5.0
no cambia solo: añádele `cms:*` con la master key o como `superadmin`. Las API keys no llegan a las rutas de editores.

### Con clientes (`multiTenant`)

Cada entrada es del cliente de la petición (`Zen-Tenant-Id`), o del proyecto si no hay. La de otro cliente responde un
404. Para que los miembros de un cliente editen lo suyo sin un rol global, di qué permite su rol en el cliente:

```ts
createZenithApp({
  // …
  features: { cms: true, multiTenant: true },
  cms: { tenantRoles: { editor: ["cms:read", "cms:edit"], admin: ["cms:read", "cms:edit", "cms:publish"] } },
});
```

`cms:types` no se puede dar así, porque los tipos son de todos. Un rol global con `cms:edit` vale en cualquier cliente
del que el usuario sea miembro.

## Eventos

El bus emite estos eventos, que también llegan a los [webhooks](./09-webhooks-y-hooks.md):

| Evento                 | Cuándo                                  |
| ---------------------- | --------------------------------------- |
| `CmsEntry.published`   | Al publicar, a mano o programado        |
| `CmsEntry.unpublished` | Al retirar, y al borrar algo publicado  |
| `CmsType.updated`      | Al cambiar un tipo (`{ type, public }`) |

```json
{
  "eventId": "…",
  "entryId": "…",
  "type": "post",
  "tenantId": null,
  "version": 2,
  "public": true,
  "slugs": { "es": "hola-mundo", "en": "hello-world" },
  "previousSlugs": { "es": "hola", "en": "hello-world" },
  "at": "2026-12-24T10:00:00.000Z"
}
```

No llevan el contenido. Los dos de `CmsEntry` pueden llegar más de una vez si un proceso muere a mitad: descarta los
repetidos por `eventId`. `CmsType.updated` se envía una vez, sin reintento.

## Desde Cloud Code

```ts
Zen.Cloud.define("lastPosts", async () => {
  const { results } = await Zen.Cms.list("post", { locale: "es", limit: 5 });
  return results.map((p) => ({ title: p.fields.title, slug: p.slug }));
});
```

`Zen.Cms` tiene `list`, `get`, `create`, `update`, `publish`, `unpublish`, `schedule` y `delete`. Actúa como el
servidor: no mira permisos `cms:*` y lee también tipos que no son `public`, así que comprueba tú quién llama. Dentro de
una petición usa el cliente de esa petición y no puede nombrar otro; un job sí, con `{ tenantId }`.

## Límites

- 200 tipos, 100 campos por tipo, 12 idiomas, 100 referencias por campo y 256 KiB por entrada con todos sus idiomas.
- Un usuario con sesión que no es miembro de un cliente recibe 403 en `/t/:tenantId/…`: lee esas rutas sin sesión.
- Al borrar un cliente, su contenido se queda en la base salvo que lo borres con `--erase-data`.
- Las entradas no son una clase de Parse: no se leen por `/classes`, GraphQL, la búsqueda ni LiveQuery, salvo con la
  master key en las tres primeras. Por eso no se usan los objetos personalizados de `metadata`, que sí lo son.
- Añadir un idioma o un campo a un tipo recorre todas sus entradas dentro de la petición.

## Lo que no he comprobado

- El rendimiento de `where` y `order` con muchas entradas: los campos que filtras no llevan índice propio en MongoDB,
  solo el tipo, el cliente y la fecha de publicación. El listado normal y la búsqueda sí los usan: con 6000 entradas
  largas, menos de 15 ms.
- Los tipos con miles de entradas al cambiar su definición.
- El panel con un lector de pantalla, y en Safari: lo he probado en Chrome, Firefox y WebKit (el motor de Safari, en
  Linux), en escritorio y a 390 px. La llave de acceso, solo en Chrome y con una simulada.
- Un proceso que muere a mitad de una publicación: las pruebas lo imitan dejando el evento pendiente en la base.

## Relacionado

- [Seguridad](./05-seguridad.md): roles y permisos.
- [Archivos](./06-archivos.md): subir un archivo y abrir su ACL.
- [Webhooks y hooks](./09-webhooks-y-hooks.md): recibir los eventos en otro sistema.
- [Micro-apps](./20-micro-apps.md): los clientes.
