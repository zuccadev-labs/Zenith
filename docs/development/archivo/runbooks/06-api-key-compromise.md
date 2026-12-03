---
description: "Procedimiento que planeé para el servicio alojado cuando se filtra una API key: revocación, investigación, aviso al cliente y tareas posteriores."
tipo: guia
estado: histórica
---

# 06 — API key comprometida

> **Nota del 2026-11-10.** Describe un servicio alojado (dominios `zenith.io`, regiones, planes, certificaciones,
> equipos de guardia) que no existe. No es una guía de uso: lo vigente está en [Usar Zenith](../../../users/README.md).

Se aplica ante cualquier indicio de que una API key (pk/sk/rk) se ha filtrado, se ha obtenido por phishing o está en
un repositorio público.

## Primeros 5 minutos

1. **Identificar la clave** en el log de auditoría:
   ```bash
   vault kv get -format=json secret/zenith/api-keys | \
     jq '.data.data.metadata.prefix'
   ```
2. **Confirmar** el alcance y el tenant de la clave comprometida.
3. **Revocarla de inmediato:**
   ```bash
   vault kv metadata delete secret/zenith/api-keys/<key-id>
   ```
4. **Rotar el servicio que la usaba** (emitir una clave nueva y desplegarla).

## Investigación

- Sacar los últimos 100 eventos de auditoría del prefijo de la clave:
  ```bash
  vault audit list -format=json | jq -r '.[] | .path'
  ```
- Buscar lo anómalo:
  - IP de origen (un CIDR fuera de la lista permitida del tenant);
  - endpoints (por ejemplo, rutas de administración llamadas con una clave `pk`);
  - volumen (más de 10 veces lo habitual);
  - hora del día (fuera del horario laboral).

## Aviso al cliente

Si la clave era una **master key** o tenía el alcance `admin:*`, se avisa:

- al cliente, en 24 h (según el SLA);
- a la lista security@zenith.io;
- a legal y comunicación si los datos del cliente pudieron quedar expuestos.

## Después del incidente

- [ ] Añadir la huella filtrada a la lista de bloqueo (`vault kv put secret/zenith/api-keys/denylist <fp>`).
- [ ] Forzar la rotación de todas las claves del mismo tenant.
- [ ] Abrir una issue en GitHub con el post-mortem.
- [ ] Revisar los rate limits por defecto si la causa fue un abuso.
- [ ] Añadir un hook de pre-commit con `gitleaks` si la filtración vino de un commit.
