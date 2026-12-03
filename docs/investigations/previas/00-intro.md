---
description: "Investigación previa al código actual: la idea con la que empecé Zenith, qué tomé de Parse Server y qué stack elegí."
tipo: investigacion
estado: histórica
---

# ¿Qué quería que fuera Zenith al empezar?

> **Nota del 2026-11-26.** La escribí antes del código actual: sus imports y rutas (`@zenith/core`, `src/cli/`…)
> no son los de hoy. La dejo porque explica de dónde salen varias decisiones. Lo vigente está en
> [Usar Zenith](../../users/README.md).

Un backend como servicio en Deno, de código abierto, con la API y la sencillez de Parse Server y compuesto con los
traits de `@zuccadev-labs/barrits`. Lo que me movía era que un LLM pudiera escribir código de backend sin inventarse
cómo se conectan las piezas: si cada pieza declara qué ofrece y qué necesita, y eso se comprueba antes de arrancar,
un agente solo puede combinar contratos que existen.

## Lo que me planteé

Quería un backend que:

- se pudiera compilar en un solo binario con `deno compile` o partir en varios binarios, uno por pieza, para
  escalar solo la que más se usa (si el streaming tiene más carga, se escala solo el streaming);
- dejara el panel de administración fuera del núcleo, como un binario aparte que se despliega o no;
- tuviera la sintaxis de Parse Server, para que quien lo conoce no tenga que aprender otra cosa;
- se extendiera combinando módulos portables de barrits, con contratos que un LLM lea gastando pocos tokens;
- hablara con los estándares de autenticación habituales (OAuth, LDAP, JWT) y con servicios de terceros de
  almacenamiento, correo y analítica;
- sirviera para comunicar servidores entre sí (VPS, edge) con atención a la seguridad.

## Qué comparé

| Referencia   | Qué tomaba de ella                                                                          |
| ------------ | ------------------------------------------------------------------------------------------- |
| Parse Server | La API, la sintaxis, el Cloud Code, los SDK por plataforma y el panel separado del servidor |
| Supabase     | El tiempo real                                                                              |
| Back4App     | La documentación para agentes y el despliegue en contenedores                               |
| Moralis      | Cómo conectó Parse con web3 desde el SDK                                                    |

Lo que no quería de Parse Server lo analicé después, en
[qué tomo de Parse Server](./01-parse-server-architecture-analysis.md).

Lo que me convenció de la idea, contra un BaaS al uso:

1. **Contratos en lugar de conexiones a mano.** Con el análisis estático del AST y los contratos de barrits
   (`@barrits-provides`, `@barrits-consumes`), un agente no decide cómo se conecta la base de datos: declara un
   contrato y la composición lo valida o falla.
2. **Un solo binario.** `deno compile` evita desplegar `node_modules` o imágenes Docker pesadas en un VPS o en el
   edge.
3. **El panel aparte.** Como en Parse Server, el código del cliente web no carga la memoria del servidor de
   producción.

## Qué decidí

El stack de partida:

| Capa          | Elección                                                                                                          |
| ------------- | ----------------------------------------------------------------------------------------------------------------- |
| Lenguaje      | Deno (TypeScript)                                                                                                 |
| Orquestación  | `@zuccadev-labs/barrits`                                                                                          |
| Base de datos | MongoDB primero; PostgreSQL, MySQL y ScyllaDB después                                                             |
| Autenticación | OAuth, LDAP y JWT; Keycloak o Zitadel como proveedores                                                            |
| Terceros      | Almacenamiento (AWS S3, Google Cloud Storage), correo (SendGrid, Mailgun), analítica (Google Analytics, Mixpanel) |
| Correo propio | [Postal](https://github.com/postalserver/postal), autoalojado                                                     |
| Secretos      | HashiCorp Vault                                                                                                   |
| Panel         | Binario aparte con un framework web (React, Vue u otro)                                                           |

Y la lista de lo que quería que el núcleo acabara teniendo:

- motores de búsqueda sobre el AST para extraer del código la lógica de negocio, las rutas y los esquemas;
- plugins orientados a eventos, desacoplados, reutilizando módulos de barrits;
- colas y eventos directos para la lógica de negocio y el acceso a datos;
- comunicación entre servicios por REST o gRPC, con autenticación y autorización estándar;
- funciones en la nube que reaccionan a eventos, en varios lenguajes;
- segmentación de usuarios y control de acceso por roles;
- registro de dispositivos por usuario;
- despliegue en Kubernetes y on-premises;
- tiempo real por WebSocket y MQTT, y streaming de vídeo y audio (WebRTC, RTMP) con autoescalado;
- cada pieza desplegable por separado;
- conexión con blockchain, como hizo Moralis con Parse;
- LLM para generar código de backend a partir de contratos y para analizar métricas y segmentar usuarios;
- usuarios internos (desarrollo, marketing) en bases de datos separadas de los usuarios del proyecto.

Los SDK de cliente los quería, a la larga, para las mismas plataformas que Parse: iOS, Android, JavaScript, PHP,
Flutter, Dart, .NET, Swift y Arduino (ESP32 y ESP8266). Empecé por JavaScript y TypeScript, para web y móvil con
React, con la idea de tener una experiencia parecida en todas, como los SDK de Parse y
[parse-react](https://github.com/parse-community/parse-react).

## Lo que no he comprobado

- Las listas de arriba son intenciones, no lo que hay. Lo que existe hoy está en [Usar Zenith](../../users/README.md);
  de los SDK, solo el de TypeScript y una librería MQTT para Arduino.
- No medí nada para esta nota: no hay cifras de rendimiento ni de tamaño de binario detrás de «ligero» o
  «eficiente».

## Fuentes

- https://github.com/parse-community/parse-server
- https://docs.parseplatform.org/parse-server/guide/
- https://docs.parseplatform.org/rest/guide/
- https://docs.parseplatform.org/cloudcode/guide/
- https://docs.parseplatform.org/graphql/guide/
- https://parseplatform.org/extensions
- https://www.back4app.com/docs/get-started/welcome
- https://www.back4app.com/docs-agent
- https://www.back4app.com/docs-containers
