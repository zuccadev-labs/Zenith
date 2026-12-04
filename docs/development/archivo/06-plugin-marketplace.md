---
description: "Diseño del marketplace de plugins que planeé para la fase 4.0 del servicio alojado: formato de paquete, revisión, niveles de confianza y reparto de ingresos."
tipo: explicacion
estado: histórica
---

# Diseño del marketplace de plugins

> **Nota del 2026-11-10.** Describe un servicio alojado (dominios `zenith.io`, regiones, planes, certificaciones,
> equipos de guardia) que no existe. No es una guía de uso: lo vigente está en [Usar Zenith](../../users/README.md).
> Era el diseño de la fase 4.0 y nunca se implementó.

## 1. Objetivos

- **Que se encuentren:** el cliente encuentra plugins revisados.
- **Confianza:** cada plugin va firmado criptográficamente y revisado.
- **Versionado:** versionado semántico y actualizaciones sin sorpresas.
- **Distribución:** ningún cliente hace `npm install` desde un registro cualquiera; los plugins llegan por el
  marketplace.

## 2. Formato del paquete

Un plugin es un único tarball:

```
zenith-plugin-ecommerce-1.4.2.tpz
├── manifest.json       # signed by author (Ed25519)
├── signature.sig       # Ed25519 signature over manifest + code
├── code/
│   ├── plugin.ts
│   └── lib/
│       └── ...
├── README.md
├── LICENSE
├── CHANGELOG.md
├── icon.svg
└── screenshots/
    └── dashboard.png
```

`manifest.json` (la parte firmada, JSON canónico JCS):

```json
{
  "name": "ecommerce",
  "version": "1.4.2",
  "author": {
    "name": "ACME Corp",
    "publicKey": "ed25519:MCowBQYDK2VwAyEA...",
    "contact": "security@acme.com"
  },
  "permissions": [
    "data:read",
    "data:write:Order",
    "data:write:Cart",
    "files:read",
    "files:write",
    "email:send"
  ],
  "endpoints": [
    { "method": "POST", "path": "/cart/add", "scope": "data:write:Cart" },
    { "method": "POST", "path": "/checkout", "scope": "data:write:Order" }
  ],
  "runtime": "deno-v1",
  "engines": { "zenith": ">=1.0.0 <2.0.0" },
  "dependencies": [
    { "name": "@zenith/sdk-typescript", "version": "^1.0.0" }
  ],
  "size": 245760
}
```

## 3. Flujo de publicación

```
1. Author builds the plugin
   zenith-cli plugin build --sign
   → produces ecommerce-1.4.2.tpz

2. Author submits to marketplace
   zenith-cli plugin publish --file ecommerce-1.4.2.tpz
   → uploads to https://marketplace.zenith.io/upload
   → triggers security scan (Trivy, Semgrep, custom)
   → runs in sandbox for 1 hour with synthetic data

3. Automated review (passes 90 % of submissions)
   - SBOM generated
   - No CRITICAL CVEs in dependencies
   - No disallowed imports (npm: blocked)
   - Manifest signature valid
   - Endpoints match scopes requested
   - Memory < 256 MB; CPU < 1 vCPU
   - No file system access outside /tmp
   - No network calls outside the allow-list

4. Human review (for paid plugins or first submission)
   - Security team reviews code
   - Product team reviews UX
   - Legal team reviews license + data handling

5. Approval
   - Plugin signed by Zenith root key (cosign)
   - Listed in marketplace with metadata

6. Customer installs
   zenith-cli plugin install ecommerce
   → downloads from marketplace
   → verifies Zenith signature
   → verifies author's signature
   → mounts in tenant's plugin runtime
```

El paso 4 suponía equipos de seguridad, producto y legal que no existen.

## 4. Interfaz del marketplace

Una aplicación web en `https://marketplace.zenith.io`:

- **Explorar** por categoría (comercio, analítica, IA, herramientas de desarrollo, etc.).
- **Buscar** con texto completo y facetas.
- **Página del plugin:** descripción, capturas, permisos, precio, reseñas.
- **Botón de instalar:** instala en un tenant con un clic.
- **Versiones:** el changelog de cada versión.
- **Seguridad:** el SBOM y la fecha del último análisis.

## 5. Niveles de confianza

| Nivel           | Requisitos                                                  | Visibilidad |
| --------------- | ----------------------------------------------------------- | ----------- |
| **Comunidad**   | Firmado por el autor, revisión automática superada          | Pública     |
| **Verificado**  | Comunidad + revisión humana del código                      | Destacada   |
| **Certificado** | Verificado + SOC 2 + SLA firmado + 99,9 % de disponibilidad | Primera     |
| **Enterprise**  | Plugins a medida, privados de un tenant                     | Privada     |

## 6. Reparto de ingresos (previsto)

- El autor se queda el 70 % de la licencia.
- Zenith, el 30 % (cubre alojamiento, revisión y soporte).
- Pago mensual con Stripe Connect.

## 7. Despliegue por fases

| Fase | Alcance                                        |
| ---- | ---------------------------------------------- |
| 4.0  | Marketplace solo interno; 5 plugins            |
| 4.1  | Marketplace público; 20 plugins revisados      |
| 4.2  | Plugins de pago y reparto de ingresos          |
| 4.3  | Marketplaces privados para clientes Enterprise |

## 8. Preguntas abiertas

- ¿Cómo se resuelven los conflictos de dependencias entre plugins?
- ¿Puede un plugin depender de otro?
- ¿Cómo se rentabilizan los plugins gratuitos (datos, soporte, alojamiento)?
- ¿Cómo se gestionan los cambios incompatibles en las dependencias de un plugin?
