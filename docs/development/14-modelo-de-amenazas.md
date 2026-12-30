---
description: "El modelo de amenazas de Zenith: qué protege, de quién, por dónde pueden entrar, qué lo frena en el código, qué queda en manos de quien despliega y qué riesgos se aceptan."
tipo: explicacion
---

# ¿De qué se defiende Zenith y de qué no?

De quien llega por la red con o sin cuenta, de un cliente que quiere ver lo de otro y de los servicios de fuera con los que habla.
No se defiende de quien ya manda en la máquina, en la base de datos o en tu Cloud Code. Este documento es el mapa: lo uso para
decidir qué revisar cuando cambia una pieza, y sirve de punto de partida a una auditoría externa, que todavía no se ha hecho.
Cómo funciona cada defensa está en [Defensas del motor](./12-defensas-del-motor.md).

## Qué protejo

1. **Los datos de cada persona y de cada cliente** (`tenant`), y que nadie más los lea ni los cambie.
2. **Las credenciales**: contraseñas, sesiones, API keys, la master key y las claves de servicios que cada organización trae.
3. **El dinero**: licencias, suscripciones y devoluciones.
4. **La auditoría**, para saber después qué pasó.
5. **Que el servicio siga en pie** cuando una petición está hecha para tumbarlo.

## De quién

| Quién                                              | Qué puede                                          | Qué quiere                                          |
| -------------------------------------------------- | -------------------------------------------------- | --------------------------------------------------- |
| Alguien sin cuenta                                 | Llamar a las rutas `public` y mandar lo que quiera | Entrar, tumbar el servicio, usarlo de trampolín     |
| Una persona con cuenta                             | Lo que dejan la ACL, la CLP y las rutas `user`     | Lo de otra persona, o más permisos                  |
| Un miembro o una API key de un cliente             | Lo de su cliente                                   | Lo de otro cliente                                  |
| Alguien del equipo, en el panel                    | Lo que dan sus roles                               | Más de lo que le toca, sin dejar rastro             |
| Un servicio de fuera, o quien se hace pasar por él | Contestar a Zenith y mandarle webhooks             | Que Zenith crea algo falso o llame a la red interna |
| Quien contribuye código o una dependencia          | Proponer cambios y publicar versiones              | Meter código en lo que se publica                   |

## Las fronteras

- **Internet → tu proxy → Zenith.** Todo lo que llega es sospechoso, cabeceras incluidas: la IP solo se cree de `trustedProxies`.
- **Zenith → la base, engine-auth y Vault.** Red privada. Zenith se fía de lo que contestan.
- **Zenith → servicios de fuera** (webhooks, buzones, IA, buckets). Aquí la dirección la puede haber escrito un cliente.
- **Cliente ↔ cliente**, dentro del mismo proceso y de la misma base. La separación la pone el código, no la infraestructura.
- **Zenith → celdas de workerd.** Código aislado, con una credencial de 5 minutos por llamada.
- **Repositorio → JSR, npm y la imagen.** Lo que se publica lo construye el CI.

## Qué puede pasar y qué lo frena

| Amenaza                                                 | Defensa                                                                                                                         | Dónde                                                                      |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Llamar a una ruta que nadie pensó abrir                 | Una ruta sin `access` es `master`                                                                                               | `src/core/router.ts`                                                       |
| Pedir el objeto de otra persona por su id               | CLP y ACL en cada lectura y escritura; lo ajeno responde 404                                                                    | [Acceso por pieza](./11-acceso-por-pieza.md)                               |
| Usar la master key desde fuera                          | Solo desde loopback y sin cabeceras de proxy; en producción, apagada por HTTP                                                   | `src/core/pipeline.ts`                                                     |
| Falsificar un token interno                             | JWT RS256 con `aud`, `iss` y 5 minutos como máximo                                                                              | [Defensas](./12-defensas-del-motor.md#zen-internal-token)                  |
| Probar contraseñas o API keys                           | Límites por IP y por cuenta, captcha y segundo factor opcionales                                                                | [Seguridad](../users/05-seguridad.md#límites-de-peticiones)                |
| Robar una sesión                                        | Revocables, caducan, y la renovación detecta una copia usada dos veces                                                          | [Usuarios](../users/04-usuarios-y-sesiones.md)                             |
| Leer lo de otro cliente                                 | La compuerta del cliente decide de quién es la petición, y `tenantScoped` filtra cada consulta                                  | `src/traits/tenant/`                                                       |
| Colar un operador o una expresión lenta en una consulta | Lista de operadores, etapas de agregados permitidas y `$regex` solo literal en LiveQuery                                        | [Defensas](./12-defensas-del-motor.md)                                     |
| Que Zenith llame a la red interna (SSRF)                | Solo direcciones públicas, comprobadas después de resolver el nombre, también con webhooks, buzones, IA y buckets de un cliente | [Seguridad](../users/05-seguridad.md#peticiones-salientes)                 |
| Subir una página o un programa como archivo             | Tipos permitidos, contenido comprobado, `nosniff` y CSP con `sandbox`                                                           | [Archivos](../users/06-archivos.md)                                        |
| Un webhook falso o repetido                             | Firma sobre el cuerpo y cada entrega una vez                                                                                    | [Webhooks](../users/09-webhooks-y-hooks.md)                                |
| Agotar memoria, núcleos o conexiones                    | Límites de peticiones, de cuerpo, de GraphQL, de imágenes y de peticiones por segundo de cada cliente                           | [Defensas](./12-defensas-del-motor.md)                                     |
| Robar la base de datos                                  | Contraseñas en engine-auth, API keys con hash, credenciales de terceros y campos sensibles cifrados                             | [Cifrado de campos](./13-cifrado-de-campos.md)                             |
| Que alguien del equipo haga algo y lo niegue            | Cada uso del acceso master deja una línea en el log; con la pieza `compliance`, lo que el equipo cambia queda firmado           | [Seguridad](../users/05-seguridad.md#comprobar-quién-usó-el-acceso-master) |
| Una devolución o un cambio de licencia indebidos        | Permisos aparte (`payments:refund`, `licenses:manage`), y nadie se da más de lo que tiene                                       | [Personas y permisos](../users/71-personas-y-permisos.md)                  |
| Código malicioso en una versión publicada               | Publicación por OIDC, dependencias con lock, gitleaks, CodeQL, SBOM y firmas                                                    | [Cadena de suministro](./05-cadena-de-suministro.md)                       |

## Lo que queda en tus manos

- **TLS y el proxy**, con `trustedProxies` bien puesto: si no, los límites por IP cuentan mal.
- **La red**: MongoDB, engine-auth y Vault sin salida a Internet, y Zenith con un usuario de base de datos propio.
- **Las claves** en un gestor, aparte de las copias ([Recuperación](../users/79-recuperacion-ante-desastres.md)).
- **Tu Cloud Code**. Corre con acceso total: una función que usa `useMasterKey` sin comprobar quién llama abre lo que toque.
- **Las clases sin `tenantScoped`** y las CLP demasiado abiertas: revísalas antes de abrir el servidor.
- **Mirar las alertas** y actualizar: solo la última versión recibe arreglos.

## Riesgos que acepto

- **Quien entra en la máquina lo tiene todo.** Las claves están en la memoria del proceso. El cifrado de campos con Vault acota el
  daño de robar la base, no el de tomar el servidor.
- **Los clientes comparten proceso y base.** Un fallo en el código que los separa los expone a todos. Quien necesite una frontera
  de verdad debe usar un despliegue o una base por cliente.
- **Cloud Code no está aislado.** Es código tuyo, y un bucle infinito para la réplica: `timeoutMs` deja de esperar a una función, pero
  no puede pararla. Para código de otros están las [celdas de workerd](../users/11-celdas.md).
- **Lo que se lee para comprobar puede cambiar un instante después.** Cada réplica recuerda los roles 5 segundos, y las clases y los
  clientes 30.
- **Un ataque de tráfico masivo** se para antes de Zenith, en el proxy o la CDN.
- **La criptografía poscuántica es híbrida** y sus bibliotecas no han pasado una auditoría externa; si falla esa mitad, queda la
  clásica.

## Cuándo se revisa

Al abrir una ruta nueva a usuarios, al añadir un servicio de fuera o una credencial, y antes de cada versión menor. La pregunta es la
misma: qué puede hacer con esto cada persona de la tabla «De quién».

## Lo que no he comprobado

- Nadie de fuera ha auditado Zenith ni ha hecho una prueba de penetración. Lo revisado son auditorías propias, pruebas automáticas
  y CodeQL.
- La tabla de defensas sigue la documentación y el código a 2026-12-30. No la he probado entera de una vez contra un atacante
  simulado.

## Relacionado

- [Defensas del motor](./12-defensas-del-motor.md): cada defensa por dentro y por qué es así.
- [Seguridad](../users/05-seguridad.md): lo que configura quien despliega.
- `SECURITY.md`: cómo avisar de un fallo.
