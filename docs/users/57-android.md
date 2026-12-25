---
description: "Usar Zenith desde una app Android en Kotlin con el SDK oficial de Parse: sesión, datos, almacén local, LiveQuery y push."
tipo: guia
---

# ¿Cómo uso Zenith en una app Android?

Con el [SDK de Parse para Android](https://github.com/parse-community/Parse-SDK-Android), el mismo que usarías con Parse
Server. Le das la dirección de tu Zenith y el resto del código no cambia. Esta guía usa la versión 4.4.0, que pide
Android 5.0 (API 21) o posterior.

## Instalarlo

Se publica en JitPack:

```kotlin title="settings.gradle.kts"
dependencyResolutionManagement {
    repositories {
        google()
        mavenCentral()
        maven { url = uri("https://jitpack.io") }
    }
}
```

```kotlin title="app/build.gradle.kts"
dependencies {
    implementation("com.github.parse-community.Parse-SDK-Android:parse:4.4.0")
    implementation("com.github.parse-community.Parse-SDK-Android:coroutines:4.4.0") // suspendFind() y parecidas
    implementation("com.github.parse-community:ParseLiveQuery-Android:1.2.2") {
        exclude(group = "com.github.parse-community.Parse-SDK-Android") // pide una versión antigua del SDK
    }
}
```

```kotlin title="App.kt"
class App : Application() {
    override fun onCreate() {
        super.onCreate()
        Parse.initialize(
            Parse.Configuration.Builder(this)
                .applicationId("miapp")
                .server("https://api.ejemplo.com/") // con la barra final
                .enableLocalDataStore() // si vas a usar pin()
                .build(),
        )
    }
}
```

Registra la clase en el manifiesto (`android:name=".App"`) y pide el permiso `android.permission.INTERNET`. No hace
falta `clientKey`. La master key nunca va en la app.

Desde el emulador, tu ordenador es `http://10.0.2.2:1409/`. Android bloquea HTTP sin cifrar: para desarrollo añade
`android:usesCleartextTraffic="true"` a `<application>`, y quítalo antes de publicar.

## Usuarios y datos

```kotlin
val user = ParseUser().apply {
    username = "eva"
    email = "eva@ejemplo.com" // obligatorio en Zenith
    setPassword("una frase larga")
}
user.signUpInBackground { e -> if (e != null) mostrar(e) }

ParseUser.logInInBackground("eva", "una frase larga") { sesion, e -> }
```

```kotlin
val nota = ParseObject("Note").apply { put("title", "Hola") }
nota.saveInBackground()

lifecycleScope.launch {
    val notas = ParseQuery.getQuery<ParseObject>("Note").whereEqualTo("title", "Hola").suspendFind()
}
```

Las clases se crean antes en el servidor ([Objetos](./02-objetos.md)), y un objeto sin ACL es solo de quien lo crea.
Los usuarios anónimos de Parse no existen en Zenith ([Usuarios](./04-usuarios-y-sesiones.md#usuarios-anónimos)).

## Sin conexión

Funciona el almacén local de Parse, con `enableLocalDataStore()`:

```kotlin
nota.pinInBackground()
ParseQuery.getQuery<ParseObject>("Note").fromLocalDatastore().findInBackground { notas, e -> }
nota.saveEventually() // sale cuando haya red, también tras reiniciar la app
```

## Cambios en tiempo real

El cliente de LiveQuery no manda el App ID en las cabeceras, así que va en la dirección:

```kotlin
val live = ParseLiveQueryClient.Factory.getClient(URI("wss://api.ejemplo.com/livequery?appId=miapp"))
val avisos = live.subscribe(ParseQuery.getQuery<ParseObject>("Note").whereEqualTo("title", "Hola"))
avisos.handleEvents { _, evento, nota -> } // CREATE, ENTER, UPDATE, LEAVE, DELETE. No llega en el hilo de la interfaz
```

Hace falta una sesión iniciada: sin ella, `subscribe` da el error 209. Llama a `live.connectIfNeeded()` al volver a
primer plano.

:::warning[LiveQuery con el almacén local encendido]
Si la app crea un objeto que entra en su propia suscripción, el aviso puede llegar antes que la respuesta de `save()`.
El SDK 4.4.0 falla entonces con «Attempted to change an objectId to one that's already known to the Offline Store»,
aunque el objeto **sí se ha guardado**. Es un fallo del SDK, no de Zenith. No repitas el guardado: pide el objeto otra
vez. O no actives `enableLocalDataStore()` en las apps que usan LiveQuery.
:::

## Notificaciones push

El dispositivo se da de alta con su `ParseInstallation`, con sesión o sin ella:

```kotlin
FirebaseMessaging.getInstance().token.addOnSuccessListener { token ->
    ParseInstallation.getCurrentInstallation().apply {
        deviceToken = token
        saveInBackground()
    }
}
ParsePush.subscribeInBackground("noticias")
```

El token cambia de vez en cuando: repite ese guardado en `onNewToken` de tu `FirebaseMessagingService`. Prepara antes
Firebase en la app ([guía de Google](https://firebase.google.com/docs/cloud-messaging/android/client)) y engine-push en
el servidor ([Notificaciones push](./32-push.md)).

:::note[Diferente de Parse]
Parse Server mete el aviso en un campo `data` que leen `ParseFirebaseMessagingService` y `ParsePushBroadcastReceiver`.
Zenith lo entrega con engine-push, que no usa ese formato, así que esas dos clases lo ignoran. Muestra el aviso desde tu
propio `FirebaseMessagingService`.
:::

## Volver a la app con un enlace

Para que el usuario entre en tu web y vuelva a la app con la sesión abierta, la web abre un enlace de la app con un
[código de traspaso](./04-usuarios-y-sesiones.md#pasar-la-sesión-a-otra-web), y la app lo canjea con
`POST /account/handoff/redeem`. El `sessionToken` de la respuesta va a `ParseUser.becomeInBackground(token)`. El
enlace se declara con un `intent-filter`
([guía de Android](https://developer.android.com/training/app-links/deep-linking)).

## Lo que no he comprobado

- **Un teléfono de verdad**, la entrega de un aviso por FCM y el enlace de vuelta a la app.
- **Sí está probado**, con el SDK 4.4.0 en un emulador de Android 17 contra un Zenith real: instalación sin sesión y sus
  canales, registro, inicio y cierre de sesión, guardar, incrementar, buscar, `pin`, `saveEventually`,
  `deleteEventually` y LiveQuery.
