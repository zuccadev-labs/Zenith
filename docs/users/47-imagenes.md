---
description: "Pedir una imagen al tamaño y en el formato que necesita la página, con parámetros en la URL del archivo, y los límites que protegen el servidor."
tipo: guia
---

# ¿Cómo sirvo imágenes a su tamaño?

Una foto de 6000 píxeles no hace falta para un avatar de 64. Con la pieza `images`, la URL de un archivo acepta el tamaño y
el formato, y Zenith hace esa variante la primera vez que alguien la pide. La guarda donde los archivos, y las siguientes
veces la sirve sin calcular nada.

## Encenderla

No necesita ningún servicio externo. Está apagada por defecto porque cada variante nueva gasta CPU.

```ts title="zen.config.ts"
export default {
  // …
  features: { images: true },
};
```

## Pedir una variante

Añade los parámetros a cualquier URL que ya descargue el archivo: la firmada, la de tu [CDN](./27-cdn.md) o la de la master
key.

```ts title="SDK"
import { ZenithFile } from "@zuccadev-labs/zenith-client";

img.src = ZenithFile.imageUrl(user.get("avatar").url, { width: 256, height: 256, fit: "cover", format: "webp" });
```

| Parámetro         | Valores                       | Por defecto                                |
| ----------------- | ----------------------------- | ------------------------------------------ |
| `width`, `height` | Uno de `images.sizes`         | El otro lado, en proporción; o el original |
| `fit`             | `contain`, `cover` o `fill`   | `contain`                                  |
| `quality`         | Una de `images.qualities`     | La primera de la lista                     |
| `format`          | `webp`, `avif`, `jpeg`, `png` | El del original; PNG si es un GIF          |

- **`contain`** cabe entera en la caja, **`cover`** la llena y recorta lo que sobra por el centro, y **`fill`** la deforma.
  `cover` y `fill` piden los dos lados. Solo `fill` agranda una imagen pequeña.
- **Se leen** JPEG, PNG, WebP, AVIF y GIF; de una animación, solo el primer fotograma. SVG nunca: es un programa para quien lo
  dibuja, no una imagen.
- **Los metadatos se quitan**, también el lugar donde se hizo la foto. Quedan el giro ya aplicado y el perfil de color.
- **Sin la pieza**, los parámetros no hacen nada y la URL da el original.

Quien puede leer el original puede leer sus variantes, y nadie más: una URL caducada o un archivo cerrado las cierran
también. Al borrar el archivo se borran.

## Límites

Cualquiera con la URL puede pedir variantes, así que solo se hacen las de la lista. Es lo que evita que alguien pida diez
mil tamaños distintos para ocupar el servidor.

```ts title="zen.config.ts"
images: {
  sizes: [64, 256, 640, 1280], // anchos y altos
  qualities: [80, 50],
  maxInputBytes: 20 * 1024 * 1024,
  maxPixels: 40_000_000,
  timeoutSeconds: 20,
  concurrency: 2,
  maxVariants: 100,
},
```

| Opción           | Por defecto                                               | Al pasarlo |
| ---------------- | --------------------------------------------------------- | ---------- |
| `sizes`          | 32, 48, 64, 96, 128, 256, 384, 640, 828, 1080, 1280, 1920 | 400, 102   |
| `qualities`      | 80                                                        | 400, 102   |
| `maxInputBytes`  | 20 MiB                                                    | 422, 130   |
| `maxPixels`      | 40 millones, mirados en la cabecera antes de descomprimir | 422, 130   |
| `timeoutSeconds` | 20 por transformación                                     | 422, 130   |
| `concurrency`    | 2 a la vez por proceso; otras 16 por cada una esperan     | 503, 155   |
| `maxVariants`    | 100 por archivo                                           | 400, 102   |

Una imagen que no se puede transformar no se vuelve a intentar en una hora. Una configuración inválida detiene el arranque.

Cada transformación corre en un _worker_ propio con ImageMagick en WebAssembly: un archivo malicioso solo alcanza la memoria
de ese _worker_, y al llegar al límite de tiempo se para. Con varias réplicas, una hace la variante y las demás esperan.

## Con una CDN

Una variante de un archivo público se guarda en la CDN como el original, y se purga con él. Para eso, cada variante tiene una
sola dirección: los parámetros en el orden `width`, `height`, `fit`, `quality`, `format`, y sin los que valen lo de por
defecto. `ZenithFile.imageUrl` los ordena; no le pases `quality` si es la primera de tu lista. Otra forma de pedir lo mismo
funciona, pero la CDN no la guarda (`private, no-store`).

La CDN tiene que contar la query como parte de la dirección.

## Cuánto tarda

AVIF es el formato más lento de hacer. Con la máquina muy cargada, una foto de 12 millones de píxeles tardó unos 4 segundos a
640 de ancho, en WebP o en AVIF, y 7 a 1920 en AVIF. Sin carga, una de 24 millones a 1920 tardó 2 segundos en WebP. Es lo que
espera la primera persona; la siguiente la recibe en milisegundos.

## Lo que no he comprobado

El binario compilado con `deno compile` sirve WebP y AVIF, con los permisos de la imagen de Docker; no he probado la imagen
de Docker misma. Tampoco con una CDN real.

## Relacionado

- [Archivos](./06-archivos.md): subir, compartir y firmar URLs.
- Código: `zenith-backend/src/traits/images/images.trait.ts` y `zenith-backend/src/traits/images/image-worker.ts`.
