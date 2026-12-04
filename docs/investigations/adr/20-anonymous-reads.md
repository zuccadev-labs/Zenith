---
description: "/classes y /batch aceptan peticiones sin sesión, como Parse: deciden el ACL de cada objeto y el CLP de la clase, con los mismos límites que ADR-014."
tipo: adr
estado: aceptada
fecha: 2026-12-03
---

# ADR-020 — Lecturas sin sesión en `/classes`, como en Parse

## Contexto

[ADR-014](./14-classes-for-users.md) abrió `/classes` a usuarios con sesión o API key (`access: "user"`). Una
petición con solo el Application ID respondía 401, aunque el objeto tuviera un ACL público.

Parse Server no funciona así: una app sin usuario puede leer los objetos cuyo ACL lo permite (`"*": {"read": true}`)
y crear objetos donde el CLP lo permite. Las apps que migran desde Parse lo usan para catálogos, contenido público o
formularios sin registro. Con 401, esas apps no funcionaban con Zenith sin cambiar el código del cliente.

Lo que no quería perder de ADR-014: un objeto sin ACL es privado, nadie anónimo escribe por accidente y la entrada
se valida igual.

## Decisión

`/classes/:className` (listar, leer, crear, actualizar, borrar, `Increment`) y `/batch` pasan a `access: "public"`. El
acceso real lo decide el CRUD con una identidad anónima, en el mismo orden que ADR-014:

1. **La clase.** Igual que antes: las clases con `_` y las colecciones de los traits son solo de la master key.
2. **El CLP.** Para leer, el anónimo cumple una operación que no tiene regla o que da `*`. Para escribir, solo si
   la operación da `*` a propósito: el CLP que `POST /schemas` guarda por defecto (todas las operaciones con `*`) no
   cuenta, porque cuando se escribió significaba «cualquier usuario con sesión» (`isImplicitDefaultClp` en
   `crud.guard.ts`). Así, abrir la ruta no abre las escrituras de ninguna instalación existente.
3. **El ACL.** El anónimo solo ve los objetos cuyo ACL da lectura a `*`. Un objeto sin ACL sigue siendo de su
   creador, y no es público como en Parse.
4. **La sesión.** Un token de sesión que no se verifica responde 401 con el código 209. Una sesión inválida nunca se
   trata como anónima.

Los límites por IP, el tamaño del cuerpo y la validación de consultas y escrituras son los mismos que con sesión.

## Opciones consideradas

| Opción                                             | Por qué no                                                                                    |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Seguir con `access: "user"`                        | Rompe las apps de Parse que leen contenido público sin usuario, que es lo que Zenith promete  |
| Un interruptor por app para permitir anónimos      | Duplica lo que ya expresan el ACL y el CLP, y un valor global se olvida en una clase sensible |
| Tratar el CLP por defecto como público, como Parse | Abriría las escrituras anónimas en todas las clases creadas antes de este cambio              |

## Consecuencias

- Las apps de Parse que leen sin usuario funcionan sin cambios.
- La superficie anónima es exactamente la que marcan los ACL con `*` y los CLP con `*` explícito: para publicar algo
  hay que decirlo en el dato.
- Una clase que debe ser solo de usuarios con sesión necesita `requiresAuthentication` en su CLP, como en Parse.
- Sustituye en ADR-014 la parte de «abro `/classes` con `access: "user"`». El resto de ADR-014 sigue en pie.

## Verificación

- `tests/unit/crud-public-self.test.ts`: lectura anónima de objetos públicos y privados, escritura anónima con el
  CLP por defecto y con `*` explícito, y la sesión inválida.
- `tests/integration/classes.test.ts`: lo mismo contra MongoDB.

## Referencias

- [ADR-014](./14-classes-for-users.md) y [Seguridad](../../users/05-seguridad.md#lecturas-sin-sesión).
- Código: `zenith-backend/src/traits/rest/crud.trait.ts`, `zenith-backend/src/traits/rest/crud.guard.ts`
  (`clpAllows`, `isImplicitDefaultClp`).
