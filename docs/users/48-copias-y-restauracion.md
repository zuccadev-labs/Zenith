---
description: "Copiar una app entera en una carpeta con zen backup, restaurarla en otra con zen restore, qué queda fuera y cuándo hace falta una copia de la base."
tipo: guia
---

# ¿Cómo copio una app entera y la restauro en otra?

`zen backup` deja en una carpeta los esquemas, las filas, las relaciones, los roles, los parámetros y los archivos de una
app. `zen restore` la pone en otra: otro servidor, otra base de datos u otro almacén de archivos. Los dos hablan con el
servidor, así que no hace falta entrar en MongoDB ni en S3.

La pieza `backup` está encendida por defecto. Sus rutas son solo para la master key, que vale desde localhost.

## Hacer una copia

```bash
export ZENITH_APP_ID=tienda ZENITH_MASTER_KEY=…
export ZENITH_BACKUP_KEY="$(openssl rand -base64 32)"   # guárdala aparte: sin ella la copia no se abre

zen backup ./copia-tienda
```

Al terminar dice cuántas filas y archivos lleva y qué se quedó fuera. Si se corta, sigue desde la última parte entera:

```bash
zen backup ./copia-tienda --resume
```

La carpeta lleva datos personales, así que nadie más que tu usuario puede leerla. Cífrala siempre que vaya a salir del
servidor:

- **Con `ZENITH_BACKUP_KEY`** (o `--key -`, que la lee de la entrada estándar) todo va en AES-256-GCM salvo
  `manifest.json`, que lleva los nombres de las clases y las cuentas, y una firma que detecta cualquier cambio.
- **Los [campos sensibles](./22-cifrado-de-campos.md)** salen descifrados del servidor. Por eso, si la app tiene alguno,
  `zen backup` se niega a copiar sin clave. `--allow-plain` lo permite a propósito.

## Restaurar

Apunta a la app de destino. Tiene que estar vacía; las que solo tienen los roles que crea el servidor al arrancar cuentan
como vacías.

```bash
export ZENITH_APP_ID=tienda ZENITH_MASTER_KEY=…

zen restore ./copia-tienda --dry-run   # comprueba la copia y la app, sin escribir
zen restore ./copia-tienda
```

Antes de escribir nada lee la carpeta entera y compara las sumas SHA-256. Al terminar pide al servidor que compare cada fila
y vuelve a leer cada archivo. Si algo no es igual, lo dice y sale con error.

| Quieres                                             | Orden                                     |
| --------------------------------------------------- | ----------------------------------------- |
| Seguir una restauración que se cortó                | `zen restore ./copia --merge`             |
| Añadir la copia a una app con datos                 | `zen restore ./copia --merge`             |
| Que las filas distintas pasen a ser las de la copia | `zen restore ./copia --merge --overwrite` |

- **Con `--merge`** lo que ya está y es igual se deja. Lo que es distinto se queda como está y sale en la lista final, que
  termina con error para que lo mires.
- **`--overwrite` no borra:** las filas que solo están en la app siguen ahí. Un archivo distinto con el mismo id nunca se pisa.
- **Los ids, las fechas y los nombres** de archivo se conservan. No corre ningún trigger ni sale ningún webhook.

## Qué queda fuera

| Queda fuera                                                                       | Por qué                                                         |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Cuentas de engine-auth: contraseñas, MFA, llaves de acceso                        | Viven en su base. Cópiala aparte, o nadie podrá entrar          |
| Sesiones, invitaciones y códigos                                                  | Se vuelven a pedir                                              |
| API keys, claves de clientes, claves del servidor y registro de auditoría         | Son secretos de ese servidor: crea otros                        |
| Webhooks y sus secretos, canales de correo y de calendario                        | Llevan credenciales de otros servicios                          |
| Colas, entregas, contadores, logs y series temporales                             | Son el estado de ese servidor                                   |
| Lo que guardan las [celdas](./11-celdas.md): su base, KV, D1 y los archivos de R2 | Cópialos con las herramientas de su almacén                     |
| Subidas sin terminar y variantes de imágenes                                      | Se vuelven a hacer                                              |
| Índices creados a mano en la base                                                 | Solo van los que declara el esquema                             |
| `zen.config.ts`, `cloud/` y las variables de entorno                              | Son tu proyecto: van en tu repositorio y en tu gestor de claves |

Si el servidor tiene una clase interna que la copia no conoce, la deja fuera y la nombra al terminar. Los parámetros que solo
lee la master key sí van: otro motivo para cifrar.

## Cuándo no basta

`zen backup` lee fila a fila por HTTP. Va bien para mudar una app, tener una copia que se abre en cualquier Zenith o llevar
producción a pruebas. No sustituye a la copia de la base:

- **No es una foto de un instante.** Si la app sigue escribiendo, lo que cambie mientras copia puede entrar o no. Para una
  copia exacta, para antes las escrituras.
- **Con muchos millones de filas o cientos de GB**, usa las copias de tu MongoDB (instantáneas, `mongodump --oplog` o las de
  Atlas) y las de tu bucket. Son más rápidas y vuelven a un instante concreto.

## Qué hay en la carpeta

| Archivo                              | Contenido                                                    |
| ------------------------------------ | ------------------------------------------------------------ |
| `manifest.json`                      | Versiones, clases, cuentas y la suma SHA-256 de cada parte   |
| `schemas.json.gz`, `config.json.gz`  | Esquemas con su CLP y sus índices, y parámetros              |
| `data/<n>-<Clase>-<parte>.ndjson.gz` | Las filas, una por línea                                     |
| `files.ndjson.gz` y `files/`         | La lista de archivos con su suma, y el contenido de cada uno |

Sin cifrar, son archivos gzip de texto que puedes abrir con cualquier herramienta. Quien quiera leer una copia cifrada desde
su propio programa tiene `openBlocks` en `@zuccadev-labs/zenith/backup`.

## Véase también

- [Recuperación ante desastres](./79-recuperacion-ante-desastres.md): volver a levantar el servidor entero.
- [El comando zen](./19-cli-zen.md): variables de entorno y a qué servidor manda la clave.
- [Producción](./13-produccion.md): lo que hay que tener antes de abrir un servidor.
- [Migrar desde Parse Server](./16-migrar-desde-parse-server.md): traer una app que no está en Zenith.
