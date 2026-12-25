---
description: "Usar Zenith desde una app Flutter con el SDK oficial de Parse: sesión, datos, LiveQuery y push."
tipo: guia
---

# ¿Cómo uso Zenith en una app Flutter?

Con el [SDK de Parse para Flutter](https://github.com/parse-community/Parse-SDK-Flutter), el mismo que usarías con Parse
Server. Esta guía usa `parse_server_sdk_flutter` 10.7.0, que pide Flutter 3.38 o posterior.

```bash
flutter pub add parse_server_sdk_flutter
```

## Conectarlo

```dart title="main.dart"
import 'dart:io';
import 'package:flutter/widgets.dart';
import 'package:parse_server_sdk_flutter/parse_server_sdk_flutter.dart';

final cabeceras = <String, String>{};

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await Parse().initialize(
    'miapp',
    'https://api.ejemplo.com', // sin barra final
    liveQueryUrl: 'wss://api.ejemplo.com/livequery?appId=miapp',
    autoSendSessionId: true,
    clientCreator: ({required bool sendSessionId, SecurityContext? securityContext}) =>
        ParseHTTPClient(sendSessionId: sendSessionId, securityContext: securityContext)
          ..additionalHeaders = cabeceras,
  );
  final instalacion = await ParseInstallation.currentInstallation();
  cabeceras['X-Parse-Installation-Id'] = instalacion.installationId!;
  runApp(const MiApp());
}
```

- **`autoSendSessionId: true`** manda la sesión en cada petición. Sin él, el usuario no ve sus propios datos.
- **La cabecera `X-Parse-Installation-Id`** la mandan los demás SDK de Parse, y este no. Zenith la necesita para saber
  que una instalación es de este dispositivo.
- **`?appId=`** va en la dirección de LiveQuery porque el SDK no lo manda en las cabeceras.

La master key nunca va en la app. Desde el emulador de Android, tu ordenador es `http://10.0.2.2:1409`.

## Usuarios y datos

```dart
final alta = await ParseUser('eva', 'una frase larga', 'eva@ejemplo.com').signUp(); // el correo es obligatorio
final entrada = await ParseUser('eva', 'una frase larga', null).login();
if (!entrada.success) print(entrada.error?.message);
```

```dart
final nota = ParseObject('Note')..set('title', 'Hola');
await nota.save();

final consulta = QueryBuilder<ParseObject>(ParseObject('Note'))..whereEqualTo('title', 'Hola');
final respuesta = await consulta.query();
final notas = respuesta.results ?? [];
```

Las clases se crean antes en el servidor ([Objetos](./02-objetos.md)), y un objeto sin ACL es solo de quien lo crea.
Los usuarios anónimos de Parse no existen en Zenith ([Usuarios](./04-usuarios-y-sesiones.md#usuarios-anónimos)).

## Cambios en tiempo real

```dart
final live = LiveQuery();
final avisos = await live.client.subscribe(consulta);
avisos.on(LiveQueryEvent.create, (nota) => print(nota.get('title')));
avisos.on(LiveQueryEvent.leave, (nota) {});
live.client.unSubscribe(avisos);
```

Hace falta una sesión iniciada: sin ella, la suscripción da el error 209.

## Notificaciones push

Prepara Firebase con [FlutterFire](https://firebase.google.com/docs/flutter/setup) y guarda el token en la instalación,
con sesión o sin ella:

```dart
Future<void> guardarToken(String? token) async {
  if (token == null) return;
  final instalacion = await ParseInstallation.currentInstallation();
  instalacion.set('deviceToken', token);
  instalacion.set('pushType', 'fcm');
  await instalacion.save();
  await instalacion.subscribeToChannel('noticias');
}

await guardarToken(await FirebaseMessaging.instance.getToken());
FirebaseMessaging.instance.onTokenRefresh.listen(guardarToken);
```

El token de Firebase sirve también en iOS si subes tu clave de APNs a Firebase: por eso `pushType` es `fcm` en los dos.

:::note[Diferente de Parse]
`ParsePush` lee el aviso de un campo `data` que Parse Server rellena. Zenith lo entrega con engine-push, que no usa ese
formato. Muestra el aviso desde `FirebaseMessaging.onMessage`.
:::

## Volver a la app con un enlace

Para que el usuario entre en tu web y vuelva a la app con la sesión abierta, la web abre un enlace de la app con un
[código de traspaso](./04-usuarios-y-sesiones.md#pasar-la-sesión-a-otra-web), y la app lo canjea con
`POST /account/handoff/redeem`. El enlace lo recibe la app como explica
[la guía de Flutter](https://docs.flutter.dev/ui/navigation/deep-linking). El `sessionToken` de la respuesta va a
`ParseUser.getCurrentUserFromServer(token)`.

## Lo que no he comprobado

- **Una app Flutter en un teléfono**, ni la entrega de un aviso por FCM o APNs.
- **Sí está probado** contra un Zenith real, con `parse_server_sdk` 9.7.1 (la parte de Dart, que hace las peticiones) en
  Dart 3.14: registro, inicio y cierre de sesión, guardar, cambiar, buscar, borrar, LiveQuery, y la instalación y sus
  canales sin sesión y con ella.
