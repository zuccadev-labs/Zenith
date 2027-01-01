---
description: "La API GraphQL de Zenith: el esquema tipado de Parse Server, hecho con tus clases, y las operaciones genéricas. Registro, consultas con filtros y páginas, relaciones, archivos, límites, y en qué se separa de Parse."
tipo: guia
---

# ¿Cómo uso GraphQL?

Con `POST /graphql`, en la pieza `graphql`, que viene encendida. Sirve dos esquemas a la vez:

- **El tipado, como el de Parse Server:** cada clase tiene su tipo, sus consultas y sus mutaciones (`post`, `posts`,
  `createPost`…). Una app escrita para la API GraphQL de Parse Server 9 funciona con él.
- **El genérico, de siempre:** `get`, `find`, `create`, `update` y `delete`, con el nombre de la clase y los objetos en
  JSON.

Los dos dan lo mismo que REST a la misma persona: CLP, ACL, campos protegidos, triggers y ámbitos de las API keys.

## Registrarse y entrar

```graphql
mutation {
  signUp(input: { fields: { username: "ana", email: "ana@example.com", password: "una frase larga" } }) {
    viewer { sessionToken user { id username } }
  }
}
```

Manda después el `sessionToken` en `X-Parse-Session-Token`, como en REST. Sin sesión, `/graphql` solo acepta **una**
mutación por petición, sin nada más, y de estas: `signUp`, `logIn`, `logInWith`, `resetPassword`, `confirmResetPassword`
y `sendVerificationEmail`. Cualquier otra cosa responde 401 con el código 209.

Cada una pasa por su ruta REST (`POST /users`, `POST /login`…), con sus reglas: el correo es obligatorio, no hay cuentas
anónimas, diez intentos por minuto y dirección, el [CAPTCHA](./51-captcha.md) y el bloqueo de cuenta. Si la cuenta tiene
segundo factor, `logIn` responde el código 210 con `mfaToken` en `extensions`, y se termina con `POST /login/mfa`.

## Leer

```graphql
query ($despues: String) {
  posts(
    where: { author: { have: { name: { equalTo: "Ana" } } }, score: { greaterThan: 10 } }
    order: [createdAt_DESC]
    first: 20
    after: $despues
  ) {
    count
    pageInfo { hasNextPage endCursor }
    edges { node { id title author { name } tags(first: 5) { edges { node { label } } } } }
  }
}
```

La página siguiente se pide con `after` y el `endCursor` de la anterior. Un puntero trae los campos que pidas del objeto,
sin `include`. `id` es el identificador global de Relay; donde se pide un `id` vale también el `objectId`.

## Escribir

```graphql
mutation {
  createPost(input: { fields: {
    title: "Hola"
    author: { createAndLink: { name: "Ana" } }
    tags: { add: ["TAG_ID"], createAndAdd: [{ label: "nuevo" }] }
  } }) { post { id author { id } } }
}
```

Un puntero se pone con `link` o `createAndLink`; una relación cambia con `add`, `remove` y `createAndAdd`. `null` borra
el campo. Los objetos anidados se crean antes que el de fuera y, como en Parse, se quedan si este falla después.

Un archivo va en un formulario
([graphql-multipart-request-spec](https://github.com/jaydenseric/graphql-multipart-request-spec)) y pasa por las reglas
de `POST /files/:nombre`: con `createFile`, o en un campo con `{ upload: $archivo }`.

`callCloudCode` llama a tus funciones de Cloud Code. Su lista de nombres tiene solo las que puede llamar quien pregunta.

## Con la master key

`createClass`, `updateClass`, `deleteClass`, `class`, `classes` y `updateCloudConfig` son las rutas `/schemas` y
`/config`. La introspección del esquema tipado también es suya, para un generador de tipos o un explorador.

## Qué ve cada uno

- **Las clases que puede usar:** una clase que el CLP cierra del todo a alguien no existe para él, y pedirla responde lo
  mismo que una inventada. Si un puntero lleva a ella, tiene solo los campos del puntero.
- **Sin introspección:** sin la master key, `__schema` enseña el esquema genérico, que no nombra ninguna clase, y los
  errores no sugieren nombres.

## Configurarlo

```ts title="zen.config.ts"
createZenithApp({
  // …
  graphql: {
    parseSchema: true, // false: solo las operaciones genéricas
    publicIntrospection: false, // true: cada usuario con sesión ve el esquema de sus clases
  },
});
```

El esquema tipado viene encendido porque no abre nada que REST no abra. `features: { graphql: false }` apaga la pieza
entera.

## Límites

| Límite, por petición                               | Valor                           |
| -------------------------------------------------- | ------------------------------- |
| Texto de la consulta                               | 32 KiB                          |
| Operaciones, con los objetos anidados que se crean | 50                              |
| Profundidad                                        | 15 niveles                      |
| Campos, con los fragmentos desplegados             | 2000                            |
| Conexiones leídas, contando las de cada objeto     | 200                             |
| Objetos que devuelven las conexiones anidadas      | 10 000                          |
| Objetos por página                                 | 100; hasta 1000 con `first`     |
| Formulario con archivos                            | `files.maxBytes`, hasta 100 MiB |

Las relaciones de una lista cuentan una por objeto: 100 entradas con dos relaciones son 201 conexiones, y la petición
falla con el código 102. Pide menos con `first`.

Al cambiar una clase, la réplica que recibe el cambio lo sirve al momento, y las demás, en 5 segundos como mucho.

:::note[Diferente de Parse]

- `challenge` no existe: es de los adaptadores de Parse, y aquí las cuentas son de engine-auth.
- `createUser` responde 119 sin la master key: las cuentas se crean con `signUp`.
- `confirmResetPassword` espera el correo de la cuenta en `username`.
- Sin sesión no se lee nada, ni una clase pública.
- `text`, `containedBy` y `geoIntersects` responden como en REST, con las diferencias de
  [Migrar desde Parse Server](./16-migrar-desde-parse-server.md#consultas-que-responden-distinto).
- Un archivo que quien pregunta no puede leer trae su `name` y una `url` vacía (`""`): el esquema de Parse no deja que sea
  `null`. En REST viene sin `url`.
- Un campo obligatorio que el CLP protege puede venir `null`, en lugar de anular el objeto entero.
- `readPreference` y las demás de `options` se aceptan y no hacen nada.
- `{ health }` a solas responde `"ok"`, del esquema genérico; junto a una operación tipada, `true`.
- Una consulta no válida responde 200 con `errors`, no 400.
- Una sesión por cookie se abre con `POST /login`, no con GraphQL.
- No hay `graphQLSchema` ni `/graphql-config` para cambiar el esquema clase a clase.

:::

Una clase o un campo con un nombre que GraphQL no admite, o que ya está cogido (una clase `Query`, o `post` junto a
`Post`), queda fuera del esquema tipado y el log lo dice. Las operaciones genéricas la siguen sirviendo.

## Lo que no he comprobado

- Los clientes Relay y urql, y los SDK de móvil. El recorrido completo está probado con Apollo Client 4 desde Deno.
- Un registro con un proveedor social real por `logInWith`, y los correos de contraseña y verificación por GraphQL.
- El segundo factor de punta a punta: el código 210 está probado con una respuesta simulada de la ruta.
