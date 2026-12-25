---
description: "Llamar a las rutas de Zenith por gRPC desde otros servicios, con mTLS y los mismos permisos que por HTTP."
tipo: guia
---

# ¿Cómo llamo a Zenith por gRPC?

Añade `"grpc"` a la topología. La app escucha en un puerto propio y sirve por gRPC las mismas rutas que por HTTP:

```ts title="zen.config.ts"
export default defineConfig({
  topology: ["http", "graphql", "grpc"],
  grpc: { port: 50051 },
});
```

El servicio es `zenith.ZenithFederation` y su definición está en
[`zenith.proto`](https://github.com/zuccadev-labs/Zenith/blob/main/zenith-backend/src/traits/cluster/zenith.proto). Tiene
dos métodos: `Call` ejecuta una ruta y `Ping` dice que el nodo vive.

## Llamar a una ruta

| Campo de `Call` | Qué lleva                                                          |
| --------------- | ------------------------------------------------------------------ |
| `targetAppId`   | El `appId` de la app                                               |
| `action`        | Método y ruta: `POST /functions/hola`, `GET /classes/Post?limit=5` |
| `payloadJson`   | El cuerpo, como texto JSON. Vacío en un `GET`                      |

Las cabeceras de HTTP van en los metadatos de la llamada, en minúsculas:

```bash
grpcurl -plaintext -import-path . -proto zenith.proto \
  -H "x-parse-session-token: $TOKEN" \
  -d '{ "targetAppId": "miapp", "action": "GET /classes/Post" }' \
  localhost:50051 zenith.ZenithFederation/Call
```

La respuesta trae `success`, `dataJson` (el cuerpo) y `httpStatus`. Un error de la ruta no es un error de gRPC:
llega con `success: false`, el texto en `error` y el código de Parse en `errorCode`. Los errores de gRPC son para lo
que no llegó a la ruta: una app que no existe (`NOT_FOUND`) o una `action` mal escrita (`INVALID_ARGUMENT`).

## Quién puede

Lo mismo que por HTTP, porque es la misma puerta: sesiones, API keys, ACL y límites de uso. La master key solo vale
desde la misma máquina ([Seguridad](./05-seguridad.md)). `Ping` no pide credenciales de la app.

Además, está la conexión:

- **En producción es obligatorio mTLS:** el cliente presenta un certificado de tu CA cuya huella esté entre los pines.
  Las variables están en [Producción](./13-produccion.md#mtls-entre-nodos-grpc). Sin ellas, Zenith no arranca.
- **En desarrollo**, sin certificados, escucha sin TLS y solo en `127.0.0.1`. `grpc.hostname` cambia la dirección.

## Varias apps y nodos

- Las apps de un mismo proceso pueden compartir el puerto: `targetAppId` elige.
- Un nodo sin `"http"` en su topología no tiene rutas: contesta a `Ping`, y `Call` da `FAILED_PRECONDITION`.
- Si el puerto está ocupado, Zenith no arranca.

## Límites

- Una petición o una respuesta no pueden pasar de 4 MiB, y cada ruta mantiene su propio límite de cuerpo.
- Solo rutas que respondan JSON. Los archivos, las páginas y los flujos de eventos, por HTTP; LiveQuery, por WebSocket.
- No hay reflexión de gRPC: el cliente necesita `zenith.proto`.

## Lo que no he comprobado

- Un clúster con cert-manager o Vault dando los certificados. Está probado con una CA de prueba, en una sola máquina,
  con clientes de Node y con `grpcurl`.

## Relacionado

- [Piezas](./10-piezas.md#grpc-entre-nodos).
- Código: `zenith-backend/src/traits/cluster/federation.ts`.
