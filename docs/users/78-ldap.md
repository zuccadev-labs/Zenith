# Entrar con el directorio de la empresa (LDAP)

Los empleados entran en tu app con la cuenta que ya tienen en el directorio (FreeIPA, 389 Directory Server, OpenLDAP o
Active Directory), y sus grupos valen como roles. Quien habla con el directorio es engine-auth; Zenith solo elige el
proveedor.

## Antes de empezar

- Un directorio con TLS: `ldaps://`, o `ldap://` con `"startTls": true`. engine-auth rechaza `ldap://` sin cifrar.
- Una cuenta de servicio que pueda leer las personas y sus grupos, y nada más.
- El certificado de la autoridad (CA) que firma el del directorio, en PEM. El nombre de la dirección tiene que estar en ese
  certificado: la comprobación no se puede saltar.

## Configurar engine-auth

En `providers` de su configuración. Este ejemplo es para 389 Directory Server sin FreeIPA:

```json title="config.json de engine-auth"
{
  "providers": [{
    "id": "empresa",
    "type": "ldap",
    "label": "Directorio de la empresa",
    "preset": "custom",
    "url": "ldaps://ldap.example.com",
    "baseDn": "dc=example,dc=com",
    "bindDn": "uid=lector,ou=services,dc=example,dc=com",
    "bindPasswordFile": "/etc/engine-auth/ldap.pw",
    "caFile": "/etc/engine-auth/ldap-ca.crt",
    "directory": {
      "usersDn": "ou=people,dc=example,dc=com",
      "groupsDn": "ou=groups,dc=example,dc=com",
      "userFilter": "(&(objectClass=inetOrgPerson)(uid={login})(!(nsAccountLock=TRUE)))",
      "idAttr": "nsUniqueId",
      "emailAttr": "mail",
      "nameAttr": "cn",
      "usernameAttr": "uid",
      "groupsAttr": "memberOf"
    }
  }]
}
```

- **`preset`**: `freeIpa`, `activeDirectory`, `openLdap` o `custom` rellenan `directory`; lo que escribas ahí manda. Una
  clave mal escrita dentro de `directory` impide entrar (antes de engine-auth 0.6.8 se ignoraba sin aviso).
- **`idAttr`** es lo que identifica a cada persona aunque cambie de nombre. Tiene que ser único y no cambiar nunca.
- **`groupsAttr`**: los grupos salen de `memberOf`. En 389 Directory Server hay que activar su plugin MemberOf y rellenar a
  los usuarios que ya existen; sin eso, la gente entra pero sin grupos.
- **`caFile`** sustituye a las autoridades del sistema.

## Configurar Zenith

```ts title="zen.config.ts"
engineAuth: {
  // lo de siempre: issuer, clientId, audience, sessionKey
  provider: "empresa", // el id de arriba
},
```

`POST /login` recibe el usuario y la contraseña del directorio. La primera vez crea el perfil en `_User`, con el correo del
directorio ya verificado; si luego cambia allí, el del perfil no cambia solo.

Un grupo del directorio cumple `role:<nombre>` en un ACL, un CLP o un validador de Cloud Code:

```json
{ "create": { "role:editores": true } }
```

## Cuando alguien se va o cambia de grupo

engine-auth (desde la 0.6.8) vuelve a preguntar al directorio al renovar cada sesión, como mucho una vez cada `revalidateMinutes`:

| Qué pasa en el directorio       | Qué pasa en tu app                                                                                   |
| ------------------------------- | ---------------------------------------------------------------------------------------------------- |
| La cuenta se bloquea o se borra | Terminan todas sus sesiones (209)                                                                    |
| La persona sale de un grupo     | Pierde el rol. Si se queda sin ninguno y luego vuelve a uno, no lo recupera hasta que entra otra vez |
| El directorio no contesta       | Todo sigue igual `offlineGraceHours`. Después, 503: la app reintenta y la sesión no se pierde        |

- **`revalidateMinutes`** (15; de 0 a 1440) y **`offlineGraceHours`** (24; de 0 a 720) van en el proveedor, junto a `url`.
- **El bloqueo solo se ve si `userFilter` lo mira.** En 389 Directory Server es `(!(nsAccountLock=TRUE))`, como en el ejemplo;
  `freeIpa` y `activeDirectory` ya lo traen. La cuenta de servicio tiene que poder leer ese atributo: si no, no entra nadie.
- **Lo que tarda en notarse** es `revalidateMinutes` más lo que le quede al token de acceso (`accessTtlS` de engine-auth). Para cortar
  ya, cierra sus sesiones con la master key: `POST /account/users/<objectId>/sessions/revoke` (pide `accountSocket`;
  [Usuarios y sesiones](./04-usuarios-y-sesiones.md#ver-y-cerrar-las-propias-sesiones)).

:::caution[Con engine-auth anterior a la 0.6.8]

Solo pregunta al entrar: bloquear a alguien no cierra la sesión que tenía abierta. Actualiza, o pon un `sessionLength` corto y
cierra sus sesiones a mano. Antes de actualizar revisa `directory`: desde la 0.6.8 una clave mal escrita impide entrar.

:::

## Qué responde

| Qué pasa                                                               | Respuesta                           |
| ---------------------------------------------------------------------- | ----------------------------------- |
| Contraseña errónea, usuario que no existe o cuenta bloqueada           | La misma que una contraseña errónea |
| El directorio no responde, o su certificado no es de la CA de `caFile` | Un error 5xx, no uno de contraseña  |

La contraseña y el correo se cambian en el directorio, no en tu app. El registro (`POST /users`) crea cuentas propias de
engine-auth, que no están en el directorio: si solo deben entrar empleados, ciérralo en engine-auth.

## Lo que no he comprobado

- Lo probado es engine-auth 0.6.8 con un 389 Directory Server real, en cada cambio de Zenith
  (`tests/integration/ldap-directory.test.ts`). Faltan FreeIPA, OpenLDAP y Active Directory.
- `startTls`, los grupos dentro de otros grupos y el segundo factor con cuentas del directorio.

## Relacionado

- [Usuarios y sesiones](./04-usuarios-y-sesiones.md)
- [Roles](./05-seguridad.md#roles)
