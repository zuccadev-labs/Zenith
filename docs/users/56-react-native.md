---
description: "Usar el SDK de cliente de Zenith en React Native y Expo: sesión, trabajo sin conexión, LiveQuery, token de push y volver a la app con un enlace."
tipo: guia
---

# ¿Cómo uso Zenith en React Native o Expo?

Con el mismo SDK de cliente que en la web. Solo hay que darle dónde guardar la sesión, porque un teléfono no tiene
`localStorage`. Los comandos de esta guía son de Expo 58; en React Native sin Expo cambia la instalación, no el código.

## Instalarlo

```bash
npx create-expo-app@latest miapp --template blank-typescript
cd miapp
npx expo install @zuccadev-labs/zenith-client @react-native-async-storage/async-storage expo-crypto
```

```ts title="zenith.ts"
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Crypto from "expo-crypto";
import { Zenith, ZenithStorage } from "@zuccadev-labs/zenith-client";
import { AsyncStorageOfflineStore, ZenithOffline } from "@zuccadev-labs/zenith-client/offline";

globalThis.crypto ??= Crypto as unknown as typeof globalThis.crypto; // React Native no trae crypto
ZenithStorage.setController(AsyncStorage); // antes de initialize
Zenith.initialize({ appId: "miapp", serverURL: "https://api.ejemplo.com" });

export const offline = new ZenithOffline({ store: new AsyncStorageOfflineStore(AsyncStorage) });
```

Importa `zenith.ts` una vez, al principio de `App.tsx`. Si tu app no trabaja sin conexión, quita las dos líneas de
`offline`.

- **`globalThis.crypto`** da números aleatorios seguros al identificador de la instalación, que sirve para que el
  servidor reconozca este dispositivo.
- **AsyncStorage no cifra.** Si la sesión debe ir en el llavero del sistema, pasa a `setController` un objeto con
  `getItem`, `setItem`, `removeItem` y `clear` sobre [`expo-secure-store`](https://docs.expo.dev/versions/latest/sdk/securestore/).
  Sus claves solo admiten letras, números, `.`, `-` y `_`: cambia las barras de las del SDK.
- **La sesión por cookie** (`persist: "cookie"`) es solo para navegadores.
- **Desde el emulador de Android**, tu ordenador es `http://10.0.2.2:1409`. En un teléfono, usa la IP de tu ordenador.

## Saber quién ha entrado

AsyncStorage es asíncrono, así que al arrancar pregunta con `currentAsync()` y no con `current()`:

```tsx title="App.tsx"
import { useEffect, useState } from "react";
import { Zenith, ZenithUser } from "@zuccadev-labs/zenith-client";
import "./zenith";

export default function App() {
  const [user, setUser] = useState<ZenithUser | null | undefined>(undefined); // undefined: aún no se sabe
  useEffect(() => {
    const leer = () => void ZenithUser.currentAsync().then(setUser);
    leer();
    return Zenith.onSessionChange(leer);
  }, []);
  if (user === undefined) return null;
  return user ? <Inicio /> : <Entrar />;
}
```

`ZenithUser.logIn`, `ZenithObject`, `ZenithQuery` y lo demás se usan igual que en la web
([Objetos](./02-objetos.md), [Consultas](./03-consultas.md)).

## Sin conexión

`offline` funciona como en [Sin conexión](./55-sin-conexion.md). Lo único propio del teléfono es que no hay un evento
del navegador que avise de que volvió la red. La cola lo intenta sola, como mucho cada minuto. Para que salga al
momento, avísala tú con [`@react-native-community/netinfo`](https://docs.expo.dev/versions/latest/sdk/netinfo/):

```ts
NetInfo.addEventListener((red) => {
  if (red.isConnected) void offline.flush();
});
```

## Cambios en tiempo real

[LiveQuery](./08-livequery.md) funciona sin configurar nada. El sistema corta el socket cuando la app pasa a segundo
plano, y el SDK reconecta al volver. `offline.follow` vuelve a pedir la respuesta entera en cada reconexión, así que
es la forma más sencilla de no perderse nada:

```ts
const { stop } = offline.follow(new ZenithQuery("Todo").equalTo("done", false), "pendientes");
```

## Notificaciones push

Zenith envía con FCM y APNs directamente, así que necesita el token del dispositivo (`getDevicePushTokenAsync`), no el
de Expo (`getExpoPushTokenAsync`).

```bash
npx expo install expo-notifications
```

```ts title="push.ts"
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";
import { ZenithInstallation } from "@zuccadev-labs/zenith-client";

const guardar = ({ type, data }: Notifications.DevicePushToken) =>
  ZenithInstallation.save({
    deviceType: Platform.OS === "ios" ? "ios" : "android",
    deviceToken: data,
    pushType: type === "ios" ? "apns" : "fcm",
    channels: ["noticias"],
  });

export async function registrarPush() {
  if (Platform.OS === "android") { // sin un canal, Android 13 no pregunta
    await Notifications.setNotificationChannelAsync("default", {
      name: "Avisos",
      importance: Notifications.AndroidImportance.DEFAULT,
    });
  }
  if (!(await Notifications.requestPermissionsAsync()).granted) return;
  await guardar(await Notifications.getDevicePushTokenAsync());
  Notifications.addPushTokenListener((token) => void guardar(token)); // el token cambia de vez en cuando
}
```

Llama a `registrarPush()` después de iniciar sesión: así la instalación es también del usuario y le llegan los envíos
por rol o segmento. Necesitas una _development build_ ([Expo](https://docs.expo.dev/push-notifications/push-notifications-setup/)),
tus credenciales de Firebase y APNs, y engine-push en el servidor ([Notificaciones push](./32-push.md)).

## Entrar en tu web y volver a la app

Si tus usuarios ya entran en una web tuya, la app puede abrir esa web y recibir la sesión con un
[código de traspaso](./04-usuarios-y-sesiones.md#pasar-la-sesión-a-otra-web). Así Google, Apple, las llaves de acceso y
el segundo factor se hacen una sola vez, en la web. El servidor necesita `handoff: true`.

```json title="app.json"
{ "expo": { "scheme": "miapp" } }
```

```bash
npx expo install expo-web-browser
```

```ts title="entrar.ts"
import * as Crypto from "expo-crypto";
import * as WebBrowser from "expo-web-browser";
import { ZenithUser } from "@zuccadev-labs/zenith-client";

const url64 = (s: string) => s.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export async function entrarConLaWeb() {
  // El verificador no sale del teléfono: quien robe el enlace no puede usar el código.
  const codeVerifier = url64(btoa(String.fromCharCode(...Crypto.getRandomBytes(32))));
  const reto = url64(
    await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, codeVerifier, {
      encoding: Crypto.CryptoEncoding.BASE64,
    }),
  );
  const state = Crypto.randomUUID();
  const res = await WebBrowser.openAuthSessionAsync(
    `https://app.ejemplo.com/entrar-en-la-app?reto=${reto}&state=${state}`,
    "miapp://entrar",
  );
  if (res.type !== "success") return null; // cerró el navegador
  const vuelta = new URLSearchParams(res.url.split("?")[1]);
  if (vuelta.get("state") !== state) return null; // no es la respuesta a esta petición
  return await ZenithUser.redeemHandoff(vuelta.get("code")!, codeVerifier);
}
```

`ZenithUser.createHandoffVerifier()` hace lo mismo en la web, pero usa `crypto.subtle`, que React Native no tiene. Tu
web, con la sesión abierta, termina así:

```ts title="En https://app.ejemplo.com/entrar-en-la-app"
const { reto, state } = Object.fromEntries(new URLSearchParams(location.search));
boton.onclick = async () => { // que la persona confirme: «Entrar en la app como Ana»
  const { code } = await ZenithUser.handoff(reto);
  location.href = `miapp://entrar?code=${code}&state=${encodeURIComponent(state)}`;
};
```

### Abrir un enlace que pide sesión

Si alguien toca `miapp://pedido/42` sin haber entrado, guarda el enlace, pídele que entre y ábrelo después:

```ts
const enlace = Linking.useLinkingURL(); // de expo-linking; también da el que abrió la app
useEffect(() => {
  if (enlace && user) abrirPantalla(Linking.parse(enlace));
}, [enlace, user]);
```

## Lo que no he comprobado

- **Un iPhone, un teléfono Android y Expo Go**, ni la entrega de un aviso por FCM o APNs. El código de `push.ts` y de
  `entrar.ts` solo ha pasado el comprobador de tipos.
- **Sí está probado**, con Expo 58 compilado en modo _release_ en un emulador de Android 17 contra un Zenith real:
  registro, instalación, guardar y buscar, LiveQuery, guardar en modo avión, cerrar la app, abrirla sin red y que la
  escritura salga al volver la conexión. También el canje del código de traspaso al volver con un enlace `miapp://`.
