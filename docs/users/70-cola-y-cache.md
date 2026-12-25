---
description: "Dejar trabajo para después con reintentos, guardar en caché lo que cuesta calcular, no insistir a un servicio caído y dejar constancia de quién hizo qué."
tipo: guia
---

# ¿Cómo hago trabajo en segundo plano y aguanto un servicio lento?

Con cuatro piezas de servidor. No tienen permisos por usuario: las usa tu código, y sus rutas piden la master key.

| Pieza        | Para qué                                                            | Viene     |
| ------------ | ------------------------------------------------------------------- | --------- |
| `queue`      | Trabajo que puede esperar, fallar y repetirse: miniaturas, informes | Encendida |
| `cache`      | No repetir una cuenta o una llamada cara                            | Encendida |
| `resilience` | Dejar de llamar un rato a un servicio que no responde               | Encendida |
| `compliance` | Un registro firmado de quién hizo qué                               | Apagada   |

Para algo que se repite cada hora o cada noche, usa un [job programado](./07-cloud-code.md#jobs-programados). Para varios pasos en
orden, un [workflow](./30-workflows.md).

## Un ejemplo con todas

Se usan desde el `engine` que devuelve `createZenithApp`, así que hace falta un `main.ts` propio. Con `zen dev` y
`zen compile` el motor lo arrancan ellos: desde ahí solo tienes las rutas HTTP, y un trabajo encolado necesita que
algún proceso con su `main.ts` lo haga.

```ts title="main.ts"
import { createZenithApp } from "@zuccadev-labs/zenith";

const { engine, handler } = await createZenithApp({
  appId: "miapp",
  masterKey: Deno.env.get("ZENITH_MASTER_KEY")!,
  serverURL: "http://localhost:1409",
  port: 1409,
  databaseURI: Deno.env.get("DATABASE_URI"),
  features: { compliance: true },
});
// deno-lint-ignore no-explicit-any
const { queue, cache, resilience, compliance } = engine as any;

/** El cambio del día: una hora en caché y, si el servicio lleva tres fallos seguidos, 30 s sin llamarlo. */
const cambio = (moneda: string): Promise<number> =>
  cache.wrap(`cambio:${moneda}`, () =>
    resilience.execute("cambio", async () => {
      const res = await fetch(`${Deno.env.get("CAMBIO_URL")}/${moneda}`, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) throw new Error(`el servicio de cambio respondió ${res.status}`);
      return (await res.json()).valor;
    }, { threshold: 3, resetTimeoutMs: 30_000 }), { ttlMs: 3_600_000, tags: ["cambio"] });

queue.registerWorker("informe", async (data: { cliente: string; moneda: string }) => {
  const total = 100 * await cambio(data.moneda);
  await compliance.recordAudit({
    actor: "worker",
    action: "informe.creado",
    resource: "cliente",
    resourceId: data.cliente,
  });
  return { total };
});

Deno.serve({ port: 1409 }, handler!);
```

```bash title="Encolar desde fuera y mirar cómo va"
export ZEN=http://localhost:1409 APP=miapp       # MASTER_KEY: la master key
admin() { curl -sS -X "$1" "$ZEN$2" -H "X-Parse-Application-Id: $APP" -H "X-Parse-Master-Key: $MASTER_KEY" \
  -H "Content-Type: application/json" ${3:+-d "$3"}; }

admin POST /queue/enqueue '{
  "type": "informe", "data": { "cliente": "ruiz", "moneda": "USD" }, "idempotencyKey": "informe-ruiz-2027-01"
}'
sleep 2
admin GET "/queue/jobs?status=completed"
admin GET /cache/cambio:USD
admin GET "/compliance/audit?actor=worker"
```

Desde el código, lo mismo es `await queue.enqueue("informe", { … }, { idempotencyKey: "…" })`.

## La cola

- Un trabajo se guarda en la base de datos: sobrevive a un reinicio, y varias réplicas se lo reparten.
- Si el `worker` lanza un error, se repite a los 2, 4, 8… segundos (una hora como mucho). Tras `maxAttempts` (3) queda en
  `failed` con el motivo en `lastError`, y `POST /queue/jobs/<jobId>/retry` lo vuelve a poner.
- **Puede hacerse dos veces.** Si un proceso se para a medias, otro lo repite a los 5 minutos: que repetirlo no haga daño.
  `idempotencyKey` evita encolarlo dos veces, no ejecutarlo dos veces.
- `delayMs` lo retrasa y `priority` lo adelanta (primero el número más alto).
- Un tipo sin `worker` se queda en `pending`, sin error, hasta que un proceso lo registre.

## La caché

- `cache.wrap(clave, función, { ttlMs, tags })` guarda lo que da la función. También hay `get`, `set`, `delete` e
  `invalidateByTag`. Sin `ttlMs`, dura 5 minutos.
- Sin `cacheURI` vive en la memoria del proceso: se pierde al reiniciar y cada réplica tiene la suya. Con `cacheURI` de un
  Redis la comparten.
- Si Redis falla, una lectura cuenta como que no estaba y tu código sigue. Un borrado que falla sí lanza un error.
- Dos llamadas a la vez con la caché vacía calculan las dos. Un resultado `null` no se guarda.

## El circuit breaker

`resilience.execute(nombre, función, opciones)` cuenta los fallos seguidos. Con `threshold` (5) abre el circuito: durante
`resetTimeoutMs` (30 s) no llama y lanza `circuit breaker open`. Luego prueba, y con dos aciertos se cierra. Con
`fallback: (error) => valor` responde eso en vez de lanzar.

El estado es de cada proceso, y sale en las métricas como `zenith_circuit_breaker_state`.

## El registro de auditoría

`compliance.recordAudit` guarda la entrada en `_AuditLog` con una firma HMAC, y falla si no pudo guardarla. Pon
`AUDIT_SIGNING_KEY` en el entorno: sin ella firma con una clave que se pierde al reiniciar (el arranque no se queja, solo
lo dice el log). **Apunta lo que tú le digas** y, con la pieza `admin`, lo que el equipo cambia
por `/admin`. No registra las lecturas ni los cambios de tus clases.

`GET /compliance/audit` filtra por `actor`, `resource`, `from` y `to`, y da 100 entradas (1000 como mucho). No comprueba
las firmas al leer: lo hacen `compliance.verifyAudit(entrada)` y `GET /admin/audit`. La firma detecta que alguien cambie una entrada, no que la borre.

## Lo que no he comprobado

- Este ejemplo, con Redis: lo he corrido con la caché en memoria y contra un servicio de cambio simulado.

## Relacionado

- Todas las rutas: [cola](../referencia/22-cola-de-jobs.md), [caché](../referencia/21-cache.md) y
  [cumplimiento](../referencia/48-cumplimiento.md).
