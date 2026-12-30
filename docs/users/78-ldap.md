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
      "userFilter": "(&(objectClass=inetOrgPerson)(uid={login}))",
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
  clave mal escrita dentro de `directory` se ignora sin aviso.
- **`idAttr`** es lo que identifica a cada persona aunque cambie de nombre. Tiene que ser único y no cambiar nunca.
- **`groupsAttr`**: los grupos salen de `memberOf`. En 389 Directory Server hay que activar su plugin MemberOf y rellenar a
  los usuarios que ya existen; sin eso, la gente entra pero sin grupos.
- **`caFile`** sustituye a las autoridades del sistema.

## Configurar Zenith

```ts title="zen.config.ts"
engineAuth: {
  // lo de siempre: issuer, clientId, audience, sessionKey
  provider: "empresa", // el id de arriba
  sessionLength: 8 * 60 * 60, // una jornada: mira el aviso de abajo
},
```

`POST /login` recibe el usuario y la contraseña del directorio. La primera vez crea el perfil en `_User`, con el correo del
directorio ya verificado; si luego cambia allí, el del perfil no cambia solo.

Un grupo del directorio cumple `role:<nombre>` en un ACL, un CLP o un validador de Cloud Code:

```json
{ "create": { "role:editores": true } }
```

:::caution[Dar de baja a alguien no cierra su sesión]

engine-auth pregunta al directorio al entrar, y no otra vez. Si bloqueas una cuenta en el directorio, esa persona ya no puede
volver a entrar, pero la sesión que tenía abierta sigue, con los grupos que tenía, hasta que caduca. Hasta que engine-auth lo
resuelva:

- Pon un `sessionLength` corto. Sin él, una sesión dura 90 días.
- Al dar de baja a alguien, cierra también sus sesiones con la master key: `POST /account/users/<objectId>/sessions/revoke` (pide `accountSocket`;
  [Usuarios y sesiones](./04-usuarios-y-sesiones.md#ver-y-cerrar-las-propias-sesiones)).

:::

## Qué responde

| Qué pasa                                                               | Respuesta                           |
| ---------------------------------------------------------------------- | ----------------------------------- |
| Contraseña errónea, usuario que no existe o cuenta bloqueada           | La misma que una contraseña errónea |
| El directorio no responde, o su certificado no es de la CA de `caFile` | Un error 5xx, no uno de contraseña  |

La contraseña y el correo se cambian en el directorio, no en tu app. El registro (`POST /users`) crea cuentas propias de
engine-auth, que no están en el directorio: si solo deben entrar empleados, ciérralo en engine-auth.

## Lo que no he comprobado

- Lo probado es engine-auth 0.6.6 con un 389 Directory Server real, en cada cambio de Zenith
  (`tests/integration/ldap-directory.test.ts`). Faltan FreeIPA, OpenLDAP y Active Directory.
- `startTls`, los grupos dentro de otros grupos y el segundo factor con cuentas del directorio.

## Relacionado

- [Usuarios y sesiones](./04-usuarios-y-sesiones.md)
- [Roles](./05-seguridad.md#roles)
