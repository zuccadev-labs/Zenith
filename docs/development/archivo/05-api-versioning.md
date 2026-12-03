---
description: "La política de versionado de la API que planeé para el servicio alojado: versión mayor en la URL, niveles de estabilidad y retirada de endpoints."
tipo: referencia
estado: histórica
fecha: 2026-06-06
---

# Política de versionado de la API

> **Nota del 2026-11-10.** Describe un servicio alojado (dominios `zenith.io`, regiones, planes, certificaciones,
> equipos de guardia) que no existe. No es una guía de uso: lo vigente está en [Usar Zenith](../../users/README.md).
> El versionado por URL (`/v1`) que propone no se aplica.

La di por aceptada el 2026-06-06, con vigencia desde ese día.

## 1. Esquema de versiones

Versionado en la URI, solo con la versión mayor:

```
https://api.zenith.io/v1/...
https://api.zenith.io/v2/...
```

La versión mayor sube **solo con cambios incompatibles** (ver §3). Las versiones menor y de parche **nunca**
aparecen en la URI.

## 2. Niveles de estabilidad

| Nivel            | Garantía                                       | SLA          |
| ---------------- | ---------------------------------------------- | ------------ |
| **Estable**      | Sin cambios incompatibles durante 12 meses     | 99,95 %      |
| **Beta**         | Puede romperse con 3 meses de aviso            | 99,5 %       |
| **Experimental** | Puede romperse en cualquier momento, sin aviso | Sin garantía |

Los endpoints estables llevan `stability: stable` en OpenAPI. Los beta llevan `stability: beta` y el prefijo
`/v1/beta/...`.

## 3. Cambios incompatibles y compatibles

Un cambio es **incompatible** si obliga al cliente a modificar su código para seguir funcionando. Ejemplos:

### Incompatibles (suben la versión mayor)

- Quitar un endpoint.
- Quitar un campo de la petición.
- Quitar un campo de la respuesta que esté documentado como parte del contrato.
- Renombrar un campo.
- Cambiar el tipo de un campo.
- Endurecer la validación (por ejemplo, hacer obligatorio un campo que era opcional).
- Cambiar los requisitos de autenticación.
- Cambiar el código de estado de un error.
- Cambiar valores por defecto de la paginación (por ejemplo, el límite) de los que dependen los clientes.

### Compatibles (no suben la versión)

- Añadir un endpoint.
- Añadir un campo opcional a la petición.
- Añadir un campo a la respuesta.
- Relajar la validación (por ejemplo, hacer opcional un campo que era obligatorio).
- Añadir un código de error.
- Añadir valores a un enum (con un tratamiento compatible hacia atrás).
- Mejoras de rendimiento.
- Correcciones de errores que cambian un comportamiento no documentado.

## 4. Proceso de retirada

1. **Anunciar** la retirada en `CHANGELOG.md` y en la documentación de la API.
2. **Marcar** el endpoint con `deprecated: true` en OpenAPI.
3. **Escribir** a todos los clientes que hayan llamado al endpoint en los últimos 90 días.
4. **Cabecera Sunset:** `Sunset: Sat, 01 Jan 2028 00:00:00 GMT`.
5. **Mantener** el endpoint al menos **12 meses** después de anunciar la retirada.
6. **Quitarlo** solo al subir la versión mayor.

Ejemplo de cabeceras de retirada en una respuesta:

```http
HTTP/1.1 200 OK
Deprecation: true
Sunset: Sat, 01 Jan 2028 00:00:00 GMT
Link: <https://docs.zenith.io/migration/v1-to-v2/users>; rel="successor-version"
```

## 5. Calendario de versiones

| Versión | Estado   | Retirada   | Notas                   |
| ------- | -------- | ---------- | ----------------------- |
| **v1**  | Actual   | 2028-06-06 | Primera versión general |
| v0      | Retirada | 2026-01-01 | Previa, nunca general   |

## 6. Paso de beta a estable

Un endpoint pasa de beta a estable cuando:

- Lleva al menos 3 meses en beta.
- Lo usan al menos 5 clientes en producción.
- Está documentado en OpenAPI.
- Sus códigos de error son estables.
- Su rendimiento está dentro del SLO.

## 7. Aviso a los clientes

Cualquier cambio incompatible se avisa por:

- Correo al contacto técnico de cada tenant, 30 días antes.
- Slack (solo clientes del plan Enterprise), 60 días antes.
- Un aviso en la página de estado.
- La cabecera de retirada en cada respuesta afectada.

## 8. Compatibilidad de los SDK

Los SDK siguen la misma política que la API:

- **Versión mayor:** coincide con la versión mayor de la API.
- **Versión menor:** funciones nuevas (por ejemplo, soporte de un endpoint nuevo).
- **Versión de parche:** correcciones de errores.

Se mantienen los SDK de la última versión mayor de la API y los de la anterior durante 12 meses después de su
retirada.
