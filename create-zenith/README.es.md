# @zuccadev-labs/create-zenith

[English](./README.md) | **Español**

```bash
npm create @zuccadev-labs/zenith myapp
```

Crea un proyecto de **servidor** de Zenith (la estructura de `zen init`: `zen.config.ts`, `cloud/main.ts`,
`plugins/`, `.env`, `deno.json`, `.gitignore`). El servidor de Zenith corre en Deno, así que este paquete solo
comprueba que Deno 2.4 o posterior está instalado y ejecuta `zen init` desde JSR
(`jsr:@zuccadev-labs/zenith-cli/zen`). Si falta Deno, explica cómo instalarlo; nunca ejecuta un instalador por
su cuenta. Necesita Node 20 o posterior.

Al terminar, el proyecto ya está creado: no hay que volver a ejecutar `zen init` en él (se niega a
sobrescribir). Para los demás comandos, `zen` se instala una vez:
`deno install -g -A --unstable-kv -n zen jsr:@zuccadev-labs/zenith-cli/zen`.

Para una app que habla con un servidor de Zenith, lo que se instala es el SDK de cliente:
`npm install @zuccadev-labs/zenith-client`.

## Licencia

MIT
