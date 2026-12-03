---
title: "Recuperación de cuenta (API)"
sidebar_label: "Recuperación de cuenta"
description: "Restablecer la contraseña y verificar el email. Todavía responden 501."
tipo: referencia
sidebar_position: 2
generado: zen generate docs
---

# Recuperación de cuenta

Restablecer la contraseña y verificar el email. Todavía responden 501.

| Operación                                           | Ruta                             | Acceso  |
| --------------------------------------------------- | -------------------------------- | ------- |
| [Not available yet](#post-requestpasswordreset)     | `POST /requestPasswordReset`     | Pública |
| [Not available yet](#post-verificationemailrequest) | `POST /verificationEmailRequest` | Pública |

## Not available yet {#post-requestpasswordreset}

`POST /requestPasswordReset`

**Acceso:** pública, sin credenciales.

Not available yet (501)

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/requestPasswordReset" \
  -H "X-Parse-Application-Id: miapp"
```

## Not available yet {#post-verificationemailrequest}

`POST /verificationEmailRequest`

**Acceso:** pública, sin credenciales.

Not available yet (501)

La especificación no describe el cuerpo.

**Respuestas**

- `201`: creado.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1337/verificationEmailRequest" \
  -H "X-Parse-Application-Id: miapp"
```
