---
description: "Escribir, publicar, programar y recuperar contenidos desde el panel del negocio: entradas, biblioteca de archivos, tipos e idiomas, y qué puede hacer cada permiso."
tipo: guia
---

# ¿Cómo escribo y publico contenido desde el panel?

En el [panel del negocio](./60-panel-del-negocio.md), con **Entradas**, **Biblioteca** y **Tipos**. Quien escribe no
necesita saber nada de clases ni de JSON: ve los campos con el nombre que les pusiste. Lo que se publica lo lee tu web
por la [API del CMS](./26-cms.md).

## Qué hace falta

Las piezas `admin` y `cms` encendidas, y estos permisos en el rol:

| Permiso       | Qué da                                                                       |
| ------------- | ---------------------------------------------------------------------------- |
| `cms:read`    | Ver las entradas, sus versiones y la biblioteca                              |
| `cms:edit`    | Además, escribir borradores, subir archivos y compartir un borrador          |
| `cms:publish` | Publicar, programar y retirar. Con `cms:edit`, también borrar algo publicado |
| `cms:types`   | Crear y cambiar los tipos                                                    |

Los roles base `superadmin` y `admin` los tienen todos, y `viewer` solo ve. Para alguien que escribe y no publica, crea
un rol con `cms:read` y `cms:edit`.

## Escribir una entrada

1. En **Entradas**, pulsa «Nueva entrada» y elige el tipo.
2. Rellena los campos. Si el tipo tiene varios idiomas, elige arriba en cuál escribes: lo que dejes vacío en uno se lee
   en el idioma principal.
3. «Guardar borrador» lo guarda para el equipo. «Publicar» lo saca para los lectores; si falta algo obligatorio, te
   lleva a ese campo.

Al lado se ve siempre cómo está:

| Estado                 | Qué ven los lectores                                  |
| ---------------------- | ----------------------------------------------------- |
| Borrador               | Nada                                                  |
| Publicada              | Lo mismo que tú                                       |
| Publicada, con cambios | La última versión publicada, hasta que publiques otra |

Si cambias de página sin guardar, lo escrito sigue ahí al volver. Se pierde si cierras o recargas la pestaña, y el
navegador avisa antes.

**Dos personas a la vez.** Si otra guardó mientras escribías, no se pisa nada: el panel lo dice y ofrece cargar su
versión. Tu texto sigue en pantalla para que lo copies.

### Qué más se puede hacer con ella

- **Programar**: una fecha para salir y otra para retirarse. Sale el borrador tal como está al programarlo. Las horas
  son las de tu dispositivo, y puede tardar uno o dos minutos.
- **Compartir el borrador**: un enlace para quien no tiene cuenta, de 1, 7 o 30 días. Enseña el borrador tal como esté
  al abrirlo, sin los campos que son solo del equipo. Se pueden anular los anteriores.
- **Retirar**: los lectores dejan de verla; el borrador y las versiones se quedan.
- **Versiones publicadas**: quién publicó cada una y cuándo. «Copiar al borrador» recupera una; no se publica sola.
- **Borrar**: con todas sus versiones, y sin vuelta atrás.

Para que el enlace compartido abra tu web y no datos en JSON, dile a Zenith qué página lo pinta
([`cms.previewUrl`](./26-cms.md#enseñar-un-borrador-a-quien-no-tiene-cuenta)).

## La biblioteca

Las fotos y los documentos que usa todo el equipo. Se suben desde ahí o desde el campo de una entrada, y se buscan por
su nombre o por su clase.

- Un archivo recién subido lo abre **solo el equipo**. Al ponerlo en un campo para lectores pasa a abrirlo cualquiera que
  tenga su enlace, y el panel lo dice antes. No se vuelve a cerrar: puede que algo publicado lo esté enseñando.
- La biblioteca es de todo el equipo: quien tiene `cms:edit` puede cambiar el nombre o borrar también lo que subió otro.
- Un archivo que está en una entrada no se borra hasta quitarlo de ella. Las versiones antiguas no cuentan: si recuperas
  una que llevaba un archivo borrado, tendrás que poner otro.
- Los tipos y el tamaño que se admiten son los de tu Zenith ([Archivos](./06-archivos.md)).

Los archivos que ya usabas en el CMS antes de esta versión no salen en la biblioteca, pero siguen en sus entradas.

## Los tipos

Un tipo dice qué lleva cada entrada: un título, un texto, una foto, el autor. Quien tiene `cms:types` los crea en
**Tipos**: pone nombre, elige los campos y qué guarda cada uno, y decide si los lectores ven lo publicado, en qué idiomas
se escribe y de qué campo sale la dirección web.

El nombre que usa la API sale del que escribes («Artículo del blog» es `articulo-del-blog`, y su campo «Fecha de salida»,
`fechaDeSalida`) y no cambia aunque luego lo renombres.

Cuando ya hay entradas no se puede cambiar lo que guarda un campo, si se traduce ni el idioma principal. Quitar un campo
hace que deje de verse, también en lo publicado; el panel lo pregunta.

## ¿Y el panel de edición de Zenith?

El motor trae el suyo en [`/zen/cms/panel`](./26-cms.md#el-panel-de-edición), apagado por defecto. Sigue igual y usa los
mismos datos y la misma biblioteca:

- **Para tu equipo**, este panel lo sustituye.
- **Para los editores de un cliente** tuyo, el del motor: entran con su cuenta y eligen de qué cliente es el contenido.
  Aquí solo sale el contenido de tu proyecto, no el de tus clientes.

No hay un enlace de uno a otro, porque el panel del negocio no sabe en qué dirección pública está tu Zenith.

## Lo que este panel no escribe

- Los **datos para desarrolladores** (campos `JSON`): se avisa de que están y no se tocan.
- Un **texto con formato** hecho con otra herramienta que tenga algo más que párrafos, dos niveles de título, listas,
  citas, negrita, cursiva y enlaces: se enseña para leerlo y se queda como está. El panel del motor deja cambiar su JSON.
- Imágenes dentro del texto: van en un campo de archivo.

## Lo que no he comprobado

- Con un lector de pantalla, ni en Firefox o Safari: las pruebas son en Chrome, a 390 y 1440 px.
- La biblioteca con decenas de miles de archivos.
- Subir archivos grandes con una conexión lenta: se suben de uno en uno y no se ve cuánto falta.

## Relacionado

- [Un CMS con borradores, versiones e idiomas](./26-cms.md): la API que lee tu web.
- [El panel del negocio](./60-panel-del-negocio.md): instalarlo y dar acceso.
- [Archivos](./06-archivos.md): tipos admitidos, tamaño y permisos.
