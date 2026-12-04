---
description: "Las dos primeras decisiones de arquitectura: el SFU de medios en Rust por FFI y la topología por traits con agentes de IA aislados."
tipo: adr
estado: histórica
---

# Decisiones de arquitectura originales

> **Archivado el 2026-11-26.** El primer documento de decisiones. `ZENITH_TOPOLOGY` y el CLI `zenith-agent` no
> existen (lo real es `config.topology` y `zen agent`), y el SFU que describe no está conectado.

## Primera decisión: streaming de medios y escalado de WebRTC

## Contexto

Quería que Zenith tuviera streaming de audio y vídeo en tiempo real sobre WebRTC (WHIP/WHEP), con latencia baja.

La pregunta era **dónde y cómo** se enrutan los paquetes de medios. Un flujo de vídeo genera miles de paquetes UDP
por segundo por cada cliente conectado.

- En una sala con 1 emisor y 1.000 espectadores, el servidor (una Selective Forwarding Unit, SFU) replica y enruta
  cada paquete de vídeo 1.000 veces, en tiempo real.
- Un runtime sobre V8 (Node.js, Deno) maneja bien la E/S asíncrona (WebSockets, HTTP), pero bloquea el event loop
  y dispara la recolección de basura cuando tiene que procesar arrays binarios crudos a ese ritmo.

## Alternativas evaluadas

### Opción 1: SFU en Deno/TypeScript

Construir el reenvío dentro de Zenith con las API de Deno.

- **A favor:** un solo binario, un solo ecosistema, despliegue sencillo.
- **En contra:** CPU como cuello de botella, pausas del recolector de basura con carga alta y pocos espectadores
  por nodo antes de que suba la latencia.

### Opción 2: separar el plano de control del plano de datos

Zenith hace de plano de control (autenticación, señalización SDP, permisos con JWT y estado en memoria) y delega
el plano de datos (el reenvío de paquetes UDP de audio y vídeo) en un binario nativo escrito en **Rust**.

- **A favor:** cada parte con una sola responsabilidad, concurrencia segura gracias al modelo de ownership de Rust,
  sin recolector de basura y sin interferir con la API REST de Zenith.
- **En contra:** hay que operar el SFU de Rust junto a Zenith.

## Decisión

Elegí la **opción 2: separar los planos, con Rust en el plano de datos**. La responsabilidad única también vale
para la topología de red:

1. **Plano de control (Zenith, en Deno):** decide quién entra y quién sale, guarda el estado en la base de datos y
   sirve la API WHIP/WHEP (`MediaStreamTrait`). Para el estado en memoria de los streams y el Media LiveQuery, el
   diseño proponía **ScyllaDB**, la base que usa Discord para sus mensajes.
2. **Plano de datos (SFU de Zenith en Rust, por FFI):** maneja los túneles UDP. Rust se carga dentro del proceso
   de Deno con **FFI (Foreign Function Interface)**. Como no levanta un servidor HTTP interno, no hay un puerto más
   que proteger (por ejemplo, contra SSRF). Rust y Deno comparten el mismo proceso.

## Consecuencias

- La compilación produce una librería dinámica nativa (`.dll` o `.so`), `zenith_sfu`, en lugar de un ejecutable.
- `MediaStreamTrait` pasa a orquestar: usa `Deno.dlopen` para hablar con Rust por la C-ABI (Application Binary
  Interface).
- **Protección de la frontera FFI:** la interfaz tiene que evitar fugas de memoria al pasar punteros entre JS y C, y
  Rust captura sus propios panics con `catch_unwind` para que un fallo en WebRTC no tumbe el proceso de Deno.
- El proyecto entero se pensó para empaquetarse como binarios nativos portables (Single Executable Applications)
  con Rust y `deno compile`, sin dependencias externas en el despliegue.

---

## Segunda decisión: orquestación modular y agentes de IA (fases 9 a 14)

## Contexto y problema

En las fases 9 a 14 quise que Zenith tuviera:

1. **Topología dinámica:** escalar módulos del servidor por separado (nodos solo para WebRTC, solo para IA o solo
   HTTP).
2. **Plano de datos entre nodos:** comunicación de clúster por debajo del milisegundo sin cargar el event loop de
   Deno.
3. **Agentes de IA para operación (AIOps):** usar modelos de lenguaje en tareas de infraestructura y de negocio sin
   poner en riesgo el sistema operativo ni la latencia de las peticiones HTTP.

## Decisiones adoptadas

### 1. Inversión de control con `barrits` (traits dinámicos)

_Decisión:_ reestructurar la base de Zenith con traits, mediante la librería `@zuccadev-labs/barrits`.

_Por qué:_ la inyección de dependencias queda explícita. Al arrancar, la variable de entorno `ZENITH_TOPOLOGY` dice
qué es el nodo. Si arranca como `runner`, Zenith no carga los middlewares HTTP ni el router REST, y la memoria se
dedica solo a la tarea del nodo.

### 2. Clúster ZeroMQ (CurveZMQ) en Rust por FFI

_Decisión:_ para sincronizar el estado del clúster y ejecutar comandos remotos, implementar `zenith-cluster` en Rust
con una API FFI hacia Deno.

_Por qué:_ HTTP(S) o gRPC desde Node o Deno suponen serialización pesada y más carga de red. ZeroMQ en Rust con
cifrado de curva elíptica (CurveZMQ) transfiere directamente sobre TCP, sin recolector de basura, y permite enviar
comandos de administración entre servidores en microsegundos y cifrados.

### 3. Aislamiento de los agentes de IA (Web Workers de Deno)

_Decisión:_ ejecutar los agentes de IA (`AITrait`) dentro de Web Workers efímeros de Deno con permisos restringidos
(`--allow-net=openai.com`, pero `--deny-read --deny-env --deny-run`).

_Por qué:_ si a un modelo (Ollama, GPT-4, Claude) le cuelan una inyección de prompt, no puede ejecutar comandos de
shell ni leer el sistema de archivos. Para tocar la base de datos tiene que pedírselo por RPC (`postMessage`) al
hilo principal, que aplica el control de acceso (ACL).

### 4. Agente de operación fuera del servidor (CLI `zenith-agent`)

_Decisión:_ sacar la gestión autónoma del clúster (reiniciar pods, leer logs de red) a un **CLI independiente
(`zenith-agent`)**, fuera del núcleo de Zenith.

_Por qué:_ la filosofía UNIX. Si el servidor HTTP de Zenith cae por exceso de tráfico, un agente alojado dentro cae
con él. Un CLI aparte en modo demonio (`--daemon`) puede despertar, vigilar la caída con herramientas de function
calling y reiniciar el servidor a través de `RunnerTrait`.
