---
description: "Investigación previa al código actual: los esquemas heredados de Parse Server y los dos tipos de campo para web3 que añadí."
tipo: investigacion
estado: histórica
---

# ¿Cómo pensaba los esquemas y los tipos para blockchain?

> **Nota del 2026-11-26.** La escribí antes del código actual: sus imports y rutas (`@zenith/core`, `src/cli/`…)
> no son los de hoy. La dejo porque explica de dónde salen varias decisiones. Lo vigente está en
> [Usar Zenith](../../users/README.md).

Los esquemas de Zenith son los de Parse Server: las mismas clases base, los mismos tipos de campo y un tipo que no
cambia una vez registrado. Encima añadí dos tipos para web3, `BlockchainAddress` y `EncryptedKey`, con una regla:
Zenith no guarda nunca una clave privada en claro.

## Lo que me planteé

Cómo inferir y validar los tipos en el motor sin perder la compatibilidad con Parse Server y, a la vez, dar soporte
de primera clase a aplicaciones web3, al estilo de lo que hizo Moralis con Parse.

## Qué decidí

### Las clases base de Parse

Para mantener la compatibilidad y aprovechar diez años de estabilidad, Zenith adopta las colecciones por defecto de
Parse con sus columnas:

- **`_User`**: `username`, `password` (protegido), `email`, `emailVerified`, `authData`.
- **`_Role`**: `name`, `users` (Relation a `_User`), `roles` (Relation a `_Role`).
- **`_Session`**: `user` (Pointer a `_User`), `sessionToken`, `installationId`, `expiresAt`.
- **`_Installation`**: `installationId`, `deviceToken`, `deviceType`, `pushType`.

`SchemaTrait` rechaza cualquier objeto de estas colecciones que no respete los tipos originales.

### Los tipos de Parse

Como en Parse, cada campo tiene un tipo y, una vez registrado, no se puede cambiar a otro, para no corromper datos
en una base NoSQL como MongoDB o ScyllaDB:

- `String`, `Number`, `Boolean`, `Date`, `Object`, `Array`
- `Pointer` (relación 1:1 y N:1; en Zenith, con `databaseId`)
- `Relation` (relación N:N)
- `GeoPoint` (coordenadas y búsquedas por radio)
- `File` (referencias a RustFS o S3)
- `Bytes` (datos binarios)

### Dos tipos para web3

**`BlockchainAddress`** deriva de `String` y valida el formato: un cliente no puede guardar `"hola mundo"` en un
campo de este tipo. El trait de esquemas comprueba la expresión regular o la suma de verificación (hexadecimal
`0x…` de Ethereum, Base58 de Solana).

**`EncryptedKey`** es un `Object` para guardar claves privadas sin custodiarlas. La regla: Zenith no guarda nunca
una clave privada expuesta, ni un token estático que la descifre.

El SDK del cliente genera la clave privada, la cifra en local con la contraseña o la biometría del usuario (con una
KDF) y envía al backend solo el cifrado. El esquema exige esta estructura:

```json
{
  "type": "EncryptedKey",
  "ciphertext": "...",
  "iv": "...",
  "salt": "...",
  "mac": "..."
}
```

Un campo `EncryptedKey` entra automáticamente en `protectedFields`, como `password` en `_User`, para que no salga
por error en una consulta abierta sin las ACL adecuadas.

### Esquema elástico o rígido

En `zen.config.ts`, `allowClientClassCreation` decide si el sistema es elástico o rígido. Con `false`, el servidor
carga la colección `_SCHEMA` en memoria y se comporta como un motor SQL estricto, pensado para equipos que migran
el esquema de forma controlada.

## Lo que no he comprobado

- `BlockchainAddress` y `EncryptedKey` están declarados como tipos de campo en
  `zenith-backend/src/core/schema.types.ts`; no he comprobado que la validación de direcciones ni el paso a
  `protectedFields` estén implementados como cuento aquí.
- `allowClientClassCreation` existe en la configuración (`core/types.ts`); no he revisado que el modo rígido cargue
  `_SCHEMA` como describo.
