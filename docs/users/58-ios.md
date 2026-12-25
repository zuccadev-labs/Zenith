---
description: "Usar Zenith desde una app iOS en Swift con el SDK oficial de Parse: sesión, datos, almacén local, LiveQuery y push."
tipo: guia
---

# ¿Cómo uso Zenith en una app iOS?

Con el [SDK de Parse para Apple](https://github.com/parse-community/Parse-SDK-iOS-OSX), el mismo que usarías con Parse
Server. Le das la dirección de tu Zenith y el resto del código no cambia. Esta guía usa la versión 7.1.0, que pide
iOS 15 o posterior.

:::warning[El código Swift de esta página no se ha ejecutado]
No tengo un Mac. Sale de la documentación y del código del SDK. Lo que sí está probado contra un Zenith real son las
peticiones que hace el SDK ([detalle](#lo-que-no-he-comprobado)).
:::

## Instalarlo

En Xcode, **File > Add packages…** con esta dirección, y elige los productos `ParseObjC` y `ParseLiveQuery`:

```text
https://github.com/parse-community/Parse-SDK-iOS-OSX
```

```swift title="AppDelegate.swift"
import ParseCore

func application(_ application: UIApplication,
                 didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
    Parse.initialize(with: ParseClientConfiguration {
        $0.applicationId = "miapp"
        $0.server = "https://api.ejemplo.com"
        $0.isLocalDatastoreEnabled = true // si vas a usar pin
    })
    return true
}
```

No hace falta `clientKey`. La master key nunca va en la app. iOS bloquea HTTP sin cifrar: para probar con
`http://localhost:1409` en el simulador, permite la red local en `Info.plist` (`NSAllowsLocalNetworking`, dentro de
`NSAppTransportSecurity`).

## Usuarios y datos

```swift
let user = PFUser()
user.username = "eva"
user.email = "eva@ejemplo.com" // obligatorio en Zenith
user.password = "una frase larga"
user.signUpInBackground { ok, error in }

PFUser.logInWithUsername(inBackground: "eva", password: "una frase larga") { user, error in }
```

```swift
let nota = PFObject(className: "Note")
nota["title"] = "Hola"
nota.saveInBackground()

let consulta = PFQuery(className: "Note")
consulta.whereKey("title", equalTo: "Hola")
consulta.findObjectsInBackground { notas, error in }
```

Las clases se crean antes en el servidor ([Objetos](./02-objetos.md)), y un objeto sin ACL es solo de quien lo crea.
Los usuarios anónimos de Parse no existen en Zenith ([Usuarios](./04-usuarios-y-sesiones.md#usuarios-anónimos)).

## Sin conexión

Con `isLocalDatastoreEnabled`, el almacén local es el de Parse:

```swift
nota.pinInBackground()
consulta.fromLocalDatastore()
nota.saveEventually() // sale cuando haya red, también si se cierra la app
```

## Cambios en tiempo real

El cliente de LiveQuery no manda el App ID en las cabeceras, así que va en la dirección. No uses `Client()` a secas,
que se conecta a la raíz del servidor:

```swift
import ParseLiveQuery

let live = ParseLiveQuery.Client(server: "wss://api.ejemplo.com/livequery?appId=miapp")
let avisos = live.subscribe(PFQuery(className: "Note").whereKey("title", equalTo: "Hola"))
avisos.handle(Event.created) { _, nota in } // también .entered, .updated, .left y .deleted
```

Hace falta una sesión iniciada: sin ella, `subscribe` da el error 209. Si usas también el almacén local, lee
[el aviso de Android](./57-android.md#cambios-en-tiempo-real): el SDK de Apple tiene la misma comprobación.

## Notificaciones push

Activa **Push Notifications** en las capacidades del proyecto. El dispositivo se da de alta con su `PFInstallation`,
con sesión o sin ella:

```swift
UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .badge, .sound]) { ok, _ in
    if ok { DispatchQueue.main.async { UIApplication.shared.registerForRemoteNotifications() } }
}

func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) {
    let instalacion = PFInstallation.current()
    instalacion?.setDeviceTokenFrom(token)
    instalacion?.addUniqueObject("noticias", forKey: "channels")
    instalacion?.saveInBackground()
}
```

La entrega la hace engine-push, que necesita tu clave de APNs ([Notificaciones push](./32-push.md)).

## Volver a la app con un enlace

Para que el usuario entre en tu web y vuelva a la app con la sesión abierta, abre la web con
[`ASWebAuthenticationSession`](https://developer.apple.com/documentation/authenticationservices/aswebauthenticationsession).
La web termina en un enlace de tu app con un
[código de traspaso](./04-usuarios-y-sesiones.md#pasar-la-sesión-a-otra-web), y la app lo canjea con
`POST /account/handoff/redeem`. El `sessionToken` de la respuesta va a `PFUser.become(inBackground:)`.

## Lo que no he comprobado

- **El código Swift**, ni en un simulador ni en un iPhone, y la entrega por APNs.
- **Sí está probado**, con las mismas peticiones que construye el SDK 7.1.0: registro, inicio y cierre de sesión,
  guardar, incrementar, buscar, contar, borrar, lotes y alta de la instalación. LiveQuery manda el mismo mensaje
  `connect` que el cliente de Android, que sí [está probado](./57-android.md#lo-que-no-he-comprobado).
