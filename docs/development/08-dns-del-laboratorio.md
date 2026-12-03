---
description: "El dominio interno zen.ll del laboratorio, su CoreDNS y cómo apuntar a él desde el equipo de trabajo."
tipo: guia
---

# ¿Cómo se configura el DNS del laboratorio?

El laboratorio resuelve sus servicios bajo `zen.ll` con un CoreDNS dentro de la VM; el equipo de trabajo lo usa
como servidor DNS o añade las entradas a su archivo `hosts`. La zona está en `lab-infra/docker/configs/zen.ll.zone`.

## Cómo está montado

Elegí `zen.ll` porque `.ll` no es un TLD real: no puede chocar con un nombre del DNS público.

```
Equipo de trabajo (Windows, macOS o Linux)
        │
        │  consulta DNS: postal.zen.ll → ?
        ▼
  CoreDNS (contenedor zenith-coredns en la VM, puerto 53 UDP y TCP)
        │
        ├─ *.zen.ll → responde él mismo (zona autoritativa: registros A, MX y TXT con SPF)
        │
        └─ el resto  → lo reenvía a 1.1.1.1 y, si falla, a 8.8.8.8
```

La configuración está en `lab-infra/docker/configs/`: `Corefile` (las dos zonas) y `zen.ll.zone` (los registros).

## Requisitos

- La VM 902 en marcha, con el contenedor `zenith-coredns` arrancado
  ([Laboratorio](./07-laboratorio.md#procedimiento)).
- Su IP, que es fija: `192.168.14.50`. La pone cloud-init desde `vmStaticIp` en `lab-infra/pulumi/index.ts`, y
  `ZENITH_VM_IP` la repite en `lab-infra/.env`.

La IP está escrita también en `Corefile`, en `zen.ll.zone` y en los puertos de `zenith-coredns` del
`docker-compose.yml`. Si la red del laboratorio es otra, hay que cambiarla en los cinco sitios y reconstruir la
plantilla.

Para comprobar la IP de la VM:

```bash
# En el host de Proxmox:
qm guest cmd 902 network-get-interfaces
# O en la consola de la VM:
ip addr show
```

## Pasos

### Windows: en el adaptador de red

1. Panel de control → Centro de redes → Cambiar configuración del adaptador.
2. Clic derecho en el adaptador → Propiedades.
3. **Protocolo de Internet versión 4 (TCP/IPv4)** → Propiedades.
4. **DNS preferido:** `192.168.14.50`. **DNS alternativo:** `1.1.1.1`.
5. Aceptar.

CoreDNS reenvía todo lo que no es `zen.ll`, así que internet sigue resolviendo con normalidad.

### Windows: con PowerShell

```powershell
# Listar los adaptadores
Get-NetAdapter | Select Name, InterfaceDescription

# DNS del adaptador "Wi-Fi" (cambia el nombre por el tuyo)
Set-DnsClientServerAddress -InterfaceAlias "Wi-Fi" -ServerAddresses ("192.168.14.50", "1.1.1.1")

Resolve-DnsName postal.zen.ll
```

Se deshace con `Set-DnsClientServerAddress -InterfaceAlias "Wi-Fi" -ResetServerAddresses`.

### Linux y macOS

```bash
# Linux (systemd-resolved)
sudo resolvectl dns eth0 192.168.14.50 1.1.1.1
sudo resolvectl domain eth0 zen.ll

# macOS
networksetup -setdnsservers Wi-Fi 192.168.14.50 1.1.1.1
```

## Variantes

### Solo el archivo `hosts`

Sirve para abrir las interfaces web, no para el correo: un archivo `hosts` no tiene registros MX, así que Postal no
puede enviar ni recibir de punta a punta. Para el correo hay que usar el DNS.

```
# C:\Windows\System32\drivers\etc\hosts  (en Linux y macOS, /etc/hosts)
192.168.14.50  postal.zen.ll
192.168.14.50  keycloak.zen.ll
192.168.14.50  zitadel.zen.ll
192.168.14.50  novu.zen.ll
192.168.14.50  rustfs.zen.ll
```

### Toda la red local, desde el router

Si el router usa Unbound (OPNsense, pfSense, o OpenWrt con Unbound), basta con reenviar `zen.ll` al CoreDNS de la
VM. Así se conservan los registros MX y TXT de la zona:

```
server:
  domain-insecure: "zen.ll."     # .ll no existe en la raíz; con DNSSEC activo, la respuesta saldría como falsa
  private-domain: "zen.ll."      # si el router filtra respuestas con IP privadas (private-address)

forward-zone:
  name: "zen.ll."
  forward-addr: 192.168.14.50
```

## Verificación

```bash
dig postal.zen.ll @192.168.14.50          # o: nslookup postal.zen.ll 192.168.14.50
nslookup postal.zen.ll                    # Address: 192.168.14.50
nslookup -type=MX zen.ll                  # zen.ll  mail exchanger = 10 postal.zen.ll
nslookup -type=TXT zen.ll                 # "v=spf1 a mx ip4:192.168.14.50 ~all"
nslookup google.com                       # sigue resolviendo, reenviado por CoreDNS
```

## Servicios y puertos

| Servicio            | Dirección                     | Puerto en la VM |
| ------------------- | ----------------------------- | --------------- |
| Postal (web)        | http://postal.zen.ll:50614    | 50614           |
| Postal (SMTP)       | postal.zen.ll:25614           | 25614           |
| Keycloak            | http://keycloak.zen.ll:8080   | 8080            |
| Zitadel             | http://zitadel.zen.ll:8081    | 8081            |
| Novu (dashboard)    | http://novu.zen.ll:4614       | 4614            |
| Novu (API)          | http://novu.zen.ll:3614       | 3614            |
| RustFS (consola)    | http://rustfs.zen.ll:8615     | 8615            |
| MongoDB             | mongodb://192.168.14.50:53017 | 53017           |
| PostgreSQL (núcleo) | 192.168.14.50:54614           | 54614           |
| ScyllaDB (CQL)      | 192.168.14.50:53042           | 53042           |
| LuxDB (Redis)       | 192.168.14.50:53079           | 53079           |
| OTel (HTTP)         | http://192.168.14.50:43180    | 43180           |

## Correo en `zen.ll`

Un cliente de correo (Thunderbird, Outlook…) envía con una cuenta `<usuario>@zen.ll` a través de `postal.zen.ll`,
puerto `25614`, sin TLS. La recepción se configura en la interfaz web de Postal (http://postal.zen.ll:50614).

El correo no sale a internet: se queda en la red local, así que se puede probar sin tocar dominios reales.

## Lo que no he comprobado

- La configuración de Unbound de arriba en un router con este laboratorio.
