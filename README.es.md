# Zenith

[English](./README.md) | **Español**

[![GitHub stars](https://img.shields.io/github/stars/zuccadev-labs/Zenith?style=social)](https://github.com/zuccadev-labs/Zenith/stargazers)

Backend como servicio (BaaS) para Deno, compatible con los SDK de Parse Server y construido sobre
[barrits](https://jsr.io/@zuccadev-labs/barrits): cada capacidad del motor es un trait que se enciende o se apaga en
la configuración del proyecto.

Los paquetes están publicados desde el 2026-11-19: el motor y el CLI en JSR, y el SDK de cliente y `@zuccadev-labs/create-zenith`
en npm. Las versiones están en [Publicación](docs/package/README.md). La documentación, en español, está publicada
en https://zuccadev-labs.github.io/Zenith/ y su fuente en `docs/`; este archivo y los README de los paquetes
tienen una versión en inglés al lado (`README.md`).

## Dos SDK distintos: servidor y cliente

|                | SDK de servidor                                                                             | SDK de cliente                                              |
| -------------- | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Para qué       | Construir y ejecutar tu backend                                                             | Que una app (web, móvil, IoT) hable con un Zenith en marcha |
| Paquetes       | `@zuccadev-labs/zenith` (el motor) y `@zuccadev-labs/zenith-cli` (el comando `zen`), en JSR | `@zuccadev-labs/zenith-client`, en npm                      |
| Dónde corre    | Deno 2.4 o posterior                                                                        | Navegador, Node, Deno y React                               |
| Crea proyectos | Sí, con `zen init`                                                                          | No                                                          |
| Código         | `zenith-backend/`, `zenith-cli/`, `create-zenith/`                                          | `sdk/Typescript/`                                           |

En `sdk/arduino/` hay además una librería MQTT para Arduino y ESP32 (`ZenithIoT.h`, `ZenithIoT.cpp`) y un ejemplo
para ESP32, pensados para la pieza `iot` (`features.iot`); no los he probado contra ella. Las demás carpetas de `sdk/` están vacías.

### Servidor

Con `zen` instalado:

```bash
deno install -g -A --unstable-kv -n zen jsr:@zuccadev-labs/zenith-cli/zen
zen init miapp
cd miapp && zen dev                                                          # http://localhost:1409
```

O desde npm (Node 20 o posterior), que comprueba Deno y ejecuta `zen init` por ti; después no hay que repetirlo:

```bash
npm create @zuccadev-labs/zenith miapp
cd miapp && zen dev                                                          # con zen instalado, como arriba
```

`zen init` crea el proyecto; el motor queda como dependencia y no se edita:

```
miapp/
├── zen.config.ts   configuración de la app (lee .env)
├── cloud/main.ts   Cloud Code: Zen.Cloud.define(...), triggers
├── plugins/        plugins propios
├── .env            secretos: master key aleatoria, URI de MongoDB (no se sube a git)
├── .gitignore      .env, .zenith/ (salvo las claves de confianza), node_modules/ y el binario
├── .dockerignore   deja .env fuera de docker build
└── deno.json       @zuccadev-labs/zenith → el motor
```

Desde un clon de este repositorio, `zen init` copia también el `deno.lock` del motor.

En desarrollo, un plugin que no figura en `plugins.lock.json` se carga igual. En producción (el binario de
`zen compile`) solo se cargan los que figuran con su hash, y el archivo es obligatorio en cuanto `plugins/` tiene
algún `.ts` o `.js`; se genera con `zen plugins-lock`.

### Cliente

```ts
import { Zenith, ZenithObject, ZenithQuery } from "@zuccadev-labs/zenith-client";

Zenith.initialize({ appId: "miapp", serverURL: "http://localhost:1409" });
```

El recorrido completo, con lo que el servidor exige antes (clases, usuarios, keys), está en
[Primeros pasos](docs/users/01-primeros-pasos.mdx).

## Antes de usarlo en serio

- La master key solo vale desde localhost (una dirección reenviada por un proxy nunca cuenta como localhost), y las
  rutas que operan el servidor (`/schemas`, piezas, webhooks, automatización, el catálogo del ERP…) son solo para
  ella. Con las piezas por defecto, 152 de las 374 rutas son `master`; cuáles están abiertas a usuarios, y por qué,
  está en [Acceso y API keys](docs/users/05-seguridad.md).
- Los usuarios viven en engine-auth: sin `engineAuth` configurado, las rutas de usuario responden 503.
- LiveQuery (`/livequery`) y las salas de medios del SDK de cliente (`/media/:roomId`) funcionan entre réplicas solo
  con `liveQuery.fanout: "mongo"`, lo que vale por defecto en producción
  ([LiveQuery](docs/users/08-livequery.md), [salas de medios](docs/users/12-medios-en-tiempo-real.md)). Lo que falta
  está en [Lo que falta](docs/development/10-lo-que-falta.md).

## Repositorio

| Carpeta                                           | Contenido                                                                                                                                                                                                                                                                       |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `zenith-backend/`                                 | El motor: traits, pipeline de seguridad y adaptadores. [README](zenith-backend/README.md)                                                                                                                                                                                       |
| `zenith-dashboard-dev/`, `zenith-dashboard-core/` | Panel de desarrollo: clases, filas, esquema y permisos en el navegador. [Guía](docs/users/42-panel-de-desarrollo.md)                                                                                                                                                            |
| `zenith-cli/`                                     | `zen`: init, dev, compile, generate, api-keys… [README](zenith-cli/README.md)                                                                                                                                                                                                   |
| `create-zenith/`                                  | `npm create @zuccadev-labs/zenith`: comprueba Deno y llama a `zen init`                                                                                                                                                                                                         |
| `sdk/Typescript/`                                 | SDK de cliente y un ejemplo con Vite y React. [README](sdk/Typescript/README.md)                                                                                                                                                                                                |
| `docs/`                                           | Documentación, publicada en https://zuccadev-labs.github.io/Zenith/. Por áreas: [uso](docs/users/README.md), [desarrollo](docs/development/README.md), [investigación](docs/investigations/README.md), [publicación](docs/package/README.md) y [agentes](docs/agents/README.md) |
| `site/`                                           | Configuración del sitio de documentación y la referencia de la API generada. Lo compila zudocs, que vive en el repositorio público [zuix](https://github.com/zuccadev-labs/zuix): `.github/workflows/pages.yml` lo trae en un commit fijo                                       |
| `lab-infra/`                                      | Laboratorio con todos los servicios (Proxmox y Docker). [Recrearlo](docs/development/07-laboratorio.md)                                                                                                                                                                         |
| `k8s/`, `infra/`, `observability/`                | Chart de Helm, registro de imágenes, Terraform y dashboards                                                                                                                                                                                                                     |

Para agentes de IA: `AGENTS.md`. Seguridad: `SECURITY.md`.

## Dale una estrella

Si Zenith te sirve, dale una [estrella en GitHub](https://github.com/zuccadev-labs/Zenith): ayuda a que otros
encuentren el proyecto y me dice que vale la pena seguir.

## Licencia

MIT. Ver [LICENSE](LICENSE).
