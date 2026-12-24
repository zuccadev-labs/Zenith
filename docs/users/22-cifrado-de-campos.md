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
engine-vault de syncbin (`vault_keywrap` 0.3.0 a 0.4.0 y `vault` 1.3.0 o 1.3.1; recomiendo engine-vault 0.3.2), que
Zenith carga por FFI. Cada tenant tiene una
clave de cifrado de claves (KEK) que guarda el keyring de syncbin; Zenith solo le dice dónde está el keyring y nunca
ve ni pasa una clave maestra.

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
    // Obligatorio: dónde guarda el keyring la KEK de cada tenant.
    keyring: { provider: "local", ref: "/var/lib/zenith/keyring" },
    // O en el motor Transit de un HashiCorp Vault:
    // keyring: { provider: "hashicorp", ref: "transit" },
  },
};
```

Al arrancar, Zenith abre las dos funciones del engine-vault y comprueba que tienen las operaciones que usa, también
`dek.destroy`. Después comprueba el keyring con `keyring.check` de `vault_keywrap` (0.4.0, engine-vault 0.3.2): carga
el conector del proveedor y mira que responde, sin tocar ninguna clave. **El arranque falla**, con el motivo, si falta
`keyring`, si falta la biblioteca, si le falta una operación o si el conector del keyring no está instalado: nunca se
guarda en claro lo que debía ir cifrado. También falla si un esquema (en `_SCHEMA` o en código) tiene campos sensibles
y la pieza está apagada.

Si el keyring está bien, el arranque lo dice en una línea:

```text
[fieldEncryption] keyring checked: provider=hashicorp feature=keyring_hashicorp version=0.1.2 path=/opt/syncbin/lib/libzutool_keyring_hashicorp.so
```

Con `local` no se carga nada: `feature=vault_keywrap` y `path=none (built in)`. Con un `vault_keywrap` anterior a la
0.4.0, que no tiene `keyring.check`, Zenith arranca igual y avisa: un conector que falte aparecerá en la primera
escritura de un campo sensible, ya en producción. Actualiza el engine-vault.

### El keyring

`fieldEncryption.keyring` es `{provider, ref}`: una referencia, nunca un secreto. Zenith rechaza un `keyring` (o un
`fieldEncryption`) que traiga `key` o `keyPath`, un `provider` que no sea `local` ni `hashicorp`, y cualquier otro
campo, como un token: ni la clave maestra ni una credencial pasan nunca por Zenith.

| `provider`  | `ref`                     | Dónde está la clave maestra del keyring                                                                                                                                 |
| ----------- | ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `local`     | Un directorio             | `master.key` (0600) dentro del directorio (0700), creada al primer uso; o, si el servidor tiene `SYNCBIN_KEYRING_MASTER` (64 hex) en su entorno, esa, sin crear archivo |
| `hashicorp` | La ruta del motor Transit | En Vault: cada tenant es una clave de Transit que no sale de Vault ([HashiCorp Vault](#hashicorp-vault))                                                                |

El proveedor `local` sirve para desarrollo y para un despliegue de un solo nodo: el directorio tiene que estar en
cada instancia que cifra, y ser el mismo. Para varias instancias, usa `hashicorp`. Los conectores de los KMS de nube
todavía no están disponibles en el engine-vault.

### HashiCorp Vault

Con `provider: "hashicorp"`, la función `keyring_hashicorp` del engine-vault guarda la KEK de cada tenant como una
clave del motor Transit montado en `ref`. `vault_keywrap` la carga solo de una carpeta cuyo `features.json` la liste
con su sha256, así que en el directorio de `libDir` (o `SYNCBIN_LIB_DIR`) tienen que estar:

- `libzutool_vault_keywrap.so`, `libzutool_vault.so` y `libzutool_keyring_hashicorp.so`;
- el `features/features.json` del paquete de engine-vault, que fija el sha256 de cada una. Cópialo junto a las
  bibliotecas, sin editarlo; al actualizarlas, cópialo otra vez.

`vault_keywrap` busca el conector en el `features.json` de `SYNCBIN_KEYRING_DIR`, de `SYNCBIN_LIB_DIR` y de su propia
carpeta, en ese orden, y usa la primera que lo lista. Con `installed: true` la carpeta es la del paquete que instaló
syncbin, que ya trae las tres y su `features.json`. Si falta algo, el arranque falla con el mensaje del engine-vault,
que dice qué pasa y en qué carpetas buscó:

| Qué falta                                                                                                       | El mensaje empieza                                                                                                           |
| --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| El `features.json` (la biblioteca está)                                                                         | ``the keyring provider `hashicorp` is not installed: there is libzutool_keyring_hashicorp.so in <dir> but no features.json`` |
| La entrada en `features.json`                                                                                   | ``the keyring provider `hashicorp` is not installed: the features.json in <dir> does not list keyring_hashicorp``            |
| La biblioteca y su entrada, en todas las carpetas                                                               | ``the keyring provider `hashicorp` is not installed: keyring_hashicorp is in none of these folders``                         |
| Una biblioteca cambiada: su sha256 no es el fijado                                                              | `… does not match the sha256 pinned in <dir>/features.json`                                                                  |
| entorno del proceso de Zenith, nunca de su configuración. Usa sus variables propias, `SYNCBIN_KEYRING_VAULT_*`: |                                                                                                                              |

| Variable                          | Qué es                                                                      |
| --------------------------------- | --------------------------------------------------------------------------- |
| `SYNCBIN_KEYRING_VAULT_ADDR`      | La dirección de Vault (`https://vault.interna:8200`)                        |
| `SYNCBIN_KEYRING_VAULT_TOKEN`     | El token. Obligatoria si está la dirección: sin ella, el keyring no arranca |
| `SYNCBIN_KEYRING_VAULT_NAMESPACE` | El namespace, en Vault Enterprise o HCP; sin ella, el raíz                  |

Sin `SYNCBIN_KEYRING_VAULT_ADDR`, el conector lee las de siempre de Vault: `VAULT_ADDR`, `VAULT_TOKEN` (o el
`~/.vault-token` del usuario del proceso) y `VAULT_NAMESPACE`. Nunca mezcla los dos juegos: con
`SYNCBIN_KEYRING_VAULT_ADDR` no mira ninguna `VAULT_*`, ni siquiera para el token. Las variables propias llegan con
`keyring_hashicorp` 0.1.1 (engine-vault 0.3.1); la 0.1.0 solo lee las `VAULT_*`.

Activa Transit (`vault secrets enable transit`) y dale al token solo esta política, con tu ruta en lugar de
`transit`. Las claves se llaman `syncbin-<32 hex>`, y la de un cliente destruido deja otra, `syncbin-<32 hex>-destroyed`:

```hcl title="zenith-keyring.hcl"
# Leer, crear, permitir borrar (config) y borrar la clave de cada tenant.
path "transit/keys/syncbin-*" {
  capabilities = ["read", "update", "delete"]
}
# Envolver y desenvolver claves de datos, e índices ciegos.
path "transit/encrypt/syncbin-*" {
  capabilities = ["update"]
}
path "transit/decrypt/syncbin-*" {
  capabilities = ["update"]
}
path "transit/hmac/syncbin-*" {
  capabilities = ["update"]
}
```

Sin `read` o sin `update` en `keys/` no funciona ninguna operación de claves. Sin `delete`, `dek.destroy` falla
(`keyring: failed` en `zen fields shred`) y la KEK sigue en Vault, aunque ya con `deletion_allowed`: repite el
comando cuando el token lo tenga. Rotar la clave de Transit (`vault write -f transit/keys/<nombre>/rotate`) es rotar
la KEK: Zenith reenvuelve cada clave de datos al cargarla, o todas con `zen fields rewrap`.

:::caution[No uses `VAULT_ADDR` para el keyring]
`VAULT_ADDR` es también la variable del plugin de Vault de Zenith: con ella en su entorno, el servidor guarda en
Vault el par de claves de `Zen-Internal-Token` (`zenith/<appId>/jwt-keys`), con el mismo `VAULT_TOKEN`, y exige que
la dirección sea HTTPS ([Dónde vive la clave](./05-seguridad.md#dónde-vive-la-clave)). Si el keyring lee las mismas
variables, los dos comparten Vault y token, y ese token necesita las dos políticas. Con
`SYNCBIN_KEYRING_VAULT_ADDR` y `SYNCBIN_KEYRING_VAULT_TOKEN`, el keyring tiene su conexión y su token, con solo la
política de arriba, y `VAULT_ADDR` queda para el plugin (o sin poner, si no lo usas).
:::

:::caution[Copias del keyring]
Una copia de seguridad o una instantánea del directorio del keyring (`local`), o del almacenamiento de Vault
(`hashicorp`), conserva las KEK de cada tenant, también las de un cliente destruido: con esa copia y una de
`_TenantKey` se vuelven a abrir sus datos. Deja el directorio fuera de las copias generales del servidor, o dale una
retención corta y sepárala de las copias de la base de datos; lo mismo con las instantáneas de Vault.
:::

Para el keyring `local` todavía no hay rotación de la clave maestra.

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
- **Un campo `searchable`** guarda también `_bi_<campo>`: un MAC del valor de 16 bytes (22 caracteres en base64url)
  con una clave que el keyring deriva de la KEK del tenant. Es el mismo para valores iguales, por eso permite buscar
  por igualdad.
- **Ni `{"__type": "Encrypted"}` ni `_bi_*` salen nunca** hacia un cliente: ni por `/classes`, `/batch`, GraphQL,
  LiveQuery, Cloud Code, exportaciones o agregaciones. Un cliente tampoco puede escribirlos (111).

### Claves por tenant

Cada tenant tiene su propia clave de datos (DEK). El tenant es la app; en una clase `tenantScoped`
([Cloud Code](./07-cloud-code.md#clases-definidas-en-código)), cada cliente de la pieza `multiTenant` tiene la suya.
Las claves de datos se guardan **envueltas** por la KEK del tenant (`zwrap:v2:…`) en `_TenantKey`, una clase que nada
por encima de la base de datos puede leer ni escribir, tampoco la master key. Desenvueltas, viven en memoria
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

| Camino                                             | Qué ve                                                                                                                |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `/classes`, `/batch`, GraphQL, `include`           | El valor en claro, con el ACL y el CLP de siempre                                                                     |
| Triggers (`beforeSave`, `afterSave`, `afterFind`…) | El valor en claro                                                                                                     |
| `Zen.DB` y las piezas del motor                    | El valor en claro                                                                                                     |
| LiveQuery                                          | El valor en claro; los eventos que viajan entre réplicas en `_LiveQueryEvent` van cifrados                            |
| Webhooks y automatizaciones                        | El valor en claro para quien lo recibe; el evento espera cifrado en la base (los webhooks, con `WEBHOOK_SECRETS_KEY`) |
| Exportaciones (CSV, portabilidad del RGPD)         | El valor en claro, para quien puede exportarlo                                                                        |
| La base de datos, sus copias y `_LiveQueryEvent`   | Solo valores cifrados y claves envueltas                                                                              |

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
| La KEK o la clave maestra      | En el keyring (syncbin)                                                | Al cargar una clave de datos envuelta con la anterior, Zenith la reenvuelve con la nueva. `zen fields rewrap` las reenvuelve todas ya |
| La clave de datos de un tenant | `zen fields rotate` (la de la app) o `zen fields rotate --tenant acme` | Crea una clave nueva y recifra cada clase con campos sensibles; los valores viejos se leen mientras tanto                             |

El keyring `local` no rota todavía ni la clave maestra ni las KEK: `zen fields rewrap` reenvuelve cada clave de datos
con la misma KEK. Con `hashicorp`, la KEK se rota en Vault ([HashiCorp Vault](#hashicorp-vault)). Rotar la clave de
datos de un tenant funciona con los dos.

`zen fields status` lista las clases con campos sensibles, los campos en migración, las claves de cada tenant (sin
la clave envuelta), el proveedor del keyring y los clientes destruidos. `zen fields reencrypt <Clase>` recifra una sola clase.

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
3. Pide al keyring que destruya la KEK de ese cliente (`dek.destroy`), y con ella la clave de sus índices ciegos, que
   se deriva de la KEK.
4. Deja una línea de auditoría: `event.dataset: zenith.field_encryption`, `event.action: field_encryption.shred`,
   quién (`zenith.actor`), qué cliente (`tenant.id`), cuándo (`@timestamp`), cuántas claves y qué hizo el keyring.
   Nunca una clave, envuelta o no.

Es irreversible y no tiene vuelta atrás a propósito: un cliente destruido no vuelve a tener claves, ni de forma
explícita. Su id queda quemado: la pieza `multiTenant` no deja crear otro cliente con él (137). Repetir el comando
no hace daño (`already: true`) y reintenta el paso del keyring si falló (`keyring: failed` en la respuesta). Las claves de la app (sin `--tenant`) no se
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
Lo que guarda Zenith son las claves de datos **envueltas** por la KEK del tenant. `dek.destroy` borra esa KEK del
keyring, así que una copia de `_TenantKey` restaurada después ya no se desenvuelve: el keyring responde «tenant key
destroyed» y sus campos sensibles se leen como `null`. Con la KEK se va también la clave de sus índices ciegos, así
que sus `_bi_*` dejan de servir para comprobar valores.

Aunque una copia de toda la base anterior a la destrucción vuelva sin la lápida, el keyring tampoco le da al cliente
una clave nueva ni un índice ciego: escribir sigue siendo 119, las consultas de igualdad no encuentran sus filas y
leer da `null`. Zenith nunca le pide al keyring que lo recree. Repite `zen fields shred` tras restaurar para que
`zen fields status` lo vuelva a listar como destruido.

El borrado es tan real como lo haga el keyring. Con `local` y con `hashicorp` es inmediato. Un keyring que solo programe el borrado
responde `keyringImmediate: false` (también en la auditoría, `zenith.keyring_immediate`), y hasta entonces la KEK
sigue existiendo. Una copia del directorio del keyring hecha antes de destruir al cliente conserva su KEK: por eso
ese directorio no debe ir en las copias generales ([El keyring](#el-keyring)).
:::

## RGPD

- **Art. 32 (seguridad del tratamiento):** cifrado en reposo con claves por tenant, claves maestras fuera de la base
  de datos y del proceso, y ningún valor, clave ni texto cifrado en el log.
- **Art. 25 (protección desde el diseño):** la pieza está apagada por defecto; el esquema dice qué es sensible, y no
  se puede dejar de cifrar un campo con datos.
- **Art. 17 (supresión):** borrar el objeto borra el valor cifrado. Para un cliente entero, `zen fields shred`
  destruye sus claves y su KEK en el keyring (`dek.destroy`), y eso alcanza también a las copias de `_TenantKey`
  ([Destruir las claves de un cliente](#destruir-las-claves-de-un-cliente)), no a una copia del directorio del keyring.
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

- Las funciones reales están probadas solo en linux/amd64 (engine-vault 0.3.0, 0.3.1 y 0.3.2: `vault_keywrap` 0.3.0,
  0.3.1 y 0.4.0, `vault` 1.3.0 y 1.3.1 y `keyring_hashicorp` 0.1.0, 0.1.1 y 0.1.2, firmadas, de registry.zucca.dev),
  con MongoDB y los keyrings `local` y `hashicorp`:
  sellar y leer, igualdad por índice ciego, rotar y recifrar, reenvolver, destruir y restaurar sin la lápida
  (`tests/integration/field-encryption-engine-vault.test.ts`). En linux/arm64, no.
- La comprobación del keyring al arrancar, con las bibliotecas de engine-vault 0.3.2: `local`, `hashicorp` con su
  `features.json`, sin la biblioteca y con la biblioteca sin `features.json`. El caso de un `features.json` que no
  lista el conector y el de un sha256 que no coincide, no; ni `SYNCBIN_KEYRING_DIR`. El aviso de un `vault_keywrap`
  sin `keyring.check`, con las bibliotecas de engine-vault 0.3.1 y con el doble de pruebas.
- `hashicorp`, solo contra un Vault 2.2.2 en modo dev con un token que tenía únicamente la política de arriba: ni
  OpenBao, ni un namespace (`SYNCBIN_KEYRING_VAULT_NAMESPACE` o `VAULT_NAMESPACE`), ni TLS, ni un clúster. Con la
  0.1.1, las dos formas de darle la conexión: `SYNCBIN_KEYRING_VAULT_ADDR` y `SYNCBIN_KEYRING_VAULT_TOKEN` con un
  `VAULT_ADDR` que apuntaba a otra parte, y solo `VAULT_ADDR` y `VAULT_TOKEN`.
- ScyllaDB: el adaptador no tiene escrituras condicionales en todos los casos, y su `INSERT` sobrescribe; dos
  instancias que crean a la vez la primera clave de un tenant podrían pisarse. Con MongoDB la clave única lo impide.
- Varias instancias con el keyring `local`: tienen que compartir el directorio (o la misma
  `SYNCBIN_KEYRING_MASTER` y las mismas KEK). No lo he probado con un directorio compartido por red.
- Un keyring que solo programe el borrado (`immediate: false`): ninguno publicado lo hace; solo el doble de pruebas.

## Relacionado

- [Seguridad](./05-seguridad.md) y [Cloud Code](./07-cloud-code.md#clases-definidas-en-código).
- [Cifrado de campos por dentro](../development/13-cifrado-de-campos.md): el contrato con el engine-vault y el diseño.
- Código: `zenith-backend/src/traits/fieldencryption/`.
