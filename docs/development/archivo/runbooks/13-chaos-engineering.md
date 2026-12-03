---
description: "Plan de ingeniería del caos que diseñé para el servicio alojado: estado estable, catálogo de experimentos, game days, criterios de parada y seguridad."
tipo: guia
estado: histórica
---

# Plan de ingeniería del caos y game days

> **Nota del 2026-11-10.** Describe un servicio alojado (dominios `zenith.io`, regiones, planes, certificaciones,
> equipos de guardia) que no existe. No es una guía de uso: lo vigente está en [Usar Zenith](../../../users/README.md).

El plan seguía los Principles of Chaos Engineering, con un game day al mes y experimentos sueltos cuando hiciera
falta. Las herramientas previstas eran LitmusChaos, ChaosBlade y Gremlin.

## 1. Estado estable (hipótesis)

Antes de cada experimento se define el **estado estable**: la métrica que no debe cambiar durante el caos.

| Componente | Estado estable (métrica de control)           | SLO     |
| ---------- | --------------------------------------------- | ------- |
| API        | `sli:zenith:availability:ratio_30d` > 99.95 % | 99,95 % |
| API        | p95 < 400 ms                                  | 99 %    |
| MongoDB    | retraso de replicación < 5 s                  | 5 s     |
| Vault      | sealed = false                                | siempre |
| WebSocket  | tasa de conexiones correctas > 99 %           | 99 %    |
| Push       | tasa de entregas correctas > 99,5 %           | 99,5 %  |

## 2. Catálogo de experimentos

| ID   | Experimento                                           | Herramienta  | Estado estable que se comprueba                    |
| ---- | ----------------------------------------------------- | ------------ | -------------------------------------------------- |
| C-01 | Matar 1 de 6 pods del backend                         | LitmusChaos  | RPS, p95, tasa de errores                          |
| C-02 | Matar 2 de 6 pods del backend (50 % de capacidad)     | LitmusChaos  | El HPA escala en menos de 2 min                    |
| C-03 | Vaciar un nodo (simula una actualización del clúster) | kubectl      | El PDB aguanta; sin caída                          |
| C-04 | Failover del primario de MongoDB                      | ChaosBlade   | Failover en menos de 30 s; sin pérdida de datos    |
| C-05 | Partición de red de MongoDB (10 s)                    | ChaosBlade   | Las escrituras se reintentan; sin duplicados       |
| C-06 | Sellar Vault (1 nodo)                                 | chaos-mesh   | Clúster HA; las lecturas funcionan                 |
| C-07 | Vault sellado por completo                            | chaos-mesh   | Recuperación con los tokens de desellado           |
| C-08 | Matar la instancia de Redis                           | LitmusChaos  | Avalancha de fallos de caché; sin pérdida de datos |
| C-09 | Limitar las subidas a S3 (50 % más lentas)            | Toxiproxy    | Las subidas se encolan y acaban saliendo           |
| C-10 | Cloudflare devuelve 503 durante 30 s                  | chaos-mesh   | Respaldo del WAF; se acepta caída completa         |
| C-11 | Fallo de DNS de vault.zenith.internal (5 min)         | chaos-mesh   | Se abre el circuit breaker; sin crash              |
| C-12 | Inyectar +200 ms de latencia en MongoDB               | Toxiproxy    | Pico de p95 por debajo de 1 s                      |
| C-13 | Fuga de memoria en un pod (hasta OOM)                 | chaos-mesh   | OOMKilled; el HPA lo recrea                        |
| C-14 | Agujero negro de red: zona us-east-1c durante 5 min   | chaos-mesh   | El tráfico pasa a 1a/1b                            |
| C-15 | Rate limit: enviar 10 veces el tráfico normal         | k6 + Gremlin | El WAF limita; sin crash                           |
| C-16 | Avalancha de payloads mal formados                    | k6           | La validación los rechaza; sin crash               |
| C-17 | Rotar certificados a mitad del día                    | manual       | Sin errores de TLS                                 |
| C-18 | Revocar una API key bajo carga                        | manual       | Devuelve 401; sin DoS                              |
| C-19 | Clave de firma de plugins comprometida                | manual       | Se rechazan todos los plugins sin firmar           |
| C-20 | Failover de región us-east-1 → us-west-2              | manual       | RTO < 4 h, RPO < 15 min                            |

## 3. Plan de game day (mensual, bloque de 2 h)

| Hora | Actividad                                          |
| ---- | -------------------------------------------------- |
| 0:00 | Inicio: alcance, criterios de parada, comunicación |
| 0:10 | Ejecutar 1 o 2 experimentos del catálogo           |
| 0:50 | Pausa: observar métricas, hipótesis, sorpresas     |
| 1:00 | Repaso: qué se rompió y qué sorprendió             |
| 1:30 | Acciones: abrir tickets y asignar responsables     |
| 1:50 | Actualizar los runbooks                            |
| 2:00 | Fin                                                |

## 4. Criterios de parada

El experimento se para **de inmediato** si:

- la métrica de estado estable empeora más de un 5 % durante 1 min seguido;
- aparece un fallo que afecta a clientes (de cualquier severidad);
- se declara un incidente SEV-1 o SEV-2 en otro servicio;
- PagerDuty avisa a una guardia ajena al experimento (daño colateral);
- el responsable del incidente de guardia pide parar.

## 5. Seguridad

- Todos los experimentos van en **staging** salvo aprobación expresa para producción.
- Los experimentos en producción requieren:
  - aprobación por escrito del VP de Ingeniería;
  - ticket de gestión de cambios (CHG-XXXX);
  - aviso a los clientes con 24 h de antelación;
  - plan de rollback documentado;
  - responsable de incidente de guardia presente.
- Nunca se tocan datos de clientes (se usan datos sintéticos).
- Solo en horario laboral (09:00-17:00 UTC).

## 6. Informes

Cada mes se publica un informe en `#sre` y `#leadership`:

```
Game day report — 2026-06-06
Experiments run:    C-01, C-04, C-08
Hypotheses confirmed: 3/3
Surprises:          1 (HPA scale-up takes 90s, not 30s)
Action items:       3
  - [SRE-123] Tune HPA scale-up policy (owner: alice)
  - [SRE-124] Add cache pre-warm to deployment (owner: bob)
  - [SRE-125] Document Redis failover (owner: carol)
```

El informe es un ejemplo de formato: ni el game day ni sus responsables existieron.

## 7. Caos en producción

Una vez por trimestre se ejecuta un experimento en producción:

- T1: C-14 (agujero negro de una zona).
- T2: C-04 (failover del primario de MongoDB).
- T3: C-20 (failover de región).
- T4: simulacro completo de recuperación ante desastres (ver `tools/dr-drill/run-dr-drill.sh`).

Los experimentos en producción se programan, se avisan a los clientes con antelación y solo se ejecutan en la
ventana de menos tráfico (domingo a las 04:00 UTC).
