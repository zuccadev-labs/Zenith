---
description: "Los plugins se cargan con un manifiesto firmado con Ed25519 y verificado contra un almacén de claves de confianza."
tipo: adr
estado: aceptada
fecha: 2026-06-06
---

# ADR-004 — Firma de manifiestos de plugins con Ed25519

Cierra el hallazgo H-5 de la auditoría de seguridad (fase 1.E).

> **Nota del 2027-01-01.** Está hecha la fase 1: la firma, el almacén de confianza y las claves revocadas en él. La 2 y la 3
> no: los plugins de `src/plugins/` no llevan manifiesto, sin un almacén de confianza basta el hash, y los permisos del manifiesto se
> firman pero no se aplican ([Lo que falta](../../development/10-lo-que-falta.md#planeado-y-nunca-construido)).

## Actualización (2027-01, 0.21.0): firmas híbridas

Las claves nuevas firman con ML-DSA-65 y Ed25519 a la vez (RFC 10073, `mldsa65-ed25519`), con la librería `syncbin-sign` de
syncbin. Las de Ed25519 siguen valiendo.

- **La clave dice su algoritmo** (`mldsa65-ed25519.<base64url>`) y es la que manda: un manifiesto que declare otro no vale.
- **No hay un ajuste «exigir híbridas»:** lo decide el almacén de confianza. Si solo tiene claves híbridas, solo valen ellas.
- **El WebAssembly va fijado por su SHA-256.** La librería lo baja de JSR sin comprobarlo; Zenith lo lee, lo comprueba, lo guarda
  y se lo da.
- **Descartado:** la librería nativa de engine-auth, que no está al compilar ni en un CI.

El resto de este documento describe la decisión original, con Ed25519 solo.

## Contexto

El cargador de plugins (`src/mod.ts`) comprobaba que cada plugin coincidiera con un SHA-256 de
`plugins.lock.json`. Ese mecanismo deja abiertos estos ataques a la cadena de suministro:

| # | Amenaza                                                                                   | Impacto                                   |
| - | ----------------------------------------------------------------------------------------- | ----------------------------------------- |
| 1 | Alguien con permiso de escritura en el repositorio añade un plugin con una puerta trasera | Ejecución remota en el clúster            |
| 2 | Cuenta de un desarrollador robada con phishing                                            | Ejecución remota persistente              |
| 3 | Intermediario en el `git push` (remoto sin TLS obligatorio)                               | Inyección silenciosa                      |
| 4 | Compromiso del registro o CDN donde se distribuyen los plugins                            | Ejecución remota masiva                   |
| 5 | Lockfile desactualizado, con hashes de versiones vulnerables                              | Denegación de servicio o ejecución remota |

El SHA-256 **detecta que el archivo cambió**, pero **no dice quién lo escribió**. Quien pueda escribir en el
lockfile puede «registrar» un plugin malicioso con su hash válido.

## Decisión

Firmo los **manifiestos de los plugins con Ed25519** y los verifico contra una **cadena de confianza TOFU** (se
confía en una clave la primera vez que el operador la aprueba):

```
Plugin Author
  └─ Genera par Ed25519 (keygen)
  └─ Firma PluginManifest con private key → .manifest.json
       └─> Backend verifica firma con public key del trust store
            └─> Trust store: ~/.zenith/trusted-keys.json (global)
                          + <project>/.zenith/trusted-keys.json (local)
```

### Formato del manifiesto firmado

```json
{
  "manifestVersion": "1.0",
  "plugin": {
    "name": "crm.plugin.ts",
    "version": "1.2.3",
    "sha256": "abc123...",
    "size": 12345,
    "permissions": ["data:read", "data:write"],
    "author": {
      "id": "acme-corp",
      "keyId": "acme-corp-ed25519-A11B3055",
      "contact": "ops@acme.example"
    }
  },
  "signature": {
    "alg": "Ed25519",
    "keyId": "acme-corp-ed25519-A11B3055",
    "value": "<base64 firma 64 bytes>",
    "signedAt": "2024-01-15T10:30:00.000Z"
  }
}
```

### Algoritmos y formatos

- **Firma:** Ed25519 (RFC 8032), 64 bytes en crudo, en base64.
- **Hash del contenido:** SHA-256 en hexadecimal, igual que en la fase 0.
- **Serialización para firmar:** JCS (RFC 8785), JSON canónico con las claves en orden lexicográfico, sin
  espacios y con los escapes estándar. Sin esto, dos manifiestos lógicamente iguales darían firmas distintas.
- **Almacenamiento de claves:**
  - pública: SPKI DER (unos 44 bytes) en base64;
  - privada: PKCS8 DER (unos 48 bytes) en base64.
- **Key ID:** `<author-id>-ed25519-<8hex>`, donde los 8 dígitos hexadecimales son los 4 primeros bytes del SHA-256
  de la SPKI pública.
- **Huella para mostrar:** `ed25519:AB:CD:EF:GH` (el mismo SHA-256, con separadores).

### Almacén de confianza

- **Global:** `~/.zenith/trusted-keys.json`
- **Del proyecto:** `<project>/.zenith/trusted-keys.json`
- **Combinación:** si hay conflicto, gana el del proyecto.
- **Formato:** JSON canónico, ordenado por `keyId`.
- **Permisos:** lectura para todos; se escribe solo a mano, con el CLI.

### Política de carga

```
¿Existe trust store con al menos 1 clave?
├── NO  → modo legacy: solo SHA-256 contra lockfile (compatibilidad)
└── SÍ  → modo strict:
           1. Verificar que <plugin>.manifest.json existe
           2. Validar estructura del manifest
           3. Buscar keyId en trust store
           4. Si revocada → ABORT (a menos que allowRevoked=true)
           5. Verificar firma Ed25519 con public key
           6. Re-hashear archivo del plugin → debe matchear sha256
           7. Re-medir tamaño → debe matchear size
           8. Verificar name del plugin vs basename del archivo
           9. Si todo OK → import
```

### Revocación

- Una clave revocada (campo `revokedAt`) **no valida firmas nuevas**.
- Las firmas anteriores se conservan, para el análisis forense.
- Cargar un plugin firmado con una clave revocada da el fallo `key_revoked`.
- CLI: `zenith plugin revoke <keyId> --reason="..."`

### Flujo de adopción

1. **El autor genera su par:** `zenith plugin keygen acme-corp` lo guarda en `~/.zenith/keys/acme-corp.{pub,priv}`
   con permisos 600.
2. **El autor firma cada plugin:**
   `zenith plugin sign crm.plugin.ts --author=acme-corp --version=1.2.3 --permissions="data:read,..."` produce
   `crm.plugin.ts.manifest.json`.
3. **El autor sube al repositorio** `crm.plugin.ts` y `crm.plugin.ts.manifest.json`.
4. **El operador aprueba la clave, una vez:** `zenith plugin trust acme-corp-ed25519-A11B3055 <pubKey>` la guarda
   en `<project>/.zenith/trusted-keys.json`.
5. **El backend, en el CI,** detecta el almacén de confianza, verifica las firmas y rechaza los plugins sin firmar
   o con firmas inválidas.

### Modelo de amenazas

**Cubre:**

- Alguien malicioso con acceso al repositorio pero sin la clave privada del autor.
- Una cuenta de desarrollador robada sin acceso a `~/.zenith/keys/`.
- Un intermediario en el remoto de git (la firma va en el manifiesto que se sube).
- Un compromiso del CDN o del registro (la firma no se falsifica sin la clave privada).
- Un plugin modificado después de firmarlo (el SHA-256 del manifiesto frente al del archivo real).

**No cubre (fuera del alcance de este ADR):**

- El compromiso de la máquina del autor (un keylogger, por ejemplo): haría falta un HSM o claves en un enclave
  (Apple Secure Enclave, AWS Nitro).
- Las vulnerabilidades del propio código del plugin: eso es análisis de composición de software, no firma.
- Reutilizar un manifiesto viejo y válido de una versión vulnerable: se atenúa revocando la versión y con un
  lockfile por semver.
- El compromiso del backend que verifica: quien controle el proceso que llama a `verifyPlugin` puede saltárselo.
  Requeriría atestación en tiempo de ejecución.

### Por qué Ed25519

- **Velocidad:** firma y verifica más rápido que RSA-2048, y la verificación se repite en cada arranque.
- **Tamaño:** firmas de 64 bytes frente a 256 de RSA-2048; manifiestos más pequeños.
- **Seguridad:** nivel de 128 bits (112 en RSA-2048). NIST lo admite desde 2023 (FIPS 186-5).
- **Determinismo:** Ed25519 según RFC 8032 es determinista, a diferencia de ECDSA, y eso hace reproducibles las
  pruebas.
- **Curva:** es una curva de Edwards torcida completa, sin las dudas que arrastran las curvas de NIST como P-256.

### Por qué JCS (RFC 8785) y no otro JSON canónico

- Es un estándar de la IETF.
- No necesita librerías externas: es un subconjunto normalizado de JSON.
- Lo usan las implementaciones actuales de Sigstore y TUF.
- Resiste la maleabilidad: reordenar claves invalida la firma.

### Por qué TOFU y no una transparencia al estilo de Certificate Transparency

- CT necesita infraestructura (logs, monitores, gossip) que queda fuera de un BaaS de código abierto.
- TOFU es lo habitual para firmar código cuando no hay una PKI global (firmas de npm, cargo, módulos de Go).
- Camino de mejora: si algún día hay una raíz de confianza oficial de Zenith, el almacén puede incluir claves
  firmadas por ella (transparencia de claves opcional).

## Opciones consideradas

| Opción                              | A favor                                                                   | En contra                                                                                                                                                                             |
| ----------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ed25519 con JCS y TOFU (la elegida) | Rápida, firmas pequeñas, determinista, sin infraestructura externa        | El autor firma cada plugin; perder la clave privada obliga a volver a firmar                                                                                                          |
| RSA-2048 con PKCS#1 v1.5            | Compatible con HSM antiguos                                               | Más lenta, sobre todo al verificar; firmas cuatro veces más grandes. Sin ventaja para este caso                                                                                       |
| ECDSA P-256 (secp256r1)             | Curva de NIST, soporte amplio                                             | No determinista (pide RFC 6979 para reproducir); reputación dañada por el caso Dual_EC_DRBG, aunque a P-256 no le afectó                                                              |
| HMAC con un secreto compartido      | Sencillo                                                                  | Exige compartir el secreto entre autor y operador, no escala y no da no repudio: pierde lo esencial de una firma                                                                      |
| The Update Framework (TUF)          | Estándar de la CNCF, roles separados (root, targets, snapshot, timestamp) | Mucha más infraestructura (varios archivos de metadatos, servidor de repositorio); excesivo para plugins de un solo tenant. Lo dejo para una v2 si hay un registro central de plugins |
| Sigstore / cosign                   | Moderno, con OIDC y el log de transparencia Rekor                         | Depende de infraestructura externa y la firma sin claves necesita un proveedor OIDC. Lo dejo para una v2 si se quiere firmar sin claves contra un IdP                                 |

## Consecuencias

A favor:

- **Ataques a la cadena de suministro detectables:** cualquier cambio no autorizado del plugin o de su registro se
  detecta.
- **No repudio:** una firma válida prueba que el plugin lo publicó quien tiene la clave privada del autor.
- **Rotación de claves sin corte:** un autor puede tener varias claves activas a la vez hasta revocarlas.
- **Falla cerrado:** con el almacén de confianza configurado, un plugin sin firma se rechaza.
- **Adopción gradual:** sin almacén de confianza se sigue en el modo heredado (solo SHA-256), sin fricción para
  migrar.
- **Encaja con los permisos:** el manifiesto declara los permisos que necesita el plugin, y el runtime puede
  aplicarlos además (fase 2).

En contra:

- **Más trabajo para quien desarrolla:** hay que firmar cada plugin.
- **Perder la clave privada** (`~/.zenith/keys/<author>.priv`) sin copia deja los plugins firmados sin poder
  verificarse; hay que volver a firmarlos todos. Se atenúa con varias claves o con un KMS o HSM.
- **Migración:** los plugins de `src/plugins/` no tenían manifiesto; en modo estricto fallarían. Había que
  firmarlos todos en una ventana de migración.

Sin cambio:

- El lockfile SHA-256 de la fase 0.A se queda como segunda capa de defensa.
- En desarrollo sin almacén de confianza todo funciona como antes.

### Plan de migración

1. **Fase 1 (este ADR):** implementar sin romper los proyectos existentes.
2. **Fase 2:** firmar todos los plugins de `src/plugins/` (crm, erp, ecommerce) y añadir la clave al almacén de
   confianza.
3. **Fase 3:** estricto por defecto en el CI; `zenith dev` falla si hay plugins sin firmar en modo estricto.

Los objetivos que me puse: todos los plugins oficiales firmados, ningún falso positivo en el CI, verificar un
plugin en menos de 10 ms y rotar una clave en menos de 5 minutos.

## Verificación

- El código está en `zenith-backend/src/security/plugin-signing/` (`loader.ts`, `verifier.ts`, `trust-store.ts`,
  `manifest.ts`); `src/mod.ts` carga los plugins con `loadPlugins` de `loader.ts`. El verificador rechaza una
  clave revocada salvo con `allowRevoked`.
- El CLI tiene `zen plugin` con `keygen | sign | verify | trust | revoke | list` y `zen plugins-lock` para
  `plugins.lock.json` (`zenith-cli/commands/plugin.ts`).
- Las pruebas están en `tests/unit/plugin-signing*.test.ts`. El ADR original daba 34 pruebas pasando en
  `plugin-signing.test.ts`, que es lo que cuenta hoy ese archivo; hay además pruebas de claves, del almacén de
  confianza, del verificador y de la serialización canónica.

## Lo que no he comprobado

- Si los plugins de `src/plugins/` están firmados hoy, ni si el CI usa el modo estricto (fases 2 y 3).
- Los tiempos: que verificar un plugin tarde menos de 10 ms, ni cuánto más rápido es Ed25519 que RSA-2048 en este
  código (el ADR original decía de 10 a 100 veces, sin medición).

## Referencias

- `zenith-backend/src/security/plugin-signing/` y `zenith-cli/commands/plugin.ts`
- RFC 8032: Edwards-Curve Digital Signature Algorithm (EdDSA)
- RFC 8785: JSON Canonicalization Scheme (JCS)
- OWASP Top 10, A06:2021 Vulnerable and Outdated Components
- SLSA (Supply-chain Levels for Software Artifacts): el nivel 3 exige firma criptográfica
- NIST SP 800-186: Recommendations for Discrete Logarithm-Based Cryptography (incluye Ed25519)
