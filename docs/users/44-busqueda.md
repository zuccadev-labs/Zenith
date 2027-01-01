---
description: "Busca en varias clases a la vez: por palabras, con OpenSearch o por significado, siempre con los permisos de quien busca."
tipo: guia
---

# ¿Cómo busco en varias clases a la vez?

Con `GET /zen/search`, de la pieza `search`, que viene encendida:

```bash
curl "$Z/zen/search?q=alba&types=Cliente,Nota&limit=20" -H "X-Parse-Session-Token: …"
```

Responde `results` (cada objeto con `_type`, su clase, y `_score`, de mejor a peor) y `total`. Un usuario encuentra lo
que podría leer por `/classes` y nada más. La clase necesita un esquema: se busca en sus campos `String`.

¿No sale nada? Mira los permisos de la clase: una que tu sesión no puede consultar se salta sin avisar. Por eso con una
sesión normal no salen `Contact`, `Deal` y las demás del CRM y el ERP, que se leen por sus propias rutas. Sin `types`, busca
solo en ellas: nombra tus clases.

| Cómo busca      | Qué encuentra                                    | Qué necesita                         |
| --------------- | ------------------------------------------------ | ------------------------------------ |
| En la base      | Los objetos que contienen el texto tal cual      | Nada                                 |
| Con OpenSearch  | Las palabras en cualquier orden, con erratas     | Un servidor OpenSearch               |
| Por significado | Textos que hablan de lo mismo con otras palabras | `vectordb` y un modelo de embeddings |

## Buscar por significado

Di qué clases. Usa las piezas [`vectordb`](./29-vectores.md) y un modelo de embeddings, de ella o de
[`ai`](./41-modelos-de-ia.md):

```ts
// zen.config.ts
features: { vectordb: true, ai: true },
search: { semantic: { classes: ["Note", "Contact"] } },
```

```bash
curl "$Z/zen/search?mode=semantic&q=clientes+descontentos&types=Note" -H "X-Parse-Session-Token: …"
```

Siempre responde con lo más parecido, aunque se parezca poco: mira `_score`. Sin configurar, responde 501 (código 502).
Una clase que no está en la lista es un 400.

Los textos de esas clases, y cada búsqueda, se envían al modelo de embeddings. Si contienen datos personales y no
quieres que salgan de tu red, usa [uno en tu máquina](./20-micro-apps.md).

## Buscar con OpenSearch

```ts
// zen.config.ts
features: { ecommerce: true }, // la clave de la pieza search.opensearch
search: { opensearch: { url: "https://search.example.com:9200", classes: ["Product"] } },
// entorno: ZENITH_OPENSEARCH_USERNAME y ZENITH_OPENSEARCH_PASSWORD
```

`/zen/search` usa OpenSearch en esas clases y la base en las demás; no cambias nada en tu app. Cada clase tiene su
índice, `zenith-<appId>-<clase>`; cambia el principio con `indexPrefix`.

## Cómo se mantienen los índices

Zenith copia los objetos desde la base, en segundo plano, y lo que cambia llega al índice en unos segundos. Da igual
quién escriba: tu app, Cloud Code o un script en MongoDB, si el script pone `updatedAt`. Con varias réplicas lo hace una
cada vez, y un reinicio sigue donde estaba.

- **Permisos:** el índice solo propone objetos. Zenith los vuelve a leer con los permisos de quien busca, así que un
  objeto borrado o que ya no puedes ver no sale, aunque el índice vaya retrasado.
- **Lo que no se copia:** los campos cifrados (`sensitive`) y los de `protectedFields`. Si proteges un campo que ya estaba
  en el índice, rehazlo.
- **Borrados:** salen del índice al borrarlos por la API. Los demás, en un repaso diario.

`GET /zen/search/indexes` (master key) dice cuántos objetos tiene cada índice y cuándo se puso al día. Tras cambiar de
modelo de embeddings, o importar objetos con fechas antiguas, rehaz el índice:

```bash
curl -X POST $Z/zen/search/indexes/rebuild -H "X-Parse-Master-Key: …" \
  -H "content-type: application/json" -d '{"className":"Note"}'
```

Si quitas una clase de la configuración, su índice se queda como está. Bórralo tú: en OpenSearch, el índice; en
`vectordb`, la colección `search-<Clase>`.

## Límites

- **En la base se miran los 10 primeros campos `String`** del esquema y, de cada clase, los 1.000 primeros objetos que contienen
  el texto. Con más, `total` se queda corto y puede faltar el mejor: para clases grandes, OpenSearch.
- 20 clases y 100 resultados por búsqueda. El texto, 128 caracteres; por significado, 2.000.
- Por significado se usan los primeros 8.000 caracteres de cada objeto.
- **20 búsquedas por significado al minuto** por usuario o API key, porque cada una paga un embedding: cámbialo con
  `search: { semantic: { classes, perUserPerMinute } }`. Al pasarse, 429 (código 155). La master key, el servidor y las
  búsquedas por palabras no cuentan, y el límite de llamadas de `ai` va aparte.

## Lo que no he comprobado

- **Un modelo de embeddings real.** Lo he probado con OpenSearch 3.10.1 y MongoDB reales y un servidor de embeddings
  falso.
- **Elasticsearch y el servicio de OpenSearch de AWS.** Con AWS solo vale usuario y contraseña, no la firma de IAM.
- **Clases grandes.** No he medido cuánto tarda la primera copia de millones de objetos.

## Relacionado

- [Vectores](./29-vectores.md) y [Consultas](./03-consultas.md).
- [Piezas](./10-piezas.md): `search` y `search.opensearch`.
- Código: `zenith-backend/src/traits/search/`.
