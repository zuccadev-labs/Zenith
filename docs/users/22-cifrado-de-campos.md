---
description: "Guardar cifrados los campos con datos sensibles (RGPD art. 32): la opción sensitive del esquema, consultas de igualdad con índice ciego, claves por tenant, migrar un campo con datos, rotar claves y lo que no se puede consultar."
tipo: guia
---

# ¿Cómo guardo cifrados los datos sensibles?

Marcando el campo `sensitive: true` en el esquema de su clase, con la pieza `fieldEncryption` encendida. Zenith
guarda el valor cifrado en la base de datos y lo descifra al leerlo, así que tu app y los SDK de Parse ven el valor
de siempre: el formato de cable no cambia. Quien lea la base de datos, una copia de seguridad o un volcado solo ve el
valor cifrado.

Zenith no hace criptografía propia para esto. El cifrado, las claves y los índices ciegos son funciones nativas del
engine-vault de syncbin, que Zenith carga por FFI; las claves maestras viven en un keyring (Vault, un KMS…) que
configuras en syncbin. Así cada parte se actualiza por su cuenta.

## Encender la pieza

```ts title="zen.config.ts"
export default {
  appId: "clinica",
  features: { fieldEncryption: true },
  fieldEncryption: {
    // Dónde están libzutool_vault_keywrap y libzutool_vault; por defecto $SYNCBIN_LIB_DIR.
    libDir: "/opt/syncbin/lib",
    // O las que instaló syncbin, comprobadas contra el sha256 de su manifiesto:
    // installed: true,
    cacheTtlSeconds: 300, // cuánto vive en memoria una clave de datos desenvuelta (1 a 3600)
  },
};
```

Al arrancar, Zenith abre las dos funciones del engine-vault (`vault_keywrap` y `vault`) y comprueba que tienen las
operaciones que usa. Si falta la biblioteca o una operación, **el arranque falla** con el motivo: nunca se guarda en
claro lo que debía ir cifrado. También falla si un esquema (en `_SCHEMA` o en código) tiene campos sensibles y la
pieza está apagada.

Las claves maestras y el proveedor que las guarda (las conexiones `keyring_*` de syncbin: Vault, KMS de la nube…) se
configuran en syncbin, no en Zenith. Zenith nunca ve una clave maestra.

## Marcar un campo

En `/schemas` o en `Zen.Cloud.defineSchema`:

```ts title="cloud/main.ts"
Zen.Cloud.defineSchema("Patient", {
  name: { type: "String" },
  ssn: { type: "String", sensitive: true, searchable: true },
  diagnosis: { type: "Object", sensitive: true },
  birthDate: { type: "Date", sensitive: true, searchable: true },
});
```

| Opción             | Qué hace                                                                            | Tipos                                                             |
| ------------------ | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `sensitive: true`  | El valor se guarda cifrado                                                          | `String`, `Number`, `Boolean`, `Date`, `Object`, `Array`, `Bytes` |
| `searchable: true` | Además guarda un índice ciego, para buscar por igualdad. Necesita `sensitive: true` | `String`, `Number`, `Boolean`, `Date`                             |

No pueden ser sensibles `objectId`, `createdAt`, `updatedAt`, `ACL` ni `tenantId`, ni los campos de las clases del
servidor (`_User`, `_Role`…). Un `Pointer`, una `Relation`, un `File`, un `GeoPoint` o un `Polygon` tampoco: el
servidor necesita leerlos. Una opción mal puesta responde 111; marcar un campo sin la pieza, 119.

## Qué se guarda

Cada valor sensible se guarda como:

```json
{ "__type": "Encrypted", "v": 1, "kid": "<clave de datos>", "ct": "zseal:v1:…" }
```

- **`ct`** es el valor sellado por el engine-vault (`envelope.seal`), con AES-GCM o lo que use su versión.
- **El valor va atado a su sitio:** `tenant|clase|objectId|campo` es el dato asociado (AAD) del sellado. Un valor
  copiado a otra fila, otro campo, otra clase u otro cliente no se abre: la lectura responde 1 y el log dice qué
  clase, campo y objeto, nunca el valor.
- **Un campo `searchable`** guarda también `_bi_<campo>`: un HMAC-SHA256 del valor, truncado a 16 bytes, con una
  clave por tenant que guarda el keyring. Es el mismo para valores iguales, por eso permite buscar por igualdad.
- **Ni `{"__type": "Encrypted"}` ni `_bi_*` salen nunca** hacia un cliente: ni por `/classes`, `/batch`, GraphQL,
  LiveQuery, Cloud Code, exportaciones o agregaciones. Un cliente tampoco puede escribirlos (111).

### Claves por tenant

Cada tenant tiene su propia clave de datos (DEK). El tenant es la app; en una clase `tenantScoped`
([Cloud Code](./07-cloud-code.md#clases-definidas-en-código)), cada cliente de la pieza `multiTenant` tiene la suya.
Las claves de datos se guardan **envueltas** por la clave maestra del keyring en `_TenantKey`, una clase que nada por
encima de la base de datos puede leer ni escribir, tampoco la master key. Desenvueltas, viven en memoria
`cacheTtlSeconds` y se sobrescriben con ceros al salir.

## Consultas

| Consulta sobre un campo sensible                | Resultado                                           |
| ----------------------------------------------- | --------------------------------------------------- |
| Igualdad, `$eq`, `$in`, `$ne`, `$nin`           | Funciona si el campo es `searchable` (índice ciego) |
| `$exists`, igualdad con `null`                  | Funciona siempre                                    |
| `$lt`, `$gt`, `$regex`, `$text`, `$near`…       | 102                                                 |
| `order` por el campo                            | 102                                                 |
| Un camino dentro del campo (`diagnosis.code`)   | 102                                                 |
| `distinct` o una agregación que nombra el campo | 102                                                 |

```bash
curl "$URL/classes/Patient" -G --data-urlencode 'where={"ssn":"123-45-6789"}' \
  -H "X-Parse-Application-Id: clinica" -H "X-Parse-Session-Token: $TOKEN"
```

:::note[Diferente de Parse]
Parse Server no cifra campos. En Zenith un campo sensible solo admite igualdad (si es `searchable`) y `$exists`; el
resto responde 102 con un mensaje que lo explica. Un índice declarado sobre un campo `searchable` se crea sobre su
índice ciego (un índice único funciona); sobre otro campo sensible responde 102.
:::

Un índice ciego revela qué filas tienen el mismo valor, no cuál es. Marca `searchable` solo los campos que de verdad
buscas por igualdad, y nunca uno con pocos valores posibles (un sí o no, un código postal), que se adivinan probando.

## Qué ven el resto de caminos

El cifrado está en el adaptador de la base de datos, así que todo lo que pasa por él lo cumple:

| Camino                                             | Qué ve                                                                                     |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `/classes`, `/batch`, GraphQL, `include`           | El valor en claro, con el ACL y el CLP de siempre                                          |
| Triggers (`beforeSave`, `afterSave`, `afterFind`…) | El valor en claro                                                                          |
| `Zen.DB` y las piezas del motor                    | El valor en claro                                                                          |
| LiveQuery                                          | El valor en claro; los eventos que viajan entre réplicas en `_LiveQueryEvent` van cifrados |
| Exportaciones (CSV, portabilidad del RGPD)         | El valor en claro, para quien puede exportarlo                                             |
| La base de datos, sus copias y `_LiveQueryEvent`   | Solo valores cifrados y claves envueltas                                                   |

## Cifrar un campo que ya tiene datos

Cambiar en `/schemas` un campo con datos a `sensitive` responde 119: dejaría valores en claro mezclados con valores
cifrados. Usa la migración:

```bash
zen fields encrypt Patient ssn --searchable
```

1. Registra el campo como «en migración» y lo marca sensible. Desde ese momento lo nuevo se guarda cifrado y lo viejo
   se sigue leyendo.
2. Cifra los valores por páginas (`--batch`, 200 por defecto). Cada fila se escribe solo si sigue teniendo el valor
   que se leyó, así que no pisa un cambio que llegue a la vez.
3. Espera 35 segundos desde el paso 1, lo que tarda cada instancia en releer el esquema, y da otra pasada para cifrar
   lo que una instancia con el esquema viejo hubiera escrito en claro.
4. Comprueba que no queda nada en claro (ni sin índice ciego, si es `searchable`) y termina.

Si se corta, vuelve a lanzarlo: sigue donde puede. Terminada la migración, un valor en claro en ese campo es un
error (código 1, y el log nombra el comando que lo arregla), no una lectura silenciosa. Un campo declarado
`sensitive` en código que ya tenía valores en claro entra solo en migración al arrancar, y el log avisa del comando.

Quitar `sensitive` a un campo con valores, o borrar la columna, responde 119 mientras tenga valores.
`zen parse import` se niega a escribir en una clase con campos sensibles: importa antes de marcarlos y cífralos
después.

## Rotar las claves

| Qué rotas                      | Cómo                                                                   | Qué pasa                                                                                                                              |
| ------------------------------ | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| La clave maestra               | En el keyring (syncbin)                                                | Al cargar una clave de datos envuelta con la anterior, Zenith la reenvuelve con la nueva. `zen fields rewrap` las reenvuelve todas ya |
| La clave de datos de un tenant | `zen fields rotate` (la de la app) o `zen fields rotate --tenant acme` | Crea una clave nueva y recifra cada clase con campos sensibles; los valores viejos se leen mientras tanto                             |

`zen fields status` lista las clases con campos sensibles, los campos en migración y las claves de cada tenant (sin
la clave envuelta). `zen fields reencrypt <Clase>` recifra una sola clase.

## RGPD

- **Art. 32 (seguridad del tratamiento):** cifrado en reposo con claves por tenant, claves maestras fuera de la base
  de datos y del proceso, y ningún valor, clave ni texto cifrado en el log.
- **Art. 25 (protección desde el diseño):** la pieza está apagada por defecto; el esquema dice qué es sensible, y no
  se puede dejar de cifrar un campo con datos.
- **Art. 17 (supresión) y art. 20 (portabilidad):** siguen como siempre: borrar el objeto borra el valor cifrado, y
  la exportación lo da en claro a quien puede pedirla.
- **Lo que no cubre:** quien tiene la master key o una sesión con permiso ve los valores en claro, como debe. El
  cifrado protege la base de datos, sus copias y sus volcados, no una credencial robada.

## Errores

| Código | Cuándo                                                                                                                                                |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| 102    | Una consulta, un orden, un `distinct` o una agregación que el campo cifrado no puede responder                                                        |
| 111    | `sensitive`/`searchable` mal puestos; escribir `{"__type": "Encrypted"}`, un `_bi_*` o una operación (`Increment`, `AddUnique`…) en un campo sensible |
| 119    | Marcar o desmarcar un campo con datos por `/schemas` (usa `zen fields encrypt`), o un campo sensible sin la pieza                                     |
| 1      | Un valor que no se abre (movido, alterado o de otro tenant), o en claro fuera de una migración                                                        |

## Lo que no he comprobado

- Las funciones reales `vault_keywrap` y `vault` del engine-vault: aún no están publicadas. Las pruebas usan un doble
  de pruebas en memoria que cumple el mismo contrato, y la de integración corre contra MongoDB real con ese doble.
- ScyllaDB: el adaptador no tiene escrituras condicionales en todos los casos, y su `INSERT` sobrescribe; dos
  instancias que crean a la vez la primera clave de un tenant podrían pisarse. Con MongoDB la clave única lo impide.

## Relacionado

- [Seguridad](./05-seguridad.md) y [Cloud Code](./07-cloud-code.md#clases-definidas-en-código).
- [Cifrado de campos por dentro](../development/13-cifrado-de-campos.md): el contrato con el engine-vault y el diseño.
- Código: `zenith-backend/src/traits/fieldencryption/`.
