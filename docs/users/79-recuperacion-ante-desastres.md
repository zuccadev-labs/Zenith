---
description: "Qué hay que copiar para volver a levantar Zenith en otra máquina, con qué órdenes, en qué orden se restaura, qué se pierde sin cada clave y cómo ensayarlo."
tipo: guia
---

# ¿Cómo vuelvo a levantar Zenith si pierdo el servidor?

Con cuatro cosas: las bases de datos, el estado de engine-auth, los archivos y las claves. Si falta una de las tres primeras,
pierdes esos datos; si falta una clave, puedes tener los datos y no poder leerlos. Aquí está qué copiar, cómo restaurarlo y qué
pasa sin cada pieza. Para mudar una sola app o llevarla a pruebas usa [`zen backup`](./48-copias-y-restauracion.md).

Antes de nada decide dos números: cuántos datos puedes perder (cada cuánto copias) y cuánto puedes estar parado. El segundo
solo lo sabes [ensayándolo](#ensáyalo).

## Qué copiar

| Qué                         | Dónde está                                                         | Si falta                                             |
| --------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------- |
| La base de cada app         | La de `databaseURI`                                                | Se pierden los datos                                 |
| **La base de las API keys** | `zenith_api_keys`, **en el mismo MongoDB, aparte de la de la app** | Ninguna API key vale: hay que crear y repartir otras |
| El estado de engine-auth    | Su `--state-dir`: `auth.db`, `vault.key` y `config.json`           | Nadie puede entrar                                   |
| Los archivos                | `ZENITH_FILES_DIR`, o el bucket de `files.s3`                      | Los registros están y su contenido no                |
| Las celdas, si las usas     | `ZENITH_CELLS_DIR` ([Celdas](./11-celdas.md))                      | Se pierde el estado de cada celda                    |
| Las claves                  | Variables de entorno, y Vault o el keyring                         | [Abajo](#qué-pasa-sin-cada-clave)                    |
| Tu proyecto                 | `zen.config.ts`, `cloud/`, y el binario o la imagen que corre      | Hay que volver a construirlo                         |

Guarda las claves **en otro sitio que los datos**: una copia que lleva las dos cosas se puede leer entera si la roban. Y pon al
menos una copia fuera del proveedor donde corre el servidor.

El bucket de `files.tenantStorage` es de cada organización: su copia es cosa suya.

## Hacer la copia

MongoDB, con el servidor en marcha. Copia el servidor entero, no solo la base de la app. La URI va **sin nombre de base**: con
`…:27017/mi_app`, `mongodump` copia solo `mi_app`, deja fuera las API keys sin avisar y no acepta `--oplog`. Si tu usuario vive en
`admin`, dilo con `authSource`:

```bash
export MONGO_ALL="mongodb://usuario:clave@host:27017/?authSource=admin"   # sin base detrás de la barra
mongodump --uri "$MONGO_ALL" --archive=mongo.gz --gzip
```

Comprueba que están las dos: la salida nombra `zenith_api_keys.api_keys` y las colecciones de tu app.

En un _replica set_ añade `--oplog`: la copia queda como una foto de un instante. Sin él, lo que se escribe mientras copia puede
entrar o no. Si tu MongoDB es gestionado (Atlas y otros), usa sus copias continuas.

Las cuentas. Es una base SQLite con escrituras pendientes en archivos aparte, así que **no copies `auth.db` con `cp`** mientras
engine-auth corre:

```bash
sqlite3 /var/lib/engine-auth/auth.db "VACUUM INTO '/copias/auth.db'"
install -m 600 /var/lib/engine-auth/config.json /copias/
```

`vault.key` va con las claves, no con esta copia. Si engine-auth guarda sus datos en PostgreSQL, usa `pg_dump`.

Los archivos, después de la base: así todo registro copiado tiene ya su contenido. Con un bucket, activa sus versiones o cópialo a
otra región.

## Restaurar

En este orden, con Zenith parado:

1. **Las claves**: las mismas variables de entorno que tenía. No generes otras «para salir del paso».
2. **MongoDB**: `mongorestore --uri "$MONGO_ALL" --archive=mongo.gz --gzip --oplogReplay`, también sin base en la URI (sin `--oplogReplay` si copiaste sin
   `--oplog`). Recrea también los índices.
3. **Los archivos**, en la misma carpeta o en el mismo bucket.
4. **engine-auth**: `auth.db`, `vault.key` y `config.json` en su carpeta, y arráncalo. Tiene que conservar su `issuer`: las sesiones
   abiertas llevan esa dirección.
5. **Zenith**, con la misma versión que hizo la copia. Actualiza otro día.
6. **Comprueba**: `/ready` responde, una persona entra con su contraseña, se abre un archivo antiguo y una API key funciona.
7. **Abre el tráfico** (DNS o balanceador) y avisa a quien corresponda de lo escrito desde la última copia, que se ha perdido.

Si el servidor cayó por un ataque, cambia todos los secretos después de restaurar y antes de abrir, y revoca las sesiones: quien
entró puede tener las claves.

## Qué pasa sin cada clave

| Falta                                                                                           | Qué pasa                                                                                    | Qué hacer                                                   |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `vault.key` de engine-auth                                                                      | **engine-auth no arranca**: `signing key … cannot be opened: wrong vault key?`. Nadie entra | No hay arreglo: la copia de las cuentas no se abre          |
| La KEK de los [campos sensibles](./22-cifrado-de-campos.md) (el keyring, o el Transit de Vault) | Esos campos no se pueden leer nunca más                                                     | No hay arreglo. Copia el keyring, o Vault, como un dato más |
| `ZENITH_CHANNEL_SECRETS_KEY`                                                                    | Los buzones, los calendarios y los servicios que trajo cada organización no conectan        | Pedir a cada uno que vuelva a escribir su credencial        |
| `WEBHOOK_SECRETS_KEY`, `ZENITH_SFU_SECRETS_KEY`                                                 | Los secretos de los webhooks y de los LiveKit de los clientes no se abren                   | Crear otros                                                 |
| `FILE_SIGNING_KEY`                                                                              | Las URLs de archivos ya entregadas dan 403                                                  | Nada: la app recibe otras al volver a leer el objeto        |
| `AUDIT_SIGNING_KEY`                                                                             | La auditoría anterior no se puede comprobar                                                 | Guardar la copia firmada como prueba                        |
| `engineAuth.sessionKey`                                                                         | Las sesiones abiertas no se pueden renovar                                                  | Volver a entrar                                             |
| La master key                                                                                   | Nada se pierde                                                                              | Poner otra en el entorno                                    |

Para cambiar una clave que sí tienes, sin perder nada: [Cambiar una clave del entorno](./13-produccion.md#cambiar-una-clave-del-entorno).

## Ensáyalo

Una copia que nadie ha restaurado no es una copia. Cada tres meses, y después de cada cambio grande:

1. Levanta otra máquina **sin acceso a la de producción** y sin salida a Internet: si no, la copia mandará correos y webhooks de
   verdad.
2. Restaura con esta página y las claves de donde las guardas, sin preguntar a nadie.
3. Pasa las comprobaciones del paso 6 y apunta cuánto has tardado. Ese es tu tiempo de parada real.
4. Borra la máquina: lleva datos personales.

Vigila además que la copia de hoy existe y pesa más o menos como la de ayer.

## Relacionado

- [Copias y restauración](./48-copias-y-restauracion.md): copiar una app con `zen`.
- [Modelo de amenazas](../development/14-modelo-de-amenazas.md): de qué se defiende Zenith y qué queda en tus manos.
- [Producción](./13-produccion.md): todas las variables de entorno.
- [Actualizar y soporte](./75-actualizar-y-soporte.md): volver a la versión anterior sin perder los datos.

## Lo que no he comprobado

El 2026-12-30 hice el recorrido entero en una máquina: copié en marcha MongoDB 9.0.8 y engine-auth 0.6.6, borré la base, las cuentas
y los archivos, y restauré. Con 300.000 filas de unos 450 bytes y 166 índices, `mongorestore` tardó 5,8 s y la app volvió a servir a
los 7,5 s. La persona entró con su contraseña, su sesión anterior seguía abierta, la URL firmada antes del desastre abrió su
archivo y la credencial de una organización se descifró. Después quité `FILE_SIGNING_KEY`, `ZENITH_CHANNEL_SECRETS_KEY` y
`vault.key`, y pasó lo que dice la tabla. Aparte, borré la base de una API
key y dejó de valer; al restaurarla volvió a valer. Las demás filas salen del código.

El 2027-01-01 copié y restauré con `--oplog` un _replica set_ de un nodo con MongoDB 9.0.8, con dos bases de un documento: volvieron
las dos. Con la base en la URI, `mongodump` copió solo esa y rechazó `--oplog`, y `mongorestore` rechazó `--oplogReplay`.

El 2027-01-02 copié con `--oplog` mientras 12 clientes escribían en un _replica set_ de tres nodos: la copia volvió con sus 165
índices y todos los objetos hasta su último instante, sin huecos.

No he ensayado cientos de GB, engine-auth en PostgreSQL, el keyring en Vault, FerretDB, las
celdas ni el cambio de DNS.
