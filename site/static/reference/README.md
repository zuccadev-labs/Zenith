# Descargas de la referencia de la API

Archivos que el sitio sirve tal cual en `/reference/`. Salen de `zen generate docs` y no se editan a mano:

| Archivo               | Qué es                                                                                       |
| --------------------- | -------------------------------------------------------------------------------------------- |
| `openapi.json`        | La especificación OpenAPI 3.1 con todas las piezas; las opcionales llevan `x-zenith-feature` |
| `zenith.postman.json` | La colección de Postman, una carpeta por etiqueta                                            |

La referencia legible está en `docs/referencia/`, que se publica como un área del sitio. Para regenerar las dos cosas,
desde una carpeta sin `zen.config.ts`:

```bash
zen generate docs --out site/static/reference --md-out docs/referencia --app-id miapp --all-features \
  --assets-url pathname:///reference --errors-url ../users/18-errores.md
```

`tools/docs-coverage.ts` falla si lo versionado no es lo que escribe ese comando.
