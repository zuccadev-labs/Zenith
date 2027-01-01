---
description: "Artículos con borradores y contenido solo para suscriptores, y un foro con categorías privadas, votos y respuestas aceptadas."
tipo: guia
---

# ¿Cómo monto un blog o un foro?

Con la pieza `blogForum`, que viene encendida (`features: { blogForum: false }` la quita). Es para comunidades: escribe y lee
gente con cuenta. **Todas sus rutas piden sesión**, así que para una web pública que lee cualquiera, con versiones e
idiomas, usa el [CMS](./26-cms.md).

```bash title="Un atajo para las peticiones"
export ZEN=http://localhost:1409 APP=miapp       # TOKEN: el sessionToken del usuario; MASTER_KEY: la master key
pedir() { curl -sS -X "$1" "$ZEN$2" -H "X-Parse-Application-Id: $APP" -H "Content-Type: application/json" "${@:3}"; }
zen()   { pedir "$1" "$2" -H "X-Parse-Session-Token: $TOKEN" ${3:+-d "$3"}; }      # como el usuario
admin() { pedir "$1" "$2" -H "X-Parse-Master-Key: $MASTER_KEY" ${3:+-d "$3"}; }    # como el servidor
```

`LECTOR` es el `objectId` del usuario de `TOKEN`.

## Artículos

```bash
POST=$(zen POST /zen/blog/posts '{
  "title": "Hola mundo", "bodyText": "Primer artículo", "tags": ["noticias"], "status": "draft"
}' | jq -r .objectId)
zen PUT /zen/blog/posts/$POST '{ "status": "published" }'
zen GET /zen/blog/posts/hola-mundo
zen GET "/zen/blog/posts?tag=noticias"
```

- El autor es quien lo crea. Un borrador o un artículo archivado solo lo ve él; uno publicado, cualquier usuario.
- La dirección (`slug`) sale del título si no la das. `body` guarda el JSON de tu editor y `bodyText`, el texto plano.

### Solo para suscriptores

```bash
admin POST /zen/blog/posts '{
  "title": "Solo suscriptores", "bodyText": "El texto completo", "status": "published", "isPremium": true
}'
zen GET /zen/blog/posts/solo-suscriptores                       # "locked": true, sin body ni bodyText
admin PUT /zen/blog/premium/grants/$LECTOR '{ "note": "prensa", "expiresAt": "2027-12-31T00:00:00Z" }'
zen GET /zen/blog/posts/solo-suscriptores                       # ahora entero
```

Marcar algo como `isPremium` es cosa de la master key. Lo lee entero su autor, quien tiene un acceso concedido como este
y, con la pieza de [facturación](./14-facturacion.md), quien tiene una suscripción activa.

## Foro

```bash
DUDAS=$(admin POST /zen/forum/categories '{ "name": "Dudas", "description": "Pregunta lo que quieras" }' | jq -r .objectId)
HILO=$(zen POST /zen/forum/threads "{
  \"title\": \"¿Cómo empiezo?\", \"bodyText\": \"No sé por dónde\", \"categoryId\": \"$DUDAS\"
}" | jq -r .objectId)
RESPUESTA=$(zen POST /zen/forum/threads/$HILO/replies '{ "body": { "text": "Por la guía" }, "bodyText": "Por la guía" }' \
  | jq -r .objectId)

zen POST /zen/content/vote "{ \"targetClassName\": \"ForumReply\", \"targetId\": \"$RESPUESTA\", \"value\": 1 }"
zen POST /zen/forum/replies/$RESPUESTA/accept
zen GET /zen/forum/threads/$HILO
```

- Cada uno edita y borra lo suyo. La respuesta que resuelve el hilo la elige quien lo abrió, y el hilo pasa a `solved`; si
  está cerrado, sigue cerrado.
- Un hilo trae sus respuestas, de la más antigua a la más nueva, hasta 1000. Con más, pídelo por páginas: `?limit=100&skip=100`.
- Un voto por persona y contenido; votar otra vez lo cambia.
- **Moderar es de la master key:** crear categorías, fijar y cerrar hilos, y borrar lo de otros. No hay un rol de moderador:
  si lo necesitas, ponlo en una función de Cloud Code.

### Una categoría privada

Con `"isPrivate": true` la ven y escriben solo sus miembros; a los demás les responde 404. Son miembros los que añades en
`/zen/forum/categories/<id>/members` y, si lleva `workspaceId`, los de [ese equipo](./66-trabajo-en-equipo.md), cuyos
administradores gestionan la lista.

```bash
PRIVADA=$(admin POST /zen/forum/categories '{ "name": "Beta", "isPrivate": true }' | jq -r .objectId)
admin POST /zen/forum/categories/$PRIVADA/members "{ \"userId\": \"$LECTOR\" }"
```

## Límites

- 300 caracteres de título, 200 000 de `bodyText` en un artículo y 100 000 en un hilo o una respuesta.
- No filtra insultos ni spam, ni avisa al autor de una respuesta nueva.

## Relacionado

- Todas las rutas: [blog](../referencia/34-blog.md) y [foro](../referencia/36-foro.md).
