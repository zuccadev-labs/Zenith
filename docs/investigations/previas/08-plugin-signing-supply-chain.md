---
description: "Investigación previa al código actual: por qué firmo los manifiestos de plugins con Ed25519, canonicalizo con JCS y confío en las claves la primera vez que las veo."
tipo: investigacion
estado: histórica
fecha: 2026-06-06
---

# ¿Cómo sé quién escribió un plugin antes de cargarlo?

> **Nota del 2026-11-26.** La escribí antes del código actual: sus imports y rutas (`@zenith/core`, `src/cli/`…)
> no son los de hoy. La dejo porque explica de dónde salen varias decisiones. Lo vigente está en
> [Usar Zenith](../../users/README.md).
>
> En esta, además: el comando se llama hoy `zen plugin` (`keygen`, `sign`, `verify`, `trust`, `revoke`, `list`),
> no `zenith plugin`, y el código está en `zenith-backend/src/security/plugin-signing/`. La decisión quedó en el
> [ADR 004](../adr/04-plugin-signing.md).

Con una firma Ed25519 sobre un manifiesto que viaja junto al plugin, verificada al arrancar contra un almacén de
claves de confianza. El lockfile con el SHA-256 de cada plugin detectaba que un archivo cambiara, pero no quién lo
había escrito. Elegí Ed25519 por velocidad y determinismo, JCS para que el JSON firmado sea siempre el mismo byte a
byte, y confianza en la primera clave que se ve (TOFU) en lugar de Sigstore, porque la amenaza es alguien de dentro
y no quería depender de una infraestructura externa. Cerraba el hallazgo H-5 de la revisión de seguridad.

## Lo que me planteé

El loader de plugins (`src/mod.ts:427-477`) comprobaba que cada `.ts` o `.js` del directorio de plugins coincidiera
con el SHA-256 declarado en `plugins.lock.json`. Eso detecta que un archivo cambie, pero **no quién lo escribió**:
cualquiera con permiso de escritura en el repositorio puede añadir un plugin malicioso con un SHA-256 válido.

```
1. Developer "comprometido" hace commit de crm.plugin.ts (backdoor)
2. Regenere plugins.lock.json con el SHA-256 del backdoor
3. CI/CD (sin firma) lo acepta
4. Producción ejecuta código arbitrario del atacante
```

El mismo problema tiene variantes:

- Alguien de dentro con permiso legítimo de `git push`.
- Una cuenta de desarrollo robada con phishing.
- Un ataque de intermediario contra el remoto de git (sin TLS obligatorio).
- Un lockfile desactualizado que permite volver a una versión vulnerable.

La pregunta era cómo probar la autoría de cada plugin sin añadir fricción a quien empieza y sin depender de un
servicio de terceros.

## Qué comparé

### Ed25519 frente a RSA y ECDSA P-256

| Criterio                   | Ed25519                    | RSA-2048  | ECDSA P-256            |
| -------------------------- | -------------------------- | --------- | ---------------------- |
| Tamaño de la firma         | 64 bytes                   | 256 bytes | 64 bytes               |
| Verificaciones por segundo | ~70k                       | ~2k       | ~10k                   |
| Nivel de seguridad         | 128 bits                   | 112 bits  | 128 bits               |
| Determinista               | Sí (RFC 8032 §5.1.6)       | No        | No (necesita RFC 6979) |
| Curva                      | Twisted Edwards (completa) | —         | NIST P-256             |
| WebCrypto                  | Sí (Deno 2.x, Node 18+)    | Sí        | Sí                     |
| HSM                        | Limitado                   | Amplio    | Amplio                 |

Me quedé con Ed25519 por cuatro motivos:

1. **La velocidad importa:** la verificación corre en cada arranque. Con 50 plugins, calculé unos 25 ms con
   RSA-2048 frente a unos 0,15 ms con Ed25519.
2. **El determinismo:** sin RFC 6979, ECDSA P-256 da una firma distinta cada vez para la misma entrada (depende de
   un `k` aleatorio). Eso rompe la reproducibilidad de las pruebas y complica el análisis forense.
3. **La curva:** desconfío de las curvas NIST desde el caso Dual_EC_DRBG. Ed25519 (Bernstein, 2011) usa una curva
   de Edwards completa, con una estructura de grupo sencilla.
4. **El tamaño del manifiesto:** 64 bytes de firma frente a 256 de RSA dan archivos `.manifest.json` cuatro veces
   más pequeños y diffs de git más legibles.

Acepté el soporte limitado de HSM. Si un entorno lo exige, se puede añadir una capa que use PKCS#11 (mismo
formato, otro backend); el formato de almacenamiento (SPKI/PKCS8 en base64) es compatible.

### JCS (RFC 8785) frente a otras formas canónicas de JSON

Si firmo un objeto JSON con las claves en otro orden, la firma cambia aunque el contenido sea el mismo:

```json
{"a": 1, "b": 2}  ← firma X
{"b": 2, "a": 1}  ← firma Y (X ≠ Y)
```

Sin canonicalizar, quien firma y quien verifica no podrían comparar firmas de forma estable. JCS (RFC 8785) lo
resuelve con reglas claras:

1. Las claves de los objetos, ordenadas por unidades de código UTF-16.
2. Sin espacios.
3. Escapes JSON estándar (RFC 8259).
4. Los números, en la forma más corta que se lee de vuelta igual.
5. Los arrays conservan su orden (en el esquema, el orden **tiene** significado).

Lo que descarté:

- **Canonical XML (C14N):** no aplica; el esquema es JSON.
- **JWT o JWS:** encapsulan, no canonicalizan. Habría que usar JCS encima igualmente.
- **Normalización de JSON-LD:** excesiva; la semántica RDF no me sirve.
- **Una solución propia:** reinventar la rueda y meter fallos. RFC 8785 es un estándar de la IETF que usan Sigstore
  y TUF.

### SPKI y PKCS8 frente a los 32 bytes en crudo

WebCrypto distingue estos formatos de exportación:

| Formato | Tipo                                      | Tamaño Ed25519 | Uso típico           |
| ------- | ----------------------------------------- | -------------- | -------------------- |
| `raw`   | Public: 32 bytes / Private: 32 bytes seed | 32             | Schnorr, libs custom |
| `spki`  | Public key X.509                          | 44 bytes       | TLS, X.509 chains    |
| `pkcs8` | Private key X.509                         | 48 bytes       | HSM, PKI corporate   |

Elegí SPKI para la clave pública y PKCS8 para la privada. El motivo principal: si exporto en `raw` y vuelvo a
importar con `crypto.subtle.importKey("raw", bytes, {name: "Ed25519"}, ...)`, WebCrypto **no distingue** una clave
pública de la semilla de una privada (las dos son 32 bytes). Me pasó durante el desarrollo: `verify()` recibió por
error una clave privada y falló con `Key is not a public key`.

SPKI y PKCS8 llevan una cabecera que identifica el tipo, así que la ambigüedad desaparece, y son los formatos que
entiende cualquier herramienta externa (OpenSSL, `age`, `cosign`, los HSM). Cuestan 60 caracteres en base64 frente
a 44: nada que afecte al rendimiento ni al uso.

### TOFU frente a Certificate Transparency y Sigstore

**Certificate Transparency**, la de los certificados HTTPS, necesita:

- registros públicos de solo añadir, operados por terceros;
- monitores que vigilen esos registros;
- un protocolo gossip entre réplicas;
- auditar los SCT (Signed Certificate Timestamps).

**Sigstore/cosign** necesita:

- Fulcio: un proveedor OIDC que emite certificados efímeros ligados a una identidad;
- Rekor: un registro de transparencia público;
- metadatos TUF para las claves de Fulcio y Rekor.

No los usé en la primera versión por tres motivos:

1. **Un despliegue de un solo inquilino no necesita transparencia global.** Un clúster de Zenith no es un registro
   de paquetes con millones de publicadores: tiene unas decenas de plugins internos. TOFU llega de sobra a cientos
   de claves.
2. **No quería atar Zenith a una infraestructura externa.** Fulcio y Rekor los opera la Linux Foundation; si se
   caen, el clúster no debería quedarse sin arrancar.
3. **Sigstore y CT son para la cadena de suministro pública.** Aquí la amenaza principal es alguien de dentro, no
   un atacante que quiere colar código en un paquete popular. Contra el de dentro sirve la autenticación
   criptográfica, no la transparencia.

Si algún día hay una raíz de confianza oficial de Zenith, el almacén puede incluir claves firmadas por ella. Y si
una organización quiere integrarse con Sigstore, el manifiesto es compatible: basta cambiar el campo `alg`.

## Qué decidí

Una cadena de confianza Ed25519 con política **TOFU** (Trust On First Use), como hacen `cargo`, los módulos de Go y
la firma de npm cuando no hay una PKI global:

```
Author (developer)
  └─ Genera par Ed25519 (privada + pública)
  └─ Firma el PluginManifest con su clave privada
        └─ Backend verifica firma con clave pública del TrustStore
                └─ TrustStore: ~/.zenith/trusted-keys.json + <project>/.zenith/trusted-keys.json
```

El manifiesto firmado viaja junto al plugin (`<plugin>.manifest.json`) y se versiona en el repositorio. El backend
rechaza el plugin si:

- falta el manifiesto y hay un almacén de confianza activo;
- la firma no se verifica;
- la clave está revocada;
- el SHA-256 del archivo no coincide con el del manifiesto;
- el nombre o el tamaño no coinciden.

### Dos almacenes de confianza: global y de proyecto

Dos niveles, para dos públicos:

| Nivel        | Ruta                                  | Quién lo escribe                      | Quién lo lee        |
| ------------ | ------------------------------------- | ------------------------------------- | ------------------- |
| **Global**   | `~/.zenith/trusted-keys.json`         | Quien desarrolla (sus propias claves) | Todos sus proyectos |
| **Proyecto** | `<project>/.zenith/trusted-keys.json` | Quien opera el clúster (CI/CD)        | Solo ese proyecto   |

Un caso real:

```
Developer "alice" tiene sus propias keys en ~/.zenith/.
Hace PR a proyecto "acme-crm" con un plugin firmado.
Operator del cluster revisa el PR, valida la keyId, y la agrega a
acme-crm/.zenith/trusted-keys.json.
En CI, el backend lee el trust store merged (global + project).
Project pisa a global si hay conflicto.
```

Es el mismo patrón que `~/.gitconfig` frente a `<repo>/.git/config`, `~/.npmrc` frente a `<project>/.npmrc` o
`~/.ssh/known_hosts`. Se entiende sin explicarlo.

### Abierto en desarrollo, cerrado ante una firma mala

```typescript
if (trust && trust.keys.length > 0) {
  // STRICT MODE: trust store activo → todos los plugins deben estar firmados
} else {
  // LEGACY MODE: solo SHA-256 contra lockfile (compatibilidad)
}
```

**En desarrollo** (sin `--mode=production`), sin almacén de confianza el loader funciona como antes. Así quien
empieza no tiene fricción.

**En producción** (`--mode=production`), quien opera el clúster debe configurar el almacén antes de desplegar. Si
no lo hace, el loader vuelve al modo anterior, pero el lockfile ya es obligatorio, así que sigue protegido contra
cambios accidentales. Para exigir firma en todos los plugins basta con crear un almacén con al menos una clave.

Una firma con una clave revocada se rechaza **siempre**, también en desarrollo: indica que la clave está
comprometida, no un despiste de quien desarrolla.

### Canonicalizar al guardar

El almacén de confianza se guarda en forma canónica (JCS) por dos razones:

1. **Diffs estables en git.** Sin canonicalizar, dos personas con el mismo almacén lógico podrían tener textos
   distintos y generar diffs falsos en las PR.
2. **Un rastro de auditoría reproducible.** A la pregunta «¿en qué claves confiábamos el día del incidente?» se
   responde byte a byte.

Al cargar también se valida y se canonicaliza: si alguien edita el archivo a mano con otros espacios, la siguiente
escritura lo normaliza.

### La estructura

```
src/security/plugin-signing/
├── mod.ts              # barrel público (re-exports)
├── types.ts            # Schema: PluginArtifact, Signature, TrustStore
├── canonical.ts        # JCS (RFC 8785)
├── keys.ts             # Ed25519 keygen, sign, verify, fingerprint
├── manifest.ts         # Build, sign, parse, validate
├── trust-store.ts      # Load/save merge global+project
└── verifier.ts         # End-to-end verify con 12 failure modes
```

Cada archivo tiene una sola responsabilidad. `mod.ts` exporta solo lo público, así que puedo cambiar lo interno sin
romper la API.

### El manifiesto (v1.0)

```typescript
interface SignedPluginManifest {
  manifestVersion: "1.0"; // constante, bump si cambia schema
  plugin: {
    name: string; // basename del archivo (ej. "crm.plugin.ts")
    version: string; // semver (1.2.3 o 1.2.3-rc.1)
    sha256: string; // 64 hex chars, SHA-256 del archivo
    size: number; // bytes, integer
    permissions: PluginPermission[]; // subset de API key scopes
    author: {
      id: string; // "acme-corp", lowercase alphanumeric + hyphens
      keyId: string; // "acme-corp-ed25519-A11B3055"
      contact?: string; // email del autor (opcional, no validado)
    };
  };
  signature: {
    alg: "Ed25519"; // por ahora solo Ed25519
    keyId: string; // debe matchear plugin.author.keyId
    value: string; // 88 chars base64 = 64 raw bytes
    signedAt: string; // ISO-8601 timestamp (audit only)
  };
}
```

Lo que valida `validateManifest`:

- `manifestVersion === "1.0"`: una versión futura es un cambio incompatible.
- `plugin.name` cumple `^[a-zA-Z0-9._-]+$`, lo que impide un recorrido de rutas (`../etc/passwd` no pasa).
- `plugin.version` es semver.
- `plugin.sha256` tiene exactamente 64 caracteres hexadecimales.
- `plugin.size` es un entero ≥ 0.
- `plugin.permissions` es un array de strings, sin enum estricto, para poder ampliarlo sin romper nada.
- `plugin.author.id` va en minúsculas con guiones.
- `signature.alg === "Ed25519"`.
- `signature.keyId === plugin.author.keyId`, para que no se firme con una clave distinta de la declarada.
- `signature.signedAt` es ISO-8601.

Lo que no valido, a propósito:

- `signedAt` frente al desfase de reloj. La firma no caduca: deja de valer cuando se revoca la clave.
- `version` frente a un registro externo. No hay una «última versión» canónica; Zenith es un BaaS, no un gestor de
  paquetes.

### El verificador

```typescript
async function verifyPlugin(opts: VerifyOptions): Promise<VerificationResult> {
  // Paso 1: Validar estructura
  //   Falla: manifest_malformed
  let manifest = validateManifest(opts.manifest);

  // Paso 2: Verificar que el basename del path matchea el nombre declarado
  //   Falla: plugin_name_mismatch
  if (basename(opts.pluginPath) !== manifest.plugin.name) return FAIL;

  // Paso 3: Buscar la key en el trust store
  //   Falla: key_not_trusted
  const key = findKey(opts.trust, manifest.plugin.author.keyId);
  if (!key) return FAIL;

  // Paso 4: Verificar que la key no esté revocada
  //   Falla: key_revoked (a menos que allowRevoked=true)
  if (key.revokedAt && !opts.allowRevoked) return FAIL;

  // Paso 5: Verificar firma Ed25519
  //   Falla: signature_invalid
  const ok = await verifyPluginSignature({ manifest, publicKeyB64: key.publicKey });
  if (!ok) return FAIL;

  // Paso 6: Re-hashear el archivo del plugin
  //   Falla: plugin_sha256_mismatch
  const actual = sha256_of_file(opts.pluginPath);
  if (actual !== manifest.plugin.sha256) return FAIL;

  // Paso 7: Re-medir tamaño
  //   Falla: plugin_size_mismatch
  if (fileSize !== manifest.plugin.size) return FAIL;

  return OK;
}
```

El orden tiene motivo:

1. **El manifiesto primero:** si el JSON está roto, no leo el disco.
2. **El nombre antes del hash:** ahorra E/S.
3. **La clave antes de la firma:** si la clave no es de confianza, no hago criptografía de más.
4. **La revocación antes de la firma:** el caso habitual de «clave revocada» no necesita mirar la firma.
5. **La firma antes de volver a calcular el hash:** con una firma inválida no leo el archivo (evita el ataque de un
   plugin de 10 GB con firma falsa).
6. **El SHA-256 antes del tamaño:** el tamaño solo se mide si el hash ya coincide.

En el mejor caso son tres búsquedas en memoria, una verificación y una lectura pequeña. En el peor, leer y hashear
un archivo grande; los pasos 1 a 4 evitan llegar ahí en los casos caros.

### JCS, la implementación

```typescript
function canonicalize(value: Json): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return formatNumber(value);
  if (typeof value === "string") return escapeString(value);
  if (Array.isArray(value)) {
    return "[" + value.map(canonicalize).join(",") + "]";
  }
  // Object: sort keys lexicographically by code point
  const keys = Object.keys(value).sort();
  const pairs: string[] = [];
  for (const k of keys) {
    pairs.push(escapeString(k) + ":" + canonicalize(value[k]));
  }
  return "{" + pairs.join(",") + "}";
}
```

- **Sin librerías externas** como `canonicalize` de npm: no tener dependencias es una propiedad que quiero en
  Zenith.
- **El orden de claves es el de `Array.prototype.sort` por defecto.** JCS ordena por unidades de código UTF-16, que
  es justo lo que compara ese `sort`. `localeCompare` o `Intl.Collator` no sirven: ordenan según el idioma.
- **NaN e Infinity se rechazan.** No aparecen en el esquema (todo son strings, enteros o arrays de strings); es una
  defensa temprana.
- **Escapes JSON estándar (RFC 8259):** `\u` para los caracteres de control por debajo de 0x20 y pares sustitutos
  para lo que queda fuera del BMP.

### La mezcla de almacenes

```typescript
async function loadMergedTrustStore(projectRoot: string): Promise<TrustStore> {
  const globalStore = await loadTrustStore(globalTrustPath());
  const projectStore = await loadTrustStore(projectTrustPath(projectRoot));

  // Project pisa a global si tienen el mismo keyId
  const merged = new Map<string, TrustedAuthorKey>();
  for (const k of globalStore.keys) merged.set(k.keyId, k);
  for (const k of projectStore.keys) merged.set(k.keyId, k);

  return {
    version: "1.0",
    keys: [...merged.values()].sort((a, b) => a.keyId.localeCompare(b.keyId)),
  };
}
```

Uso un `Map` porque conserva el orden de inserción: cuando el de proyecto pisa al global, el orden del resultado es
estable. Y ordeno al final porque la salida canónica va a git: dos personas con las mismas claves obtienen los
mismos bytes.

### Los fallos, catalogados

Cada `VerificationFailure` tiene un código propio para alertas y logs:

| Código                         | Cuándo                                     | Gravedad     | Acción                                       |
| ------------------------------ | ------------------------------------------ | ------------ | -------------------------------------------- |
| `manifest_version_unsupported` | `manifestVersion` ≠ "1.0"                  | ERROR        | Rechazar, registrar y abrir una incidencia   |
| `manifest_malformed`           | JSON inválido o campos que faltan          | ERROR        | Rechazar y registrar                         |
| `signature_alg_unsupported`    | `alg` ≠ "Ed25519"                          | ERROR        | Rechazar (más adelante, admitir otros)       |
| `signature_missing`            | Falta el campo `signature`                 | ERROR        | Rechazar                                     |
| `signature_value_malformed`    | Base64 inválido o longitud ≠ 88 caracteres | ERROR        | Rechazar                                     |
| `signature_invalid`            | La verificación Ed25519 devuelve `false`   | **CRITICAL** | Rechazar y alertar (intento de manipulación) |
| `keyid_mismatch`               | `sig.keyId` ≠ `plugin.author.keyId`        | **CRITICAL** | Rechazar (anomalía; registro forense)        |
| `key_not_trusted`              | El `keyId` no está en el almacén           | ERROR        | Rechazar y sugerir `zenith plugin trust`     |
| `key_revoked`                  | La clave tiene `revokedAt`                 | **CRITICAL** | Rechazar y alertar (clave comprometida)      |
| `plugin_name_mismatch`         | basename ≠ `manifest.plugin.name`          | **CRITICAL** | Rechazar (manifiesto incorrecto)             |
| `plugin_sha256_mismatch`       | El hash del archivo no es el declarado     | **CRITICAL** | Rechazar y alertar (manipulación)            |
| `plugin_size_mismatch`         | El tamaño no es el declarado               | ERROR        | Rechazar (archivo truncado o ampliado)       |

Los **CRITICAL** deberían disparar alertas en el equipo de seguridad. Los **ERROR** son fallos de configuración
(alguien olvidó firmar o añadir la clave), no necesariamente ataques.

### Dentro del loader

```
┌────────────────────────────────────────────────────────────────┐
│  src/mod.ts:427-477 (boot sequence)                            │
├────────────────────────────────────────────────────────────────┤
│  1. Leer plugins.lock.json (legacy SHA-256 layer)              │
│  2. Leer trust store (new)                                    │
│  3. Para cada plugin:                                          │
│     a. Verificar SHA-256 contra lockfile  (defense in depth)   │
│     b. Si trust store activo:                                  │
│        - Verificar que existe <plugin>.manifest.json           │
│        - Llamar verifyPlugin()                                 │
│     c. import(pluginUrl)                                       │
└────────────────────────────────────────────────────────────────┘
```

Si no hay almacén de confianza, el loader se comporta como antes y los proyectos existentes siguen funcionando.
Para exigir firma, basta con crear un almacén con al menos una clave.

### Los comandos

```bash
zenith plugin keygen <author-id>
  # Genera par Ed25519 en ~/.zenith/keys/<author-id>.{pub,priv}
  # Permisos 600 en la privada (Unix)

zenith plugin sign <plugin-file> --author=<id> --version=<semver> \
                          --permissions="data:read,data:write"
  # Crea <plugin-file>.manifest.json firmado
  # Busca la private key en: --key, ZENITH_PLUGIN_KEY, ~/.zenith/keys/

zenith plugin verify <plugin-file>
  # Verifica contra el trust store merged

zenith plugin trust <keyId> <publicKeyB64> --label="..."
  # Agrega al trust store del PROYECTO (no global)

zenith plugin revoke <keyId> --reason="..."
  # Marca como revocada (en project store)

zenith plugin list
  # Lista todas las keys (merged global + project)
```

Los subcomandos siguen la convención de `git`, `npm` y `cargo`, para que no haya que leer la documentación.

### Dónde viven las claves privadas

```
~/.zenith/keys/
├── acme-corp.pub    ← texto plano, base64 (60 chars)
├── acme-corp.priv   ← texto plano, base64 (64 chars), permisos 600
└── ...
```

En Unix, el `chmod 600` se aplica solo. En Windows no: Deno no expone las ACL de NTFS, así que hay que proteger el
directorio a mano. En producción doy por hecho que las claves están en un gestor de secretos (Vault, AWS Secrets
Manager), no en disco.

No cifro las claves en reposo: una contraseña maestra obligaría a escribirla en cada `sign`. Doy por seguro el
sistema de archivos de quien desarrolla. En el CI, la clave llega por la variable `ZENITH_PLUGIN_KEY` y no toca el
disco.

Tampoco usé HSM ni YubiKey en esta versión: WebCrypto no expone todavía de forma portable una `CryptoKey`
`extractable: false` respaldada por un HSM. El plan era una interfaz `KmsSigner` que use `@aws-sdk/client-kms` o
similar sin cambiar la API pública de `signPlugin`.

### Los permisos del plugin y las API keys

`plugin.permissions` es un subconjunto de `ApiKeyScope` (de las API keys). Eso permite, más adelante, una doble
comprobación:

```
Request llega con API key scope = "data:read"
Plugin cargado tiene permissions = ["data:read", "data:write"]
→ Backend debe rechazar: el plugin requiere más permisos
   que los que la API key otorga
```

Ese cruce lo dejé para después, pero el esquema ya lo admite. Los scopes están en el [ADR 003](../adr/03-api-keys.md).

### Lo que esto no resuelve

| Limitación                                          | Mitigación posible                                      | Cuándo                            |
| --------------------------------------------------- | ------------------------------------------------------- | --------------------------------- |
| El backend que verifica está comprometido (rootkit) | Atestación en ejecución (Intel TDX, AMD SEV, AWS Nitro) | Más adelante                      |
| El autor pierde su clave privada                    | Copia segura o KMS                                      | Es cosa de quien desarrolla       |
| Se reutiliza un manifiesto antiguo válido           | Revocar versiones y fijar semver en el lockfile         | Más adelante (firma de versiones) |
| Vulnerabilidades en el código del plugin            | Análisis de dependencias (Snyk, Dependabot)             | Fuera de Zenith                   |
| La máquina del autor está comprometida (keylogger)  | HSM, FIDO2, TPM                                         | Más adelante                      |

Y lo que acepté:

1. **El SHA-256 sigue haciendo falta.** No quito el lockfile: alguien puede borrar el manifiesto, y el hash lo
   detecta. Son dos capas.
2. **El almacén se confía a quien opera.** Un operador malicioso puede añadir cualquier clave pública. La
   protección es contra una cuenta de desarrollo comprometida o alguien de dentro con acceso limitado, no contra
   quien tiene root.
3. **Ed25519 sin HSM.** En un entorno regulado (PCI-DSS, FIPS 140-2) puede no bastar; habría que ampliar la
   interfaz de firma.
4. **No hay transparencia de claves.** Si un atacante intercepta el primer `git pull` con un manifiesto firmado por
   una clave que nadie vio antes, no hay forma de detectarlo. TOFU es lo más práctico sin CT ni Sigstore.

Los proyectos que ya existían siguen igual: el almacén es opcional. Los plugins de `src/plugins/`, sin firmar,
funcionan en el modo anterior; para exigir firma hay que firmarlos y añadir la clave al almacén. El lockfile
`plugins.lock.json` se queda como primera capa (SHA-256); el manifiesto firmado es la segunda (autoría). No pienso
quitar el lockfile.

### Cómo se opera

Quien desarrolla, una vez:

```bash
# Generar claves (una vez)
$ zenith plugin keygen acme-corp
   keyId:    acme-corp-ed25519-A11B3055
   pública:  ~/.zenith/keys/acme-corp.pub
   privada: ~/.zenith/keys/acme-corp.priv  (permisos 600)

# Distribuir la pública al operator (PR, ticket, email seguro)
# Nunca compartir la privada
```

Por cada plugin:

```bash
$ zenith plugin sign plugins/crm.plugin.ts \
    --author=acme-corp \
    --version=1.2.3 \
    --permissions="data:read,data:write"

# Crea plugins/crm.plugin.ts.manifest.json
# Commitea AMBOS archivos al repo
```

Quien opera, una vez por autor:

```bash
# Agregar la key del developer al trust store del proyecto
$ zenith plugin trust acme-corp-ed25519-A11B3055 <base64-pubkey> \
    --label="acme-corp prod key 2024"

# Crea .zenith/trusted-keys.json en el proyecto
# Commitea al repo (este archivo NO contiene secrets)
```

Si se compromete una clave:

```bash
# 1. Revocar inmediatamente
$ zenith plugin revoke acme-corp-ed25519-A11B3055 --reason="phishing 2024-Q1"

# 2. Verificar el estado actual
$ zenith plugin list
   acme-corp-ed25519-A11B3055  [REVOCADA]  reason=phishing 2024-Q1

# 3. Solicitar al author que genere un nuevo par
# 4. Solicitar re-firma de TODOS los plugins firmados con la key vieja
# 5. Update del trust store con la nueva key
```

Con los plugins en el repositorio, rotar es volver a firmar y abrir una PR. Si están en un registro externo,
depende de su proceso de publicación.

Las métricas que propuse para vigilarlo:

- `zenith_plugin_verify_total{result="ok|rejected"}`, contador.
- `zenith_plugin_verify_failure_total{reason="key_revoked|signature_invalid|..."}`, contador por modo de fallo.
- `zenith_truststore_keys_total{state="active|revoked"}`, gauge.
- Alertas:
  - cualquier `signature_invalid` → **CRITICAL** (intento de manipulación);
  - cualquier `key_revoked` → **CRITICAL** (se está usando una clave que fue de confianza);
  - `plugin_sha256_mismatch` → **CRITICAL** (el archivo cambió después de firmarse);
  - un pico de `key_not_trusted` → **WARNING** (alguien nuevo o un ataque).

## Qué medí

| Qué                                         | Antes           | Después                                        |
| ------------------------------------------- | --------------- | ---------------------------------------------- |
| Detecta un ataque a la cadena de suministro | No              | Sí                                             |
| Detecta un plugin con puerta trasera        | No              | Sí (clave revocada)                            |
| Prueba de autoría                           | No              | Sí (Ed25519)                                   |
| Rotación de claves sin parar el servicio    | —               | Sí (varias claves por autor)                   |
| Tiempo de verificación                      | <1 ms (SHA-256) | ~3 ms (verificación Ed25519)                   |
| Pruebas de firma de plugins                 | 0               | 34                                             |
| Adopción                                    | —               | Sin fricción (modo anterior si no hay almacén) |

Las 34 pruebas se repartían así:

| Archivo            | Pruebas | Qué cubren                                                                                                                               |
| ------------------ | ------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **keys.ts**        | 8       | Generación, huella, firma y verificación de ida y vuelta, claves de tamaño erróneo, rechazo con otra clave                               |
| **canonical.ts**   | 4       | Orden de claves, sin espacios, escapes, orden de arrays                                                                                  |
| **manifest.ts**    | 5       | Validación al construir, firma y verificación, `keyId` distinto, `parseManifest`, `validateManifest`                                     |
| **trust-store.ts** | 5       | `addKey`, rechazo de duplicados, revocar, quitar, guardar y cargar                                                                       |
| **verifier.ts**    | 8       | Caso normal y 7 modos de fallo (nombre, `key_not_trusted`, `key_revoked`, `signature_invalid`, SHA-256, manifiesto roto, `allowRevoked`) |
| **integración**    | 1       | Ciclo completo: generar → firmar → confiar → verificar → revocar → rechazar                                                              |

Cada modo de fallo tenía al menos una prueba que lo reproducía:

- `keys.ts: importing malformed public key throws`
- `keys.ts: sign with key A does not verify with key B`
- `verifier.ts: rejects plugin_name_mismatch`
- `verifier.ts: rejects key_not_trusted`
- `verifier.ts: rejects key_revoked by default`
- `verifier.ts: rejects signature_invalid (wrong key in trust store)`
- `verifier.ts: rejects plugin_sha256_mismatch (tampered file)`
- `verifier.ts: rejects manifest_malformed`

La de integración recorría el ciclo completo:

```
1. Author genera claves
2. Author crea plugin y lo firma
3. Operator aprueba la key (TOFU workflow)
4. Verificar — debe pasar
5. Operator revoca la key (compromiso simulado)
6. Verificar de nuevo — debe FALLAR con key_revoked
```

Quité una prueba, `keys.ts: importing wrong-size public key throws`: con SPKI el formato valida la cabecera DER y
el mensaje de error lo pone el runtime, que cambia entre versiones de Deno. En su lugar, `validatePublicKey()` da
una respuesta booleana determinista.

### Lo que aprendí por el camino

**La exportación `raw`.** Al principio guardaba las claves con `crypto.subtle.exportKey("raw", key)`. Firmar y
verificar en el momento funcionaba, pero al volver a importar con `importKey("raw", ...)` el runtime no distinguía
la clave pública (32 bytes del punto A) de la semilla privada (32 bytes) y fallaba con «Key is not a public key».
Para persistir, SPKI o PKCS8 siempre.

**El basename en Windows.** El primer `verifier.ts` hacía:

```typescript
const basename = path.split("/").pop() ?? path.split("\\").pop() ?? path;
```

En Windows el separador es `\`; `split("/").pop()` devuelve la ruta entera y el `??` no llega al segundo caso. El
verificador rechazaba todos los plugins con `plugin_name_mismatch`. La lección: `std/path::basename`, sin
reinventar el manejo de rutas.

**`saveTrustStore` y los subdirectorios.** Calculaba el directorio padre con:

```typescript
const dir = path.substring(0, path.lastIndexOf("/"));
```

En Windows, `lastIndexOf("/")` devuelve -1, `dir` queda vacío y `Deno.mkdir("", { recursive: true })` falla con
NotFound. Hay que buscar los dos separadores:

```typescript
const lastSep = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
```

**SPKI no es «raw».** En la primera documentación llamé «raw» al formato, y alguien intentó cargar la clave pública
con `openssl` esperando el formato de OpenSSH. El formato de almacenamiento es **SPKI en base64**; lo dejé dicho en
el README y en el mensaje de error de `importPublicRaw`.

## Qué descarté

- **RSA-2048 y ECDSA P-256**, por velocidad, tamaño y determinismo.
- **Certificate Transparency y Sigstore** en la primera versión, por depender de terceros para una amenaza que es
  interna.
- **Claves en `raw`**, por la ambigüedad entre pública y privada.
- **Cifrar las claves en reposo con contraseña**, por la fricción en cada firma.
- **Quitar el lockfile**, porque el hash detecta que alguien borre el manifiesto.

Lo que dejé para después: una interfaz `KmsSigner` (AWS KMS, GCP KMS, Vault Transit), el cruce de permisos con los
scopes de las API keys, un `re-sign` automático cuando cambia el almacén y las métricas en Prometheus; más adelante,
Sigstore como backend opcional, metadatos TUF si hubiera un registro central, claves en hardware (TPM, Secure
Enclave) y listas de revocación distribuidas.

## Lo que no he comprobado

- Las verificaciones por segundo de la tabla de algoritmos, los 25 ms frente a 0,15 ms con 50 plugins y los ~3 ms
  por verificación son estimaciones de entonces; no guardé cómo las obtuve.
- No he vuelto a contar las pruebas de firma de plugins contra las 34 de esta nota.
- Las rutas `src/mod.ts:427-477` y `src/security/api-keys/types.ts:31-44` son de entonces; el loader está hoy en
  `zenith-backend/src/security/plugin-signing/loader.ts`.

## Fuentes

Estándares:

- RFC 8032 — Edwards-Curve Digital Signature Algorithm (EdDSA): https://www.rfc-editor.org/rfc/rfc8032
- RFC 8785 — JSON Canonicalization Scheme (JCS): https://www.rfc-editor.org/rfc/rfc8785
- RFC 7468 — Textual Encodings of PKIX, PKCS, and CMS Structures: https://www.rfc-editor.org/rfc/rfc7468
- W3C WebCrypto API, algoritmo Ed25519

Proyectos en los que me fijé:

- [Sigstore](https://www.sigstore.dev/) — keyless signing
- [TUF (The Update Framework)](https://theupdateframework.io/) — roles separation
- [npm signing](https://docs.npmjs.com/about-command-line-interface) — TOFU con `npm publish`
- [cargo](https://doc.rust-lang.org/cargo/reference/publishing.html) — registry signing
- [go modules](https://go.dev/ref/mod#authenticating) — sumdb

Recomendaciones:

- [NIST SP 800-186](https://csrc.nist.gov/publications/detail/sp/800-186/final) — Recommendations for Discrete Logarithm-Based Cryptography
- [OWASP Cryptographic Storage Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Cryptographic_Storage_Cheat_Sheet.html)
- [SLSA v1.0](https://slsa.dev) — Supply-chain Levels for Software Artifacts (nivel 3 requiere firma)

En Zenith:

- [ADR 003 — API keys](../adr/03-api-keys.md): los scopes compatibles con `plugin.permissions`.
- [ADR 002 — mTLS](../adr/02-mtls.md): un formato PEM parecido.
