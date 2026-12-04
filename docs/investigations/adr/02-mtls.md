---
description: "El tráfico gRPC entre nodos de Zenith va con TLS mutuo y pines SPKI de los pares."
tipo: adr
estado: aceptada
fecha: 2026-06-06
---

# ADR-002 — mTLS con pinning de SPKI entre nodos de la federación

> **Nota del 2026-12-01.** Aplicada a medias. `src/traits/cluster/mtls.ts` (carga de certificados con
> `ZENITH_TLS_*_PATH` y pines SPKI con `ZENITH_PEER_SPKI_PINS`) existe y está probado, y el trait gRPC exige la
> capacidad `mtls` fuera de desarrollo. Pero ninguna pieza del catálogo la provee, así que en producción el servidor
> gRPC no arranca, y en desarrollo escucha sin TLS.
>
> **Nota del 2026-12-01, más tarde.** Implementada. La pieza `grpc` compone ahora el trait `ZenithMTls`
> (`src/traits/cluster/mtls.trait.ts`), que provee `mtls`, y `createZenithApp` carga el material al arrancar: en
> producción, sin certificados válidos o sin `ZENITH_PEER_SPKI_PINS`, el arranque se detiene con un mensaje que dice
> qué falta; en desarrollo sin nada configurado, gRPC sigue sin TLS con un aviso. Dos cosas cambian respecto a lo
> escrito abajo. El servidor sí comprueba el pin del cliente: grpc-js ya tiene interceptores de servidor y
> `getAuthContext()`, así que lo hago antes de que corra el handler (después del handshake, no durante; un cliente
> sin pin recibe `UNAUTHENTICATED`). Y la versión mínima de TLS se pasa al servidor y al cliente, pero no he
> comprobado que Deno la aplique. La prueba (`tests/unit/mtls-grpc.test.ts`) levanta un servidor y un cliente
> grpc-js reales con certificados de una CA hecha con openssl: pasa el par con pines, y se rechazan el cliente sin
> pin y el servidor sin pin.

## Contexto

El transporte gRPC entre nodos de Zenith (`src/traits/cluster/grpc.trait.ts`) usaba
`grpc.ServerCredentials.createInsecure()` y `grpc.ChannelCredentials.createInsecure()`. Eso significaba:

- Todas las llamadas entre nodos (federación, replicación, reparto de trabajos de la cola) cruzaban la red en
  claro.
- Quien tuviera acceso a la red del clúster (un sidecar comprometido, un plugin CNI malicioso, un movimiento
  lateral tras entrar por el perímetro) podía leer y modificar ese tráfico.
- No había autenticación de los pares: un certificado comprometido de cualquier CA del almacén de confianza podía
  hacerse pasar por cualquier nodo.

Es lo que describen CWE-300 (transmisión en claro de información sensible) y CWE-295 (validación incorrecta de
certificados).

## Decisión

Uso **TLS mutuo (mTLS) con pinning de SPKI** como seguridad de transporte por defecto en toda la comunicación gRPC
entre nodos.

### Certificados

En producción los emite una CA privada real. Las que contemplé:

- el motor PKI de HashiCorp Vault, para despliegues propios;
- cert-manager, en Kubernetes;
- AWS Private CA, en AWS;
- step-ca de Smallstep, como alternativa ligera.

Cada nodo recibe un certificado de servidor y uno de cliente, firmados por la misma CA. Se montan en:

- `ZENITH_TLS_CA_PATH` (por defecto `/etc/zenith/tls/ca.pem`)
- `ZENITH_TLS_CERT_PATH` (por defecto `/etc/zenith/tls/node.pem`)
- `ZENITH_TLS_KEY_PATH` (por defecto `/etc/zenith/tls/node.key`)

El archivo de la CA es el mismo en todos los nodos; los certificados de cada nodo son únicos.

### Configuración de TLS

| Ajuste                               | Valor                        | Motivo                                                                       |
| ------------------------------------ | ---------------------------- | ---------------------------------------------------------------------------- |
| Versión mínima de TLS                | 1.3                          | Fuera los cifrados de 1.0 y 1.1; secreto perfecto hacia adelante obligatorio |
| Certificado de cliente obligatorio   | `true`                       | mTLS (autenticación mutua)                                                   |
| Validación de la cadena del servidor | `rejectUnauthorized: true`   | Rechaza certificados autofirmados o de CA no confiables                      |
| Suites de cifrado                    | Las del sistema para TLS 1.3 | AES-256-GCM y ChaCha20-Poly1305                                              |

La versión mínima se puede bajar a 1.2 con `ZENITH_TLS_MIN_VERSION`; otro valor detiene el arranque.

### Pinning de SPKI, contra una CA comprometida

El hash SPKI de cada par se reparte de antemano en `ZENITH_PEER_SPKI_PINS`: una lista separada por comas de
huellas `sha256-<base64>` de los pares de confianza.

**En el cliente** (durante el handshake, la comprobación más fuerte): se hace con
`grpc.credentials.createSsl(rootCerts, key, cert, { checkServerIdentity })`. Tras la validación normal de la
cadena, el callback calcula el hash de `PeerCertificate.pubkey` (DER de RSAPublicKey, PKCS#1) y lo compara con la
lista. Si no coincide, se aborta el handshake.

**En el servidor** (después del handshake). Cuando escribí este ADR, `ServerCredentials.createSsl()` de
`@grpc/grpc-js` solo aceptaba un **booleano** en `checkClientCertificate`, sin callback para una verificación
propia: un límite de la librería, no del protocolo. Las salidas que planteé, por orden de preferencia:

1. **Desplegar detrás de un sidecar de Envoy o Istio** que aplique el pinning con el filtro
   `verify_certificate_spki`. Era la recomendación para producción.
2. **Usar el segundo factor de autenticación**: un JWT firmado en la metadata `auth-header` del handler `Call`,
   de modo que un certificado comprometido no bastara.
3. **Más adelante**, cuando `@grpc/grpc-js` añadiera un callback `verifyClientCert` (la API nativa
   `tls.createSecureServer` de Node.js lo tiene; el binding de gRPC para JS no lo tenía), pasar a la comprobación
   durante el handshake.

La nota del principio cuenta cómo quedó: el servidor comprueba el pin del cliente con un interceptor.

### Modo de desarrollo

`zenith mtls:gen-dev` genera una CA privada, un certificado de servidor y uno de cliente con el `openssl` del
sistema. Por defecto valen 30 días (`--days`), con SAN para `localhost`, `127.0.0.1` y `::1`. El comando imprime el
pin SPKI del servidor para exportarlo en `ZENITH_PEER_SPKI_PINS`.

Solo en desarrollo, si no hay certificados, el servidor gRPC escucha sin TLS y lo avisa. En producción
(`--mode=production`) no arranca sin mTLS.

## Opciones consideradas

| Opción                                   | A favor                                                                                            | En contra                                                                    |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| mTLS con pinning de SPKI (la elegida)    | Cifra y autentica a los dos extremos; una CA comprometida no basta para suplantar a un par con pin | Rotar certificados obliga a actualizar los pines en cada nodo                |
| Solo TLS, sin mTLS                       | Más sencillo                                                                                       | No autentica al cliente; un nodo se puede suplantar                          |
| Listas de IP permitidas                  | Sin certificados                                                                                   | Se rompen con infraestructura dinámica (los pods de Kubernetes van y vienen) |
| Solo malla de servicios (Istio, Linkerd) | Lo resuelve la plataforma                                                                          | No cubre dos nodos de Zenith en el mismo pod                                 |
| Malla de WireGuard                       | Cifra todo el tráfico del host                                                                     | Compleja de operar; no ayuda si el host está comprometido                    |
| PKI propia en Deno                       | Sin dependencias externas                                                                          | Reinventar lo que ya hacen Vault y cert-manager                              |

## Consecuencias

A favor:

- El tráfico entre nodos va cifrado y autenticado.
- Un certificado de nodo comprometido solo sirve hasta su siguiente rotación.
- Una CA comprometida no puede suplantar a un par cuyo SPKI está fijado.
- Toda la configuración de mTLS falla cerrada: no hay valores inseguros por defecto (CWE-798).

En contra:

- Rotar certificados obliga a actualizar `ZENITH_PEER_SPKI_PINS` en cada nodo. Lo atenúan certificados de vida
  corta y el comando `mtls:gen-dev`.
- Cuando lo decidí, el pinning en el servidor necesitaba un sidecar en producción (hoy lo hace el interceptor; ver
  la nota del principio).
- Desarrollar en local pide un paso más: ejecutar `mtls:gen-dev` una vez.

Pendiente:

- La rotación de certificados es manual. Un controlador que vigile la CA y actualice `ZENITH_PEER_SPKI_PINS` con
  una recarga de configuración quedaría para otro ADR.

## Verificación

- `tests/unit/mtls-grpc.test.ts` levanta un servidor y un cliente grpc-js reales con certificados de una CA hecha
  con openssl: el par con pines se conecta; el cliente sin pin y el servidor sin pin se rechazan.
- Comprobé en el código los valores por defecto de las rutas de certificados, `ZENITH_TLS_MIN_VERSION`
  (`TLSv1.3` por defecto), el formato `sha256-<base64>` de los pines y los 30 días por defecto de `mtls:gen-dev`.

## Lo que no he comprobado

- Que Deno aplique la versión mínima de TLS que se le pasa al servidor y al cliente.
- La vida de 90 días de los certificados de producción: depende de la CA de cada despliegue, no de Zenith.
- El ADR original decía que el registro de auditoría guarda los certificados de cliente que fallan la validación
  y que los eventos de mTLS (handshakes, avisos de caducidad) salen como logs estructurados por el trait de
  observabilidad. No lo encuentro en `mtls.ts` ni en `mtls.trait.ts`: solo hay avisos por consola al arrancar.
- El JWT en la metadata `auth-header` como segundo factor: no lo encuentro en `grpc.trait.ts`.

## Referencias

- `zenith-backend/src/traits/cluster/mtls.ts`, `mtls.trait.ts` y `grpc.trait.ts`
- `zenith-cli/commands/mtls-gen-dev.ts`
- RFC 5246 (TLS 1.2) y RFC 8446 (TLS 1.3)
- RFC 7469 (Public Key Pinning Extension for HTTP; caducado, pero el formato de pin SPKI se reutiliza)
- OWASP Transport Layer Protection Cheat Sheet
- NIST SP 800-52 Rev. 2 (pautas para elegir, configurar y usar implementaciones de TLS)
