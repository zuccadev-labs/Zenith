# Files



## `PUT /zen/files/{filename}/acl`
**Replace a file's ACL ({"ACL": {...}}, Parse form): whoever the current ACL lets write (the uploader, by default) shares the file; readers then renew their own signed URL**

### Parámetros
| Nombre | In | Tipo | Requerido | Descripción |
|--------|----|------|-----------|-------------|
| `filename` | path | string | ✅ |  |

### Body
```json
{
  "type": "object",
  "required": [
    "ACL"
  ],
  "properties": {
    "ACL": {
      "type": "object",
      "additionalProperties": true
    }
  }
}
```

### Respuestas
- **200**: Updated
- **400**: Bad Request - parámetros inválidos
- **401**: Unauthorized - falta API key, JWT o session token
- **403**: Forbidden - ACL/CLP denied
- **404**: Not Found - el recurso no existe
- **429**: Too Many Requests - rate limit exceeded
- **500**: Internal Server Error

---

## `GET /zen/files/{filename}/url`
**Create a signed download URL (?expiresIn=seconds, default 3600, max 7 days): the master key for any file, a user for the files whose ACL lets them read**

### Parámetros
| Nombre | In | Tipo | Requerido | Descripción |
|--------|----|------|-----------|-------------|
| `filename` | path | string | ✅ |  |

### Respuestas
- **200**: OK
- **400**: Bad Request - parámetros inválidos
- **401**: Unauthorized - falta API key, JWT o session token
- **403**: Forbidden - ACL/CLP denied
- **404**: Not Found - el recurso no existe
- **429**: Too Many Requests - rate limit exceeded
- **500**: Internal Server Error

---
