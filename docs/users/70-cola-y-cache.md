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

## Un trabajo en la cola

Registra quién lo hace al cargar Cloud Code, y encólalo desde donde quieras:

```ts title="cloud/main.ts"
import { Zen } from "@zuccadev-labs/zenith";

Zen.Queue.registerWorker("informe", async (datos: { cliente: string }, { jobId }) => {
  const hecho = await Zen.DB.findOne("Informe", { where: { jobId } });
  if (hecho) return { informe: hecho.objectId }; // un intento anterior llegó a guardarlo
  const pedidos = await Zen.DB.find("Pedido", { where: { cliente: datos.cliente } });
  const informe = await Zen.DB.insert("Informe", { jobId, cliente: datos.cliente, pedidos: pedidos.length });
  return { informe: informe.objectId };
});

Zen.Cloud.define("pedirInforme", async (req) => {
  const { jobId } = await Zen.Queue.enqueue("informe", { cliente: req.params.cliente });
  return { jobId };
}, { requireMaster: true });
```

Va igual con `zen dev` y en el binario de `zen compile`. El `worker` corre como el servidor, sin usuario: comprueba los
permisos antes de encolar.

```bash title="Encolar desde fuera y mirar cómo va"
export ZEN=http://localhost:1409 APP=miapp       # MASTER_KEY: la master key
admin() { curl -sS -X "$1" "$ZEN$2" -H "X-Parse-Application-Id: $APP" -H "X-Parse-Master-Key: $MASTER_KEY" \
  -H "Content-Type: application/json" ${3:+-d "$3"}; }

admin POST /functions/pedirInforme '{ "cliente": "ruiz" }'
admin POST /queue/enqueue '{ "type": "informe", "data": { "cliente": "ruiz" }, "idempotencyKey": "informe-ruiz-2027-01" }'
sleep 2
admin GET "/queue/jobs?status=completed"
```

## La cola

- Un trabajo se guarda en la base de datos: sobrevive a un reinicio, y varias réplicas se lo reparten.
- Si el `worker` lanza un error, se repite a los 2, 4, 8… segundos (una hora como mucho). Tras `maxAttempts` (3) queda en
  `failed` con el motivo en `lastError`, y `POST /queue/jobs/<jobId>/retry` lo vuelve a poner.
- **Un trabajo puede durar lo que haga falta**, y no frena a los demás: cada uno ocupa un hueco de los 5 de su proceso.
  Pon un tope a lo que esperas de fuera, porque uno que no acaba nunca se queda con su hueco.
- **Puede hacerse dos veces.** Al parar, el motor espera unos segundos a los que están en marcha. Si uno no acaba, o el
  proceso se cae, otro lo repite a los 5 minutos: que repetirlo no haga daño. El segundo argumento del `worker` da
  `jobId`, que es el mismo en cada intento, y `attempt`. `idempotencyKey` evita
  encolarlo dos veces, no ejecutarlo dos veces.
- Lo terminado se guarda 90 días desde su último cambio, y con ello su `idempotencyKey`. Se cambia con
  [`ZENITH_FINISHED_RETENTION_DAYS`](./13-produccion.md#seguridad-y-secretos).
- `delayMs` lo retrasa y `priority` lo adelanta (primero el número más alto).
- Los tipos que empiezan por `zen.` son del motor.
- Un tipo sin `worker` se queda en `pending`, sin error, hasta que un proceso lo registre.

## Caché, circuit breaker y auditoría

```ts title="cloud/main.ts"
import { Zen } from "@zuccadev-labs/zenith";

/** El cambio del día: una hora en caché y, si el servicio lleva tres fallos seguidos, 30 s sin llamarlo. */
const cambio = (moneda: string): Promise<number> =>
  Zen.Cache.wrap(`cambio:${moneda}`, () =>
    Zen.Resilience.execute("cambio", async () => {
      const res = await fetch(`${Deno.env.get("CAMBIO_URL")}/${moneda}`, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) throw new Error(`el servicio de cambio respondió ${res.status}`);
      return (await res.json()).valor;
    }, { threshold: 3, resetTimeoutMs: 30_000 }), { ttlMs: 3_600_000, tags: ["cambio"] });

Zen.Cloud.define("cambio", async (req) => {
  const moneda = String(req.params.moneda);
  const valor = await cambio(moneda);
  await Zen.Compliance.recordAudit({
    actor: "servidor",
    action: "cambio.consultado",
    resource: "moneda",
    resourceId: moneda,
  });
  return valor;
}, { requireMaster: true });
```

`compliance` viene apagada: enciéndela con `features: { compliance: true }`.

```bash
admin POST /functions/cambio '{ "moneda": "USD" }'
admin GET /cache/cambio%3AUSD
admin GET "/compliance/audit?actor=servidor"
```

### La caché

- `Zen.Cache.wrap(clave, función, { ttlMs, tags })` guarda lo que da la función. También hay `get`, `set`, `delete` e
  `invalidateByTag`. Sin `ttlMs`, dura 5 minutos.
- Sin `cacheURI` vive en la memoria del proceso: se pierde al reiniciar y cada réplica tiene la suya. Con `cacheURI` de un
  Redis la comparten.
- Si Redis falla, una lectura cuenta como que no estaba y tu código sigue. Un borrado que falla sí lanza un error.
- **Es del servidor y no mira permisos.** Si el valor es de un usuario o de un cliente, pon su id en la clave.
- Dos llamadas a la vez con la caché vacía calculan las dos. Un resultado `null` no se guarda.

### El circuit breaker

`Zen.Resilience.execute(nombre, función, opciones)` cuenta los fallos seguidos. Con `threshold` (5) abre el circuito: durante
`resetTimeoutMs` (30 s) no llama y lanza `circuit breaker open`. Luego prueba, y con dos aciertos se cierra. Con
`fallback: (error) => valor` responde eso en vez de lanzar.

El estado es de cada proceso, y sale en las métricas como `zenith_circuit_breaker_state`.

### El registro de auditoría

`Zen.Compliance.recordAudit` guarda la entrada en `_AuditLog` con una firma HMAC, y falla si no pudo guardarla. Pon
`AUDIT_SIGNING_KEY` en el entorno: sin ella firma con una clave que se pierde al reiniciar (el arranque no se queja, solo
lo dice el log). **Apunta lo que tú le digas** y, con la pieza `admin`, lo que el equipo cambia
por `/admin`. No registra las lecturas ni los cambios de tus clases.

`GET /compliance/audit` filtra por `actor`, `resource`, `from` y `to`, y da 100 entradas (1000 como mucho). No comprueba
las firmas al leer: lo hacen `compliance.verifyAudit(entrada)` y `GET /admin/audit`.

#### Comprobar que no falta nada

Con MongoDB o FerretDB, cada entrada lleva un número, `seq`, uno más que la anterior. Si alguien borra una, queda el hueco:

```bash title="curl"
curl -H "X-Parse-Application-Id: miapp" -H "X-Parse-Master-Key: $MASTER_KEY" \
  http://localhost:1409/compliance/audit/check
```

```json title="Respuesta"
{
  "last": 1204,
  "keptFrom": 1,
  "counter": "valid",
  "checked": 1202,
  "missing": [{ "from": 311, "to": 312 }],
  "altered": []
}
```

- `missing` son los números que ya no están y `altered` los de las entradas cuya firma no coincide, 100 como mucho en cada
  lista.
- `counter` dice cómo está el contador, que guarda `last`: `valid`; `altered`, alguien lo cambió o lo borró; `restarted`,
  Zenith lo rehízo con lo que quedaba, así que pueden faltar las últimas; `unknown`, no hay `AUDIT_SIGNING_KEY`.
- Lee 50 000 entradas por llamada. Si quedan más, `next` es el `from` de la siguiente.

Las entradas de antes de la 0.18.0 no tienen número: su firma se comprueba, su borrado no. Tampoco se ve que alguien cambie
el registro y el contador por una copia antigua de los dos. Para eso, guarda `last` en otro sitio y mira que nunca baje.

Si apuntas una entrada dentro de un lote con `transaction: true` que se deshace, la entrada se queda.

#### Cuánto tiempo se guarda

Sin configurarlo, para siempre. Mira qué plazo te pide la ley o tu contrato antes de poner uno:

```ts title="zen.config.ts"
features: { compliance: true },
compliance: { retentionDays: 730 },
```

Al arrancar y cada seis horas, Zenith borra las entradas más antiguas y apunta cuántas fueron (`action: "expire"`). No
quedan como huecos: `keptFrom`, en la comprobación, es el primer número que se guarda, y va firmado con el contador. Si
alguien cambió a mano la fecha de una entrada para que caduque, no borra nada y lo dice en el log. Lo borrado no se
recupera: si lo necesitas, haz antes una [copia](./48-copias-y-restauracion.md).

### Lo que no está en Cloud Code

- **Vaciar la caché o cambiar su adaptador:** la caché es de todo el proyecto. Borra por clave o por etiqueta; el Redis se
  elige con `cacheURI`.
- **Leer la auditoría:** la ven quienes tienen la master key, en `GET /compliance/audit`. Una función que la leyera la
  abriría a quien pueda llamarla.
- **`registerPII`, `maskPII` y `encryptPII`:** marcan campos solo en ese proceso, y nada los aplica por su cuenta.
  `encryptPII` lanza un error si no hay con qué cifrar (ni `fieldEncryption` ni Vault). Para datos personales, declara el campo sensible y se [cifra](./22-cifrado-de-campos.md) en cada escritura.

## Lo que no he comprobado

- El ejemplo del cambio, con Redis: lo he corrido con la caché en memoria y contra un servicio de cambio simulado.

## Relacionado

- Todas las rutas: [cola](../referencia/22-cola-de-jobs.md), [caché](../referencia/21-cache.md) y
  [cumplimiento](../referencia/48-cumplimiento.md).
