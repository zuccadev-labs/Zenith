---
description: "Cómo se numeran las versiones de Zenith, qué recibe arreglos, cómo actualizar y volver atrás sin perder datos, y con qué versiones de MongoDB, Deno, SDK y motores está probado."
tipo: guia
---

# ¿Cómo actualizo Zenith y qué versiones tienen soporte?

Lee en `CHANGELOG.md` las versiones que saltas, haz una copia, prueba la nueva fuera de producción y despliégala. Solo recibe
arreglos la última versión.

## Qué dice el número

Zenith está por debajo de la 1.0, y eso cambia lo que significa cada cifra:

| Sube              | Qué puede traer                                         |
| ----------------- | ------------------------------------------------------- |
| `0.17` → `0.18`   | Funciones nuevas y también cambios que rompen algo tuyo |
| `0.9.0` → `0.9.1` | Arreglos. Aun así, lee su sección                       |

Los cambios que te afectan están en `CHANGELOG.md`, en «Changed», «Removed», «Security» y, cuando hay que hacer algo antes, en
«Before you upgrade» o «Upgrading». El motor (`@zuccadev-labs/zenith`), `zen`, el SDK y `create-zenith` llevan cada uno su
número: el SDK 0.13 no es más viejo que el motor 0.18. Qué cuenta como contrato está en
[Contrato público](../package/01-contrato-publico.md).

`^0.20.0` en tu `deno.json` admite `0.20.1`, pero no `0.21.0`: a una versión con cambios pasas cuando tú lo decides.

## Qué versiones reciben arreglos

La última de cada paquete, y ninguna más. Un fallo de seguridad se arregla en una versión nueva, no en las anteriores, así que
para tenerlo hay que actualizar. No hay versiones de soporte largo ni un plazo de aviso para retirar algo.

Los fallos de seguridad se comunican en privado ([SECURITY.md](https://github.com/zuccadev-labs/Zenith/security/policy)); lo
demás, en las [issues](https://github.com/zuccadev-labs/Zenith/issues). Es un proyecto de código abierto: no hay contrato de
soporte ni tiempos de respuesta, salvo los 7 días para contestar a un aviso de seguridad.

## Con qué está probado

Es lo que corre el CI en cada cambio, no una lista de lo único que funciona. Con otra versión puede ir bien, pero no lo he
probado.

| Pieza                                                                                      | En el CI                  | Mínimo conocido                                                  |
| ------------------------------------------------------------------------------------------ | ------------------------- | ---------------------------------------------------------------- |
| Deno                                                                                       | 2.9.8 (la imagen, 2.9.10) | 2.4, sin probar                                                  |
| MongoDB, en _replica set_                                                                  | 9.0.8                     | —                                                                |
| `@zuccadev-labs/zenith-client`                                                             | La del mismo commit       | Usa la última ([versiones](../package/README.md))                |
| engine-auth (cuentas)                                                                      | 0.6.9                     | Depende de lo que uses ([Usuarios](./04-usuarios-y-sesiones.md)) |
| engine-vault ([campos cifrados](./22-cifrado-de-campos.md))                                | 0.10.1                    | 0.3.0; con comprobación al arrancar, 0.3.2                       |
| engine-push ([avisos](./32-push.md), [SMS](./52-sms.md))                                   | 0.1.10                    | 0.1.9 para SMS                                                   |
| engine-llm ([IA de cada cliente](./41-modelos-de-ia.md))                                   | 0.10.3                    | 0.10.0                                                           |
| engine-mail ([correo](./68-correo-y-calendario.md))                                        | 0.1.1                     | 0.1.0                                                            |
| engine-calendar ([calendario](./68-correo-y-calendario.md))                                | 0.3.1                     | 0.3.0                                                            |
| engine-storage ([bucket de cada cliente](./06-archivos.md#el-bucket-de-cada-organización)) | 0.1.1                     | 0.1.1                                                            |

Los motores `engine-*` solo hacen falta si usas esa función. Las versiones salen de `.github/workflows/ci.yml` y
el CI comprueba que esta tabla las repite.

## Actualizar

1. **Lee** en `CHANGELOG.md` todas las secciones entre tu versión y la nueva. `GET /version` dice cuál tienes.
2. **Haz una copia** de MongoDB, de la base de engine-auth y de los archivos
   ([Copias y restauración](./48-copias-y-restauracion.md)).
3. **Prueba la nueva** con una copia de tus datos: `zen restore` en otra app, y tus pruebas contra ella.
4. **Despliega:**

```bash title="Un proyecto zen"
deno install -g -A -f --unstable-kv -n zen jsr:@zuccadev-labs/zenith-cli/zen
# en deno.json: "@zuccadev-labs/zenith": "jsr:@zuccadev-labs/zenith@^0.20.0"
zen compile --output miapp-server
```

```bash title="Con el chart"
git checkout zenith-v0.20.0    # el chart y su versión de la imagen van juntos
helm -n zenith upgrade zenith k8s/helm/zenith -f mis-valores.yaml --set image.digest=sha256:… --wait
```

5. **Comprueba** `/ready`, `GET /version` y los errores de los primeros minutos ([Alertas](./74-alertas.md)).

Una versión publicada hoy puede tardar 24 horas en aparecer
([por qué](./19-cli-zen.md#una-versión-publicada-hace-menos-de-24-horas)).

**Las migraciones del motor corren solas al arrancar**, una vez, y quedan en la clase `_Migration`. Las tuyas, las de
`migrations/`, las lanzas tú con `zen migrate run`.

**Sin corte** solo con varias réplicas. Mientras se cambian conviven las dos versiones sobre la misma base, así que haz los
cambios de esquema en dos pasos: primero añade, y quita en la versión siguiente.

## Volver atrás

```bash
helm -n zenith history zenith
helm -n zenith rollback zenith        # la revisión anterior
```

Con un binario, vuelve a poner el anterior: guárdalo hasta estar seguro.

- **Los datos no vuelven solos.** Las migraciones del motor no se deshacen. Las que hay hasta la 0.18 pasan fechas, puntos y
  polígonos al formato de MongoDB, y borran contraseñas que no se usaban. Una versión anterior a ese cambio puede no entender
  el formato nuevo.
- **Una migración tuya** se deshace con `zen migrate rollback`, antes de volver al código anterior. Deshace la última tuya que se
  aplicó, nunca las del motor.
- **Si la versión anterior no arranca o lee mal los datos**, restaura la copia. Se pierde lo escrito desde entonces.

## Lo que no he comprobado

- Volver a cada versión anterior con los datos de la nueva. Pruébalo con una copia antes de necesitarlo.
- MongoDB 8 o anterior, Atlas y otros servicios que imitan MongoDB, con la batería entera.

## Relacionado

- [Producción](./13-produccion.md), [Alertas](./74-alertas.md) y [Publicar Zenith](../package/README.md).
