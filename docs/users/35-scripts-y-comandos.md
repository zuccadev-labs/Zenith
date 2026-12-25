---
description: "Ejecutar un script o un comando de lectura en el servidor con la master key: qué se admite, qué límites tiene y qué configurar."
tipo: guia
---

# ¿Cómo ejecuto un script o un comando en el servidor?

Con la pieza `runner`, que viene encendida y cuyas rutas son solo para la master key. `POST /runner/execute` corre un
script de TypeScript sin permisos; `POST /shell/exec`, uno de unos pocos comandos de lectura para mirar cómo está la
máquina.

## Un script

```bash
curl -X POST http://localhost:1409/runner/execute \
  -H "X-Parse-Application-Id: miapp" -H "X-Parse-Master-Key: $MASTER" \
  -d '{ "code": "const n: number = 20; postMessage(n * 2)", "timeout": 5000, "memoryMb": 64 }'
# {"output":"40","durationMs":60}
```

- **El resultado** es el primer `postMessage(…)`. Si el script acaba sin llamarlo, `output` llega vacío. Lo que
  escribe en la consola se descarta.
- **Corre en un proceso de Deno propio**, sin permisos: no lee archivos, no abre la red, no lanza programas y no ve
  las variables de entorno del servidor.
- **`timeout`** va de 1 a 300 000 ms (30 000 si no lo dices). Al cumplirse, el proceso se mata y `error` es `timeout`.
- **`memoryMb`** va de 16 a 1024 (128 si no lo dices). Al pasarlo, el proceso se mata y `error` es
  `memory limit exceeded`. La memoria de fuera del montón de V8 (un `Uint8Array`, por ejemplo) solo se vigila en Linux,
  con 128 MB de margen para el propio proceso.

Un script que falla responde 500 con su `error` y el código 141; una petición mal formada, 400.

### En producción

El binario de `zen compile` y la imagen de Docker no llevan Deno dentro ni permiso para lanzar procesos: ahí la ruta
responde 501. Para usarla, arranca el servidor con Deno y el permiso `--allow-run`, y di en `zen.config.ts` qué Deno
corre los scripts si no es el mismo que el servidor:

```ts
export default {
  // …
  runner: { deno: "/usr/local/bin/deno" },
};
```

## Un comando

```bash
curl -X POST http://localhost:1409/shell/exec \
  -H "X-Parse-Application-Id: miapp" -H "X-Parse-Master-Key: $MASTER" \
  -d '{ "command": "tail -n 50 /var/log/miapp/app.log", "timeout": 2000 }'
# {"output":"…","exitCode":0,"durationMs":4,"allowed":true}
```

Los comandos son `ls`, `pwd`, `echo`, `cat`, `head`, `tail`, `grep`, `wc`, `ps`, `df`, `du`, `free`, `uptime`, `date`,
`whoami`, `id`, `uname`, `hostname`, `which`, `whereis`, `stat` y `file`. Cada uno admite solo sus opciones cortas de
lectura (`ls -la`, `head -n 20`, `grep -rn`); una opción o un argumento de más responde 403 con el motivo en `output`.
No hay tuberías, comillas ni variables: la línea se parte por los espacios.

- **Archivos:** los comandos que leen archivos solo ven las carpetas de `shell.roots`, y sin esa lista se rechazan. Un
  enlace que sale de ellas no se sigue. No pongas una carpeta con secretos: la master key podría leerlos.

  ```ts
  shell: { roots: ["/var/log/miapp"] },
  ```

- **Entorno:** el comando no recibe las variables del servidor.
- **Límites:** `timeout` va de 1 a 60 000 ms (10 000 si no lo dices); al cumplirse, el comando se mata y la respuesta
  lleva `exitCode: 124` y `timedOut: true`. La salida se corta en 1 MiB, con `truncated: true`.

`GET /shell/history` devuelve los últimos 100 comandos de ese proceso, con los primeros 4096 caracteres de cada salida.
Se pierde al reiniciar.

## Lo que no he comprobado

- Los comandos en macOS y Windows, cuyas opciones son otras. Las pruebas corren en Linux.
