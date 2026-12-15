---
description: "Guardar cifrados los campos con datos sensibles (RGPD art. 32): la opción sensitive del esquema, consultas de igualdad con índice ciego, claves por tenant, migrar un campo con datos, rotar claves, destruir las claves de un cliente (art. 17), LiveQuery y lo que no se puede consultar."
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
    // Valor inicial de lo que admite un where de LiveQuery; el guardado con zen fields config gana.
    liveQueryOnSensitive: "equality",
    // El keyring sobre el que actúa dek.destroy al destruir un cliente; se pasa tal cual a syncbin.
    // keyring: { provider: "vault", ref: "…" },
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

### LiveQuery

LiveQuery evalúa el `where` de cada suscripción en memoria, sobre el objeto ya descifrado, así que podría responder
cualquier operador. No lo dejo: con un rango o un `$regex` sobre un campo sensible, un suscriptor deduce el valor por
qué eventos le llegan (prueba `ssn` empieza por `1`, luego por `12`…). Por defecto un `where` de LiveQuery admite en
un campo sensible lo mismo que `/classes`: `$exists`, la igualdad con `null` y, si el campo es `searchable`, `$eq`,
`$in`, `$ne` y `$nin`. El resto responde 102 al suscribirse (también en un `update` de la suscripción, y también con
la master key).

| `liveQueryOnSensitive` | Qué admite un `where` de LiveQuery en un campo sensible  |
| ---------------------- | -------------------------------------------------------- |
| `equality` (defecto)   | Lo mismo que `/classes`; el resto, 102                   |
| `any`                  | Todo lo que LiveQuery evalúa (rangos, `$regex` literal…) |

El ajuste se guarda en el servidor (`_FieldEncryptionSettings`, una clase oculta como `_TenantKey`) y solo lo cambia
la master key:

```bash
zen fields config                      # el valor y de dónde sale: stored, config o default
zen fields config live-query any       # PUT /field-encryption/settings {"liveQueryOnSensitive": "any"}
```

Se queda como lo dejaste hasta que lo cambies otra vez, y cada cambio deja una línea de auditoría
(`event.action: field_encryption.settings.change`, con el valor anterior, el nuevo y quién). `liveQueryOnSensitive`
en la configuración solo da el valor mientras no haya uno guardado. Cada instancia relee el ajuste cada 10 segundos.
Se comprueba al suscribirse: una suscripción hecha con `any` sigue viva tras pasar a `equality` hasta que se renueve.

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

`zen fields status` lista las clases con campos sensibles, los campos en migración, las claves de cada tenant (sin
la clave envuelta) y los clientes destruidos. `zen fields reencrypt <Clase>` recifra una sola clase.

## Destruir las claves de un cliente

Para borrar de verdad los datos sensibles de un cliente, también los de las copias de seguridad (RGPD art. 17), se
destruyen sus claves de datos: lo que esté cifrado con ellas, esté donde esté, ya no se puede abrir.

```bash
zen fields shred --tenant acme          # dice qué destruiría y sale con error: no hace nada
zen fields shred --tenant acme --yes    # POST /field-encryption/keys/shred {"tenantId": "acme"}
```

1. Escribe una lápida para el cliente (`_TenantKeyShred`, oculta como `_TenantKey`) **antes** de nada: desde ese
   momento ninguna instancia le crea una clave nueva ni pide `dek.new` al keyring.
2. Borra cada generación de su clave en `_TenantKey` y olvida las que tenía en memoria, puestas a cero.
3. Si el keyring ofrece `dek.destroy` (`vault_keywrap`), le pide que destruya sus claves propias para ese cliente.
4. Deja una línea de auditoría: `event.dataset: zenith.field_encryption`, `event.action: field_encryption.shred`,
   quién (`zenith.actor`), qué cliente (`tenant.id`), cuándo (`@timestamp`), cuántas claves y qué hizo el keyring.
   Nunca una clave, envuelta o no.

Es irreversible y no tiene vuelta atrás a propósito: un cliente destruido no vuelve a tener claves, ni de forma
explícita. Su id queda quemado: la pieza `multiTenant` no deja crear otro cliente con él (137). Repetir el comando
no hace daño (`already: true`) y reintenta el paso del keyring si falló. Las claves de la app (sin `--tenant`) no se
pueden destruir: para eso se borra la base de datos.

**Qué pasa después** con las filas de ese cliente:

| Operación                                     | Resultado                                                           |
| --------------------------------------------- | ------------------------------------------------------------------- |
| Leer un campo sensible                        | `null`, como un valor borrado; el resto de la fila, igual           |
| Escribir un campo sensible                    | 119 («The data keys of this tenant were shredded…»); `null` vale    |
| Igualdad sobre un campo `searchable`          | No encuentra ninguna fila de ese cliente                            |
| `zen fields rotate --tenant acme`             | 119                                                                 |
| `zen fields reencrypt` y `zen fields encrypt` | Se saltan sus valores; los que frenarían una migración pasan a null |
| Campos que no son sensibles                   | Como siempre                                                        |

Elegí `null` y no un error porque una lista que mezcla clientes (la master key leyendo una clase `tenantScoped`) no
debe romperse por uno borrado, y `null` es lo que se lee de un dato suprimido. Para saber si un cliente está
destruido, `zen fields status` lo lista en `shredded`.

**Otras instancias:** cada una comprueba la lápida antes de usar una clave que tiene en memoria, y recuerda que un
cliente _no_ está destruido como mucho **5 segundos**. Así que, como mucho 5 segundos después de destruirlo (más lo
que tarde una petición ya en marcha), ninguna instancia descifra ni cifra nada de ese cliente, aunque
`cacheTtlSeconds` sea mayor.

Borrar un cliente con la pieza `multiTenant` (`zen tenants delete --id acme --yes`, `DELETE /tenants/acme`) destruye
antes sus claves si `fieldEncryption` está encendida; si eso falla, no borra nada. Después revoca sus API keys y
quita sus miembros, sus invitaciones y su registro. Las filas de sus clases `tenantScoped` no se borran: sus campos
sensibles se leen como `null`.

:::caution[Las copias de seguridad y el keyring]
Lo que guarda Zenith son las claves de datos **envueltas** por la clave maestra del keyring. Borrarlas de
`_TenantKey` no las borra de una copia de seguridad: con esa copia **y** la clave maestra se pueden desenvolver y
abrir los datos viejos. Solo deja de ser así si el keyring destruye una clave por cliente (una clave maestra propia
de ese cliente, y la de sus índices ciegos), que es lo que hace `dek.destroy`. `zen fields shred` dice si el keyring
lo ofrece (`keyringDestroys` en el estado). Sin él, el borrado alcanza a la base de datos en vivo, no a sus copias.
El borrado es tan real como lo haga el proveedor del keyring: algunos (los KMS de nube) solo lo programan, de 7 a 30
días después. Entonces la respuesta y la auditoría traen `pendingUntil`, y hasta esa fecha la clave sigue existiendo
en el keyring. Una copia restaurada después de `dek.destroy` se lee como un cliente destruido: sus campos sensibles,
`null`.
Los índices ciegos (`_bi_*`) de sus filas siguen en la base y en las copias: mientras el keyring conserve la clave
de índices de ese cliente (sin `dek.destroy`), quien pueda usarla puede comprobar si una fila tenía un valor dado.
:::

## RGPD

- **Art. 32 (seguridad del tratamiento):** cifrado en reposo con claves por tenant, claves maestras fuera de la base
  de datos y del proceso, y ningún valor, clave ni texto cifrado en el log.
- **Art. 25 (protección desde el diseño):** la pieza está apagada por defecto; el esquema dice qué es sensible, y no
  se puede dejar de cifrar un campo con datos.
- **Art. 17 (supresión):** borrar el objeto borra el valor cifrado. Para un cliente entero, `zen fields shred`
  destruye sus claves, y con `dek.destroy` en el keyring eso alcanza también a las copias de seguridad
  ([Destruir las claves de un cliente](#destruir-las-claves-de-un-cliente)).
- **Art. 20 (portabilidad):** la exportación da el valor en claro a quien puede pedirla.
- **Lo que no cubre:** quien tiene la master key o una sesión con permiso ve los valores en claro, como debe. El
  cifrado protege la base de datos, sus copias y sus volcados, no una credencial robada.

## Errores

| Código | Cuándo                                                                                                                                                  |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 102    | Una consulta, un orden, un `distinct` o una agregación que el campo cifrado no puede responder; un `where` de LiveQuery que el ajuste no admite         |
| 111    | `sensitive`/`searchable` mal puestos; escribir `{"__type": "Encrypted"}`, un `_bi_*` o una operación (`Increment`, `AddUnique`…) en un campo sensible   |
| 119    | Marcar o desmarcar un campo con datos por `/schemas` (usa `zen fields encrypt`), un campo sensible sin la pieza, o escribir uno de un cliente destruido |
| 1      | Un valor que no se abre (movido, alterado o de otro tenant), o en claro fuera de una migración                                                          |

## Lo que no he comprobado

- Las funciones reales `vault_keywrap` y `vault` del engine-vault: aún no están publicadas. Las pruebas usan un doble
  de pruebas en memoria que cumple el mismo contrato, y la de integración corre contra MongoDB real con ese doble.
- ScyllaDB: el adaptador no tiene escrituras condicionales en todos los casos, y su `INSERT` sobrescribe; dos
  instancias que crean a la vez la primera clave de un tenant podrían pisarse. Con MongoDB la clave única lo impide.
- `dek.destroy` en el keyring real: el adaptador lo llama si `vault_keywrap` lo anuncia en `info().operations`, pero
  ningún keyring publicado lo ofrece todavía; la prueba usa el doble de pruebas, que lo imita.
- Que una copia de seguridad restaurada no devuelva los datos de un cliente destruido sin `dek.destroy`: no lo
  impide nada. La prueba lo comprueba al revés, para que la limitación quede a la vista.

## Relacionado

- [Seguridad](./05-seguridad.md) y [Cloud Code](./07-cloud-code.md#clases-definidas-en-código).
- [Cifrado de campos por dentro](../development/13-cifrado-de-campos.md): el contrato con el engine-vault y el diseño.
- Código: `zenith-backend/src/traits/fieldencryption/`.
