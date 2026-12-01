# CRM

> Gestión de relaciones con clientes: Contacts, Leads, Deals, Accounts, Campaigns, Tickets. Lead scoring con IA.

## `GET /zen/crm/contacts`
**Listar Contacto CRM**

Los que el usuario puede leer. Soporta: limit, skip, order, where (JSON), count=1.

### Parámetros
| Nombre | In | Tipo | Requerido | Descripción |
|--------|----|------|-----------|-------------|
| `limit` | query | integer | — |  |
| `skip` | query | integer | — |  |
| `order` | query | string | — |  |
| `where` | query | string | — |  |
| `count` | query | string | — |  |

### Respuestas
- **200**: OK
- **400**: Bad Request - parámetros inválidos
- **401**: Unauthorized - falta API key, JWT o session token
- **403**: Forbidden - ACL/CLP denied
- **404**: Not Found - el recurso no existe
- **429**: Too Many Requests - rate limit exceeded
- **500**: Internal Server Error

---

## `POST /zen/crm/contacts`
**Crear Contacto CRM**

### Body
```json
{
  "type": "object",
  "required": [
    "name",
    "email"
  ],
  "additionalProperties": false,
  "properties": {
    "name": {
      "type": "string"
    },
    "email": {
      "type": "string"
    },
    "phone": {
      "type": "string"
    },
    "company": {
      "type": "string"
    },
    "title": {
      "type": "string"
    },
    "tags": {
      "type": "array",
      "items": {
        "type": "string"
      }
    },
    "source": {
      "type": "string"
    },
    "notes": {
      "type": "string"
    },
    "workspaceId": {
      "type": "string",
      "nullable": true
    },
    "ACL": {
      "type": "object",
      "additionalProperties": true
    }
  }
}
```

### Respuestas
- **201**: Created
- **400**: Bad Request - parámetros inválidos
- **401**: Unauthorized - falta API key, JWT o session token
- **403**: Forbidden - ACL/CLP denied
- **404**: Not Found - el recurso no existe
- **429**: Too Many Requests - rate limit exceeded
- **500**: Internal Server Error

---

## `GET /zen/crm/contacts/{objectId}`
**Obtener Contacto CRM por ID**

### Parámetros
| Nombre | In | Tipo | Requerido | Descripción |
|--------|----|------|-----------|-------------|
| `objectId` | path | string | ✅ |  |

### Respuestas
- **200**: OK
- **400**: Bad Request - parámetros inválidos
- **401**: Unauthorized - falta API key, JWT o session token
- **403**: Forbidden - ACL/CLP denied
- **404**: Not Found - el recurso no existe
- **429**: Too Many Requests - rate limit exceeded
- **500**: Internal Server Error

---

## `PUT /zen/crm/contacts/{objectId}`
**Actualizar Contacto CRM**

### Parámetros
| Nombre | In | Tipo | Requerido | Descripción |
|--------|----|------|-----------|-------------|
| `objectId` | path | string | ✅ |  |

### Body
```json
{
  "type": "object",
  "required": [
    "name",
    "email"
  ],
  "additionalProperties": false,
  "properties": {
    "name": {
      "type": "string"
    },
    "email": {
      "type": "string"
    },
    "phone": {
      "type": "string"
    },
    "company": {
      "type": "string"
    },
    "title": {
      "type": "string"
    },
    "tags": {
      "type": "array",
      "items": {
        "type": "string"
      }
    },
    "source": {
      "type": "string"
    },
    "notes": {
      "type": "string"
    },
    "workspaceId": {
      "type": "string",
      "nullable": true
    },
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

## `DELETE /zen/crm/contacts/{objectId}`
**Eliminar Contacto CRM**

### Parámetros
| Nombre | In | Tipo | Requerido | Descripción |
|--------|----|------|-----------|-------------|
| `objectId` | path | string | ✅ |  |

### Respuestas
- **204**: No Content
- **400**: Bad Request - parámetros inválidos
- **401**: Unauthorized - falta API key, JWT o session token
- **403**: Forbidden - ACL/CLP denied
- **404**: Not Found - el recurso no existe
- **429**: Too Many Requests - rate limit exceeded
- **500**: Internal Server Error

---

## `GET /zen/crm/deals`
**Listar Deal CRM**

Los que el usuario puede leer. Soporta: limit, skip, order, where (JSON), count=1.

### Parámetros
| Nombre | In | Tipo | Requerido | Descripción |
|--------|----|------|-----------|-------------|
| `limit` | query | integer | — |  |
| `skip` | query | integer | — |  |
| `order` | query | string | — |  |
| `where` | query | string | — |  |
| `count` | query | string | — |  |

### Respuestas
- **200**: OK
- **400**: Bad Request - parámetros inválidos
- **401**: Unauthorized - falta API key, JWT o session token
- **403**: Forbidden - ACL/CLP denied
- **404**: Not Found - el recurso no existe
- **429**: Too Many Requests - rate limit exceeded
- **500**: Internal Server Error

---

## `POST /zen/crm/deals`
**Crear Deal CRM**

### Body
```json
{
  "type": "object",
  "required": [
    "title",
    "stage"
  ],
  "additionalProperties": false,
  "properties": {
    "title": {
      "type": "string"
    },
    "stage": {
      "type": "string"
    },
    "pipeline": {
      "type": "string"
    },
    "amount": {
      "type": "number"
    },
    "currency": {
      "type": "string"
    },
    "closeDate": {
      "type": "string",
      "format": "date-time"
    },
    "workspaceId": {
      "type": "string",
      "nullable": true
    },
    "ACL": {
      "type": "object",
      "additionalProperties": true
    }
  }
}
```

### Respuestas
- **201**: Created
- **400**: Bad Request - parámetros inválidos
- **401**: Unauthorized - falta API key, JWT o session token
- **403**: Forbidden - ACL/CLP denied
- **404**: Not Found - el recurso no existe
- **429**: Too Many Requests - rate limit exceeded
- **500**: Internal Server Error

---

## `GET /zen/crm/deals/{objectId}`
**Obtener Deal CRM por ID**

### Parámetros
| Nombre | In | Tipo | Requerido | Descripción |
|--------|----|------|-----------|-------------|
| `objectId` | path | string | ✅ |  |

### Respuestas
- **200**: OK
- **400**: Bad Request - parámetros inválidos
- **401**: Unauthorized - falta API key, JWT o session token
- **403**: Forbidden - ACL/CLP denied
- **404**: Not Found - el recurso no existe
- **429**: Too Many Requests - rate limit exceeded
- **500**: Internal Server Error

---

## `PUT /zen/crm/deals/{objectId}`
**Actualizar Deal CRM**

### Parámetros
| Nombre | In | Tipo | Requerido | Descripción |
|--------|----|------|-----------|-------------|
| `objectId` | path | string | ✅ |  |

### Body
```json
{
  "type": "object",
  "required": [
    "title",
    "stage"
  ],
  "additionalProperties": false,
  "properties": {
    "title": {
      "type": "string"
    },
    "stage": {
      "type": "string"
    },
    "pipeline": {
      "type": "string"
    },
    "amount": {
      "type": "number"
    },
    "currency": {
      "type": "string"
    },
    "closeDate": {
      "type": "string",
      "format": "date-time"
    },
    "workspaceId": {
      "type": "string",
      "nullable": true
    },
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

## `DELETE /zen/crm/deals/{objectId}`
**Eliminar Deal CRM**

### Parámetros
| Nombre | In | Tipo | Requerido | Descripción |
|--------|----|------|-----------|-------------|
| `objectId` | path | string | ✅ |  |

### Respuestas
- **204**: No Content
- **400**: Bad Request - parámetros inválidos
- **401**: Unauthorized - falta API key, JWT o session token
- **403**: Forbidden - ACL/CLP denied
- **404**: Not Found - el recurso no existe
- **429**: Too Many Requests - rate limit exceeded
- **500**: Internal Server Error

---

## `GET /zen/crm/leads`
**Listar Lead CRM**

Los que el usuario puede leer. Soporta: limit, skip, order, where (JSON), count=1.

### Parámetros
| Nombre | In | Tipo | Requerido | Descripción |
|--------|----|------|-----------|-------------|
| `limit` | query | integer | — |  |
| `skip` | query | integer | — |  |
| `order` | query | string | — |  |
| `where` | query | string | — |  |
| `count` | query | string | — |  |

### Respuestas
- **200**: OK
- **400**: Bad Request - parámetros inválidos
- **401**: Unauthorized - falta API key, JWT o session token
- **403**: Forbidden - ACL/CLP denied
- **404**: Not Found - el recurso no existe
- **429**: Too Many Requests - rate limit exceeded
- **500**: Internal Server Error

---

## `POST /zen/crm/leads`
**Crear Lead CRM**

### Body
```json
{
  "type": "object",
  "required": [
    "contactId"
  ],
  "additionalProperties": false,
  "properties": {
    "contactId": {
      "type": "string"
    },
    "stage": {
      "type": "string"
    },
    "value": {
      "type": "number"
    },
    "currency": {
      "type": "string"
    },
    "probability": {
      "type": "number"
    },
    "closeDate": {
      "type": "string",
      "format": "date-time"
    },
    "lostReason": {
      "type": "string"
    },
    "workspaceId": {
      "type": "string",
      "nullable": true
    },
    "ACL": {
      "type": "object",
      "additionalProperties": true
    }
  }
}
```

### Respuestas
- **201**: Created
- **400**: Bad Request - parámetros inválidos
- **401**: Unauthorized - falta API key, JWT o session token
- **403**: Forbidden - ACL/CLP denied
- **404**: Not Found - el recurso no existe
- **429**: Too Many Requests - rate limit exceeded
- **500**: Internal Server Error

---

## `POST /zen/crm/leads/{leadId}/convert`
**Convertir Lead a Deal**

Convierte un Lead en un Deal con el mismo dueño, ACL y workspace. El Lead pasa a stage 'won'.

### Parámetros
| Nombre | In | Tipo | Requerido | Descripción |
|--------|----|------|-----------|-------------|
| `leadId` | path | string | ✅ |  |

### Body
```json
{
  "type": "object",
  "additionalProperties": false,
  "properties": {
    "dealTitle": {
      "type": "string"
    },
    "amount": {
      "type": "number"
    },
    "pipeline": {
      "type": "string"
    },
    "stage": {
      "type": "string"
    },
    "closeDate": {
      "type": "string",
      "format": "date-time"
    }
  }
}
```

### Respuestas
- **201**: Created
- **400**: Bad Request - parámetros inválidos
- **401**: Unauthorized - falta API key, JWT o session token
- **403**: Forbidden - ACL/CLP denied
- **404**: Not Found - el recurso no existe
- **429**: Too Many Requests - rate limit exceeded
- **500**: Internal Server Error

---

## `POST /zen/crm/leads/{leadId}/qualify`
**Calificar Lead (Lead Scoring)**

Recalcula la puntuación; pide poder cambiar el lead.

### Parámetros
| Nombre | In | Tipo | Requerido | Descripción |
|--------|----|------|-----------|-------------|
| `leadId` | path | string | ✅ |  |

### Respuestas
- **201**: Created
- **400**: Bad Request - parámetros inválidos
- **401**: Unauthorized - falta API key, JWT o session token
- **403**: Forbidden - ACL/CLP denied
- **404**: Not Found - el recurso no existe
- **429**: Too Many Requests - rate limit exceeded
- **500**: Internal Server Error

---

## `GET /zen/crm/leads/{objectId}`
**Obtener Lead CRM por ID**

### Parámetros
| Nombre | In | Tipo | Requerido | Descripción |
|--------|----|------|-----------|-------------|
| `objectId` | path | string | ✅ |  |

### Respuestas
- **200**: OK
- **400**: Bad Request - parámetros inválidos
- **401**: Unauthorized - falta API key, JWT o session token
- **403**: Forbidden - ACL/CLP denied
- **404**: Not Found - el recurso no existe
- **429**: Too Many Requests - rate limit exceeded
- **500**: Internal Server Error

---

## `PUT /zen/crm/leads/{objectId}`
**Actualizar Lead CRM**

### Parámetros
| Nombre | In | Tipo | Requerido | Descripción |
|--------|----|------|-----------|-------------|
| `objectId` | path | string | ✅ |  |

### Body
```json
{
  "type": "object",
  "required": [
    "contactId"
  ],
  "additionalProperties": false,
  "properties": {
    "contactId": {
      "type": "string"
    },
    "stage": {
      "type": "string"
    },
    "value": {
      "type": "number"
    },
    "currency": {
      "type": "string"
    },
    "probability": {
      "type": "number"
    },
    "closeDate": {
      "type": "string",
      "format": "date-time"
    },
    "lostReason": {
      "type": "string"
    },
    "workspaceId": {
      "type": "string",
      "nullable": true
    },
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

## `DELETE /zen/crm/leads/{objectId}`
**Eliminar Lead CRM**

### Parámetros
| Nombre | In | Tipo | Requerido | Descripción |
|--------|----|------|-----------|-------------|
| `objectId` | path | string | ✅ |  |

### Respuestas
- **204**: No Content
- **400**: Bad Request - parámetros inválidos
- **401**: Unauthorized - falta API key, JWT o session token
- **403**: Forbidden - ACL/CLP denied
- **404**: Not Found - el recurso no existe
- **429**: Too Many Requests - rate limit exceeded
- **500**: Internal Server Error

---

## `GET /zen/crm/pipeline/summary`
**Resumen del Pipeline (Kanban)**

Deals que el usuario puede leer, agrupados por stage con totales.

### Parámetros
| Nombre | In | Tipo | Requerido | Descripción |
|--------|----|------|-----------|-------------|
| `pipelineId` | query | string | — |  |

### Respuestas
- **200**: OK
- **400**: Bad Request - parámetros inválidos
- **401**: Unauthorized - falta API key, JWT o session token
- **403**: Forbidden - ACL/CLP denied
- **404**: Not Found - el recurso no existe
- **429**: Too Many Requests - rate limit exceeded
- **500**: Internal Server Error

---
