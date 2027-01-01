---
description: "Cómo sabe una app qué roles y segmentos tiene el usuario de la sesión, cómo se definen segmentos con reglas sobre roles, y cómo se envía a un rol o a un segmento: canal beta, órdenes de actualización y push."
tipo: guia
---

# ¿Cómo sabe una app qué roles y segmentos tiene su usuario?

Con `GET /users/me/roles`, o con `GET /users/me` y la cabecera `Zen-Include: roles`. Las dos responden los nombres
de `_Role` del usuario de la sesión, también los heredados, y los segmentos que lo contienen. Con esos mismos roles y
segmentos Zenith decide quién ve el canal `beta` del catálogo y a quién llegan una orden de actualización o un push.

## Leer los roles y segmentos del usuario

```bash
curl http://localhost:1409/users/me/roles \
  -H "X-Parse-Application-Id: myApp" \
  -H "X-Parse-Session-Token: r:…"
```

```json
{ "roles": ["beta-tester", "staff"], "segments": ["early-adopters"] }
```

| Campo      | Qué trae                                                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `roles`    | Los nombres de `_Role` del usuario, ordenados. Un rol que aparece en los `roles` de otro le da también ese otro, como en Parse |
| `segments` | Los segmentos cuyas reglas cumple el usuario, ordenados. Sin la pieza `segmentation`, `[]`                                     |

- Es una ruta `user`: sin sesión responde 401, y una API key sin sesión, 403. Solo responde por el usuario de la
  sesión; no hay forma de pedir los roles de otro.
- Una sesión limitada a una micro-app, o a la que le falta el segundo factor que exige `engineAuth.mfa`, también la
  puede llamar, como `GET /users/me`.
- Si la base no responde al leer los roles, responde 503 (código 100) en lugar de una lista vacía.

### Los mismos datos en `GET /users/me`

`GET /users/me` añade `roles` y `segments` a su respuesta solo si el cliente manda `Zen-Include: roles` (la cabecera
admite una lista separada por comas, sin distinguir mayúsculas). Sin la cabecera, la respuesta es la de Parse, sin
campos nuevos. Sirve para leer el usuario y sus roles en una sola llamada justo después de iniciar sesión.

```bash
curl http://localhost:1409/users/me \
  -H "X-Parse-Application-Id: myApp" \
  -H "X-Parse-Session-Token: r:…" \
  -H "Zen-Include: roles"
```

## Segmentos

Un segmento es una lista de reglas sobre `_User`; un usuario está en él si cumple todas. Los define la master key con
la pieza `segmentation`:

```bash
curl -X POST http://localhost:1409/segments \
  -H "X-Parse-Application-Id: myApp" -H "X-Parse-Master-Key: …" \
  -H "Content-Type: application/json" \
  -d '{"name": "beta-pros", "rules": [
        {"field": "$role", "op": "has", "value": "beta-tester"},
        {"field": "plan", "op": "==", "value": "pro"}
      ]}'
```

| Regla                                                | El usuario la cumple si                                          |
| ---------------------------------------------------- | ---------------------------------------------------------------- |
| `{"field": "$role", "op": "has", "value": "rol"}`    | Tiene ese rol de `_Role`, directo o heredado                     |
| `{"field": "<campo>", "op": "==", "value": …}`       | El campo de `_User` vale eso (`!=`: no lo vale)                  |
| `{"field": "<campo>", "op": ">", "value": …}`        | El campo es mayor (`<`: menor)                                   |
| `{"field": "<campo>", "op": "contains", "value": …}` | El campo es una lista que lo incluye, o un texto que lo contiene |

- Un nombre de segmento tiene de 1 a 128 letras, cifras, `_`, `-`, `.` o `:`. Un campo puede llevar puntos para
  entrar en un objeto (`perfil.pais`).
- Como mucho 50 reglas. Una regla que no se puede evaluar (otra operación, `has` sobre un campo, `$role` con otra
  operación o un nombre de rol mal formado) responde 142 al definir el segmento, en lugar de no cumplirse nunca.
- `GET /segments/<nombre>/evaluate` (master) devuelve `{name, count, userIds}`. El resultado se guarda durante el
  `refreshInterval` del segmento (segundos, 3600 por defecto) y la siguiente evaluación responde esa lista; volver a
  definir el segmento o escribir en `_Role` desde Zenith la descarta. El intervalo se elige al definirlo
  (`"refreshInterval": 60`).
- `GET /segments` los lista y `DELETE /segments/<nombre>` borra uno (master); sus usuarios no se tocan. También se
  hacen desde el [panel de desarrollo](./42-panel-de-desarrollo.md), en «Datos».
- Las reglas `$role` acotan la lectura a los usuarios que tienen ese rol; sin ellas, la evaluación lee todos los
  `_User`.

Desde Cloud Code, la API de la pieza (`segmentation`) tiene además:

| Función                      | Qué hace                                                                                                             |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `isMember(segmento, userId)` | Si el usuario está en el segmento. Lee solo ese usuario (y sus roles si hay una regla `$role`), no todos los `_User` |
| `segmentsOf(userId)`         | Los segmentos que lo contienen, como `GET /users/me/roles` (lee como mucho 500 segmentos)                            |
| `usersInSegments([nombres])` | Los ids de los usuarios que están en alguno de los segmentos                                                         |

## Enviar a un rol o a un segmento

| Dónde                                                                                          | Qué se manda                         | Qué alcanza                                                              |
| ---------------------------------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------ |
| `requestAppUpdate` ([Catálogo y equipos](./21-catalogo-y-equipos.md#órdenes-de-actualización)) | `roles: [...]` y/o `segments: [...]` | Los equipos con la app instalada de esos usuarios. Pide `devices:manage` |
| `POST /push` (master)                                                                          | `roles: [...]` y/o `segments: [...]` | Las instalaciones (`_Installation`) cuyo `user` es uno de esos usuarios  |

- Cada lista tiene de 1 a 50 nombres; un nombre mal formado responde 142. Con las dos listas, llega a la unión de sus
  usuarios. `segments` necesita la pieza `segmentation`; sin ella, 142.
- Un rol alcanza también a quienes lo tienen por herencia. Como mucho 50 000 usuarios por envío; el resto se queda
  fuera con un aviso en el log.
- En `/push`, `roles` y `segments` acotan `channels` y `where`: llega a las instalaciones que cumplen las dos cosas.
  Solos, llegan a todas las instalaciones de esos usuarios. Una instalación sin `user` no la alcanza ningún rol.

```bash
curl -X POST http://localhost:1409/push \
  -H "X-Parse-Application-Id: myApp" -H "X-Parse-Master-Key: …" \
  -H "Content-Type: application/json" \
  -d '{"roles": ["beta-tester"], "data": {"alert": "Hay una beta nueva"}}'
```

:::note[Diferente de Parse]

Parse no tiene `GET /users/me/roles`, ni `Zen-Include`, ni `roles` o `segments` en `/push`. Sin esas cabeceras y
campos, las respuestas y los envíos son los de Parse.

:::

## El canal beta

El catálogo sirve el canal `beta` solo a quien tiene el rol `apps.betaRole` (por defecto `beta-tester`); a los demás
les sirve `stable`. Está contado en [Catálogo y equipos](./21-catalogo-y-equipos.md#catálogo).

## Lo que no he comprobado

- Las lecturas de roles contra un MongoDB real: las pruebas usan bases en memoria que imitan cómo MongoDB
  busca `users.objectId` dentro de una lista de punteros.
- Un envío por rol a miles de usuarios: la consulta de instalaciones lleva todos sus ids en un `$in`.
- El cliente de engine-auth que llama a `/users/me` con `Zen-Include: roles` tras el inicio de sesión: vive fuera de
  este repositorio.

## Relacionado

- [Usuarios y sesiones](./04-usuarios-y-sesiones.md): la sesión y `GET /users/me`.
- [Seguridad](./05-seguridad.md): roles, ACL y CLP.
- [Catálogo y equipos](./21-catalogo-y-equipos.md): el canal beta y las órdenes de actualización.
