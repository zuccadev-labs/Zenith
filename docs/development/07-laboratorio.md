---
description: "Cómo se recrea el laboratorio de Zenith (Proxmox, Packer y Docker Compose) con las versiones de noviembre de 2026."
tipo: guia
---

# ¿Cómo se recrea el laboratorio desde cero?

Reconstruyendo la plantilla y volviendo a clonar la VM. Las versiones son las de noviembre de 2026.

El laboratorio está pensado para ser desechable: `start.sh` destruye la VM 902 y la vuelve a clonar desde la
plantilla 901, que Packer construye con el `docker-compose.yml` y el `.env` dentro. Empezar de cero es, por tanto,
**reconstruir la plantilla y volver a clonar**. No hay datos que migrar.

## Requisitos de cómputo

Medidos el 2026-11-10 con todos los servicios recién arrancados y vacíos, en local y con tope de memoria por
contenedor:

| Grupo            | Servicios                                                                            | RAM medida en reposo |
| ---------------- | ------------------------------------------------------------------------------------ | -------------------- |
| Bases de datos   | MongoDB 9, PostgreSQL ×3, MariaDB, ScyllaDB (reserva fija 512 MB), SurrealDB, Qdrant | ~1,6 GB              |
| Mensajería e IoT | EMQX, RabbitMQ, LuxDB                                                                | ~0,4 GB              |
| IAM              | Keycloak (~550 MB), Zitadel y su login                                               | ~0,85 GB             |
| Notificaciones   | Novu API, worker, ws, dashboard                                                      | ~0,8–1,2 GB          |
| Correo y resto   | Postal web y worker, RustFS, OTel, CoreDNS                                           | ~0,4 GB              |
| **Total**        |                                                                                      | **~4 GB en reposo**  |

Hay que sumar el backend de Zenith (~0,5 GB), el sistema y Docker (~1 GB) y el margen para carga: Keycloak, Novu
y Scylla crecen claramente con uso.

**Imágenes:** ~16 GB. Las tres de Novu ocupan casi 7.

|       | Mínimo (funciona) | Recomendado (lo que se aprovisiona) |
| ----- | ----------------- | ----------------------------------- |
| vCPU  | 4                 | 6                                   |
| RAM   | 12 GB             | 16 GB                               |
| Disco | 60 GB (justo)     | 100 GB                              |

Desde el 2026-12-01 el código aprovisiona lo recomendado: 6 vCPU y 16 GB en `lab-infra/pulumi/index.ts` (VM 902) y
en la plantilla de Packer (`lab-infra/packer/zenith-lab.pkr.hcl`), y 100 GB de disco en Pulumi. El disco de la
plantilla sigue siendo el de 60 GB de la imagen base; Pulumi agranda el del clon a 100 GB y cloud-init debería
agrandar la partición raíz en el primer arranque. No lo he comprobado todavía en el Proxmox del laboratorio:
después de `./start.sh`, `df -h /` en la VM tiene que dar ~100 GB.

**Disco:** con 60 GB el sistema y las imágenes ya ocupan ~20 GB. Una actualización descarga las imágenes nuevas
antes de borrar las viejas, y los datos y logs crecen.

## Qué se probó y se corrigió antes de recrearlo

Levanté todos los servicios en local, con volúmenes vacíos y las versiones nuevas, fase por fase:

- **MariaDB 12:** no incluye `mysqladmin`. El healthcheck fallaba, así que Postal no arrancaba y
  `zenith-lab-init` esperaba para siempre. Ahora se usan `healthcheck.sh` y `mariadb-admin`.
- **Qdrant y SurrealDB:** no traen `wget`, así que sus healthchecks nunca pasaban. Ahora se usan `/dev/tcp` y
  `surreal is-ready`.
- **EMQX 6:**
  - aceptaba conexiones MQTT anónimas (`EMQX_ALLOW_ANONYMOUS` era de EMQX 4). Ahora tiene autenticador de
    usuario y contraseña;
  - el healthcheck pasa a usar `/status`.
- **Zitadel:**
  - el healthcheck asumía TLS;
  - el login enviaba un `Host` distinto del dominio de la instancia.
- **Keycloak:** `KC_BOOTSTRAP_ADMIN_*` sustituye a `KEYCLOAK_ADMIN`, que está obsoleta.
- **LuxDB:** imagen oficial 0.37.1. El clon 0.12.1 no tenía `BRPOPLPUSH`, así que el worker de Novu no podía
  tomar trabajos. Ahora exige `LUX_PASSWORD` (variable nueva del `.env`), y Novu usa la base 0.
- **Comprobaciones con éxito:**
  - Postal 3.3.7 con MariaDB 12.3 y RabbitMQ 4.4: inicializa, crea su usuario administrador y su worker arranca;
  - Novu 3.19: sano, sin errores de cola;
  - CoreDNS 1.15 resuelve `zen.ll` y los nombres externos.

Después de esa prueba, Dependabot (grupo `lab-images`) subió en el compose MariaDB a 13.0.2, Postal a 3.4.0 y Novu
a 3.20.0.

## Credenciales MQTT de los dispositivos

EMQX no acepta conexiones anónimas. Un dispositivo se conecta con su `deviceId` como usuario y su token de
dispositivo como contraseña, y EMQX se lo pregunta a Zenith por HTTP:

| Qué                                                        | Ruta de Zenith                                                                  | Respuesta                                                                                                          |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Autenticación (`EMQX_AUTHENTICATION`, primer autenticador) | `POST <ZENITH_IOT_MQTT_URL>/iot/mqtt/auth` con `{username, password, clientid}` | `{"result": "allow"}` si el token es el del dispositivo, `deny` si no, `ignore` si el usuario no es un dispositivo |
| Autorización de temas (`EMQX_AUTHORIZATION__SOURCES`)      | `POST <ZENITH_IOT_MQTT_URL>/iot/mqtt/acl` con `{username, topic, action}`       | `allow` solo para los temas del propio dispositivo, `deny` para el resto, `ignore` si no es un dispositivo         |

- **El token.** `POST /iot/devices` lo devuelve una sola vez, en `deviceToken` (256 bits aleatorios); Zenith guarda
  solo su SHA-256 en `deviceTokenHash` y lo compara en tiempo constante. `POST /iot/devices/:deviceId/token` emite
  uno nuevo y deja sin valor el anterior. Las dos rutas son `master`.
- **Los temas.** Los de `sdk/arduino`: el dispositivo publica en `zenith/{telemetry,status,alerts}/{ns}/{deviceId}`
  y se suscribe a `zenith/commands/{ns}/{deviceId}`. Nada más, y ningún comodín. Lo que no tiene regla se deniega
  (`EMQX_AUTHORIZATION__NO_MATCH=deny`).
- **El secreto compartido.** Las dos rutas son `public` para el router (EMQX no tiene sesión ni master key), pero
  exigen la cabecera `Zen-MQTT-Secret` con el valor de `ZENITH_IOT_MQTT_SECRET`, el mismo en el `.env` del
  laboratorio y en el entorno de Zenith. En producción, sin esa variable, responden 503; en desarrollo funcionan
  sin ella y lo avisan. EMQX manda también `X-Parse-Application-Id` con `ZENITH_APP_ID`.
- **Límites.** Tras 10 fallos de un mismo dispositivo en un minuto, Zenith lo deniega sin mirar el token durante el
  resto de la ventana (en memoria, por réplica). Las llamadas de EMQX a `/iot/mqtt/*` con el secreto compartido no
  cuentan en el límite general por IP del servidor (100 por minuto, `core/pipeline.ts`): todas llegan desde la IP
  del broker, y una flota que se reconecta a la vez recibiría 429. Sin el secreto (en desarrollo, sin
  `ZENITH_IOT_MQTT_SECRET`) sí cuentan.
- **Cuentas de servicio.** Un usuario que no es un dispositivo recibe `ignore` y EMQX prueba su base de datos
  propia (el segundo autenticador). Esas cuentas necesitan reglas en la autorización de EMQX o `is_superuser`.

Lo probé el 2026-12-01 con EMQX 6.3.3 y la configuración del compose, contra las rutas del trait: el dispositivo
con su token conecta y publica en su tema de telemetría, recibe `not authorized` al publicar en el de otro
dispositivo, y un token erróneo, un usuario desconocido o una conexión anónima no conectan. No lo he probado en la
VM del laboratorio con un ESP32.

## Procedimiento

1. **Comprobar `lab-infra/.env`.** Debe tener todas las variables de `.env.example`, incluidas `LUX_PASSWORD`,
   `ZENITH_IOT_MQTT_URL` y `ZENITH_IOT_MQTT_SECRET` (este último, también en el entorno de Zenith).
   Comprueba la interpolación sin arrancar nada:
   ```bash
   docker compose --env-file lab-infra/.env -f lab-infra/docker/docker-compose.yml config -q
   ```
2. **Reconstruir la plantilla 901** (copia el compose y el `.env` nuevos y descarga las imágenes nuevas):
   ```bash
   cd lab-infra/packer && packer build .
   ```
3. **Recrear la VM 902** desde la plantilla. `start.sh` destruye la anterior junto con sus discos, así que los
   volúmenes empiezan vacíos:
   ```bash
   cd lab-infra && ./start.sh
   ```
4. **Primer arranque.** `zenith-lab-init.service` inicializa Postal (base de datos y usuario administrador) una
   sola vez y deja `/opt/zenith-lab/.ansible-init-done`.
5. **Verificar:** `./qa-check.sh`.

Si la VM sigue existiendo y solo se quieren vaciar sus datos, en la VM:

```bash
cd /opt/zenith-lab && docker compose down -v
sudo rm /opt/zenith-lab/.ansible-init-done
docker compose --env-file .env up -d
sudo systemctl start zenith-lab-init
```

`down -v` borra **todos** los volúmenes del laboratorio, y no se puede deshacer.

## Secretos del laboratorio

Hasta el 2026-12-07, `lab-infra/.env.example` llevaba los valores reales del `.env` del laboratorio (PostgreSQL,
RustFS, Zitadel, Keycloak, Postal, Novu), y SurrealDB y Qdrant usaban las contraseñas por defecto escritas en
`docker-compose.yml`. Como el repositorio es público, hay que darlos por expuestos.

- `.env.example` ya solo lleva `CHANGE_ME`, y `tools/check-env-examples.sh` (en el pre-push y en el CI) falla si un
  `*.env.example` vuelve a tener un valor en una contraseña, secreto o clave.
- `docker-compose.yml` ya no tiene contraseñas por defecto: si falta `SURREAL_PASS`, `QDRANT_API_KEY` o
  `EMQX_ADMIN_PASS`, no arranca.
- **Para rotarlos**, en la VM: `sudo lab-infra/rotate-secrets.sh /opt/zenith-lab`. Guarda una copia del `.env` (0600),
  genera valores nuevos, los aplica dentro de cada servicio (una base de datos guarda la contraseña de su usuario hasta
  que se cambia) y recrea los contenedores. No imprime ningún valor.
- **A mano:** `ZITADEL_MASTERKEY` y `NOVU_STORE_ENCRYPTION_KEY` cifran datos guardados, así que cambiarlas pide una
  instancia nueva de Zitadel o volver a introducir las integraciones de Novu. Los primeros administradores de Zitadel,
  Keycloak y Postal solo leen su contraseña al crear la instancia: se cambian en cada consola.

## Lo que no he comprobado

El laboratorio con las versiones que fija hoy `lab-infra/docker/docker-compose.yml` (MariaDB 13.0.2, Postal 3.4.0,
Novu 3.20.0): la lista de comprobaciones de arriba es de las versiones anteriores.
