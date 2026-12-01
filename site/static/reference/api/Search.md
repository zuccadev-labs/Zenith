# Search

> Motor de búsqueda full-text con scoring de relevancia y filtros avanzados.

## `GET /zen/search`
**Full-text search across classes, as the caller reads them through /classes**

### Parámetros
| Nombre | In | Tipo | Requerido | Descripción |
|--------|----|------|-----------|-------------|
| `q` | query | string | — | Search term |
| `types` | query | string | — | Classes to search, e.g. Contact,Deal,Note |
| `limit` | query | integer | — | Maximum results (default 20, at most 100) |
| `filter` | query | string | — | FilterGroup JSON for advanced filters |
| `mode` | query | string | — | text|semantic (default: text; semantic is the master key's) |

### Respuestas
- **200**: OK
- **400**: Bad Request - parámetros inválidos
- **401**: Unauthorized - falta API key, JWT o session token
- **403**: Forbidden - ACL/CLP denied
- **404**: Not Found - el recurso no existe
- **429**: Too Many Requests - rate limit exceeded
- **500**: Internal Server Error

---

## `GET /zen/search/suggest`
**Search suggestions (searchbox autocomplete), as the caller reads them**

### Respuestas
- **200**: OK
- **400**: Bad Request - parámetros inválidos
- **401**: Unauthorized - falta API key, JWT o session token
- **403**: Forbidden - ACL/CLP denied
- **404**: Not Found - el recurso no existe
- **429**: Too Many Requests - rate limit exceeded
- **500**: Internal Server Error

---
