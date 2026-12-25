import { ApiError } from "../api/client";
import { defineTexts, type Translate } from "./index";

export const coreTexts = defineTexts({
  signIn: "Sign in",
  signInHint: "Use the account your team gave you for this dashboard.",
  user: "User",
  password: "Password",
  code: "One-time code",
  codeHint: "The 6 digits your authenticator app shows now.",
  verify: "Verify code",
  back: "Back",
  signOut: "Sign out",
  badCredentials: "The user or the password is not right.",
  badCode: "That code is not valid. Wait for the next one and try again.",
  rateLimited: "Too many attempts. Try again in {seconds, plural, one {# second} other {# seconds}}.",
  required: "Fill in this field.",
  offline: "The dashboard server is not answering. Check that it is running and try again.",
  readOnlyUnsupported: "This Zenith does not limit read-only access, so the dashboard gives you none. Ask whoever runs it to update Zenith.",
  unreachable: "The dashboard cannot reach Zenith. Check that it is running and the app’s serverURL.",
  refusedCredential: "Zenith does not accept the dashboard’s credential. Check the app’s masterKey or internalTokenKey.",
  asUserEnded: "The session of the user you were browsing as has ended.",
  captcha: "CAPTCHA",
  captchaAsked: "This app asks for a check before signing in. Complete it and send the form again.",
  captchaDone: "Check done. You can sign in now.",
  captchaFailed: "The check did not load. A blocker or the network may stop it, or its site key does not allow this address.",
  captchaRejected: "The check was not accepted. Do it again.",
  captchaUnavailable: "Zenith could not verify the check. Try again in a moment.",
  captchaNotConfigured: "This app asks for a CAPTCHA to sign in, and this dashboard has none set up, so nobody can enter here. Whoever runs it must set captcha (provider and siteKey) for this app in its configuration.",
  retry: "Try again",
  loadFailed: "This could not be loaded",
  language: "Language",
  theme: "Theme",
  light: "Light",
  dark: "Dark",
  skip: "Skip to content",
}, {
  signIn: "Iniciar sesión",
  signInHint: "Usa la cuenta que tu equipo te dio para este panel.",
  user: "Usuario",
  password: "Contraseña",
  code: "Código de un solo uso",
  codeHint: "Los 6 dígitos que muestra ahora tu app de autenticación.",
  verify: "Verificar código",
  back: "Volver",
  signOut: "Cerrar sesión",
  badCredentials: "El usuario o la contraseña no son correctos.",
  badCode: "Ese código no vale. Espera al siguiente y vuelve a probar.",
  rateLimited: "Demasiados intentos. Prueba otra vez en {seconds, plural, one {# segundo} other {# segundos}}.",
  required: "Rellena este campo.",
  offline: "El servidor del panel no responde. Comprueba que está en marcha y vuelve a probar.",
  readOnlyUnsupported: "Este Zenith no limita el acceso de solo lectura, así que el panel no te lo da. Pide a quien lo lleva que actualice Zenith.",
  unreachable: "El panel no llega a Zenith. Comprueba que está en marcha y el serverURL de la app.",
  refusedCredential: "Zenith no acepta la credencial del panel. Revisa masterKey o internalTokenKey de la app.",
  asUserEnded: "La sesión del usuario con el que navegabas ha terminado.",
  captcha: "CAPTCHA",
  captchaAsked: "Esta app pide una comprobación antes de entrar. Complétala y envía otra vez el formulario.",
  captchaDone: "Comprobación hecha. Ya puedes entrar.",
  captchaFailed: "La comprobación no se ha cargado. Puede pararla un bloqueador o la red, o su clave de sitio no admite esta dirección.",
  captchaRejected: "La comprobación no se ha aceptado. Hazla otra vez.",
  captchaUnavailable: "Zenith no ha podido verificar la comprobación. Prueba otra vez en un momento.",
  captchaNotConfigured: "Esta app pide un CAPTCHA para entrar y este panel no lo tiene configurado, así que aquí no puede entrar nadie. Quien lo lleva tiene que poner captcha (provider y siteKey) para esta app en su configuración.",
  retry: "Reintentar",
  loadFailed: "No se ha podido cargar",
  language: "Idioma",
  theme: "Tema",
  light: "Claro",
  dark: "Oscuro",
  skip: "Saltar al contenido",
});

export type CoreKey = Parameters<ReturnType<typeof coreTexts.translate>>[0];

/** What to tell a person about a failed request: ours in their language; Zenith's own message as it came. */
export function describeError(error: unknown, t: Translate<CoreKey>): string {
  if (!(error instanceof ApiError)) return error instanceof Error ? error.message : String(error);
  switch (error.reason) {
    case "offline":
      return t("offline");
    case "unreachable":
      return t("unreachable");
    case "read_only_unsupported":
      return t("readOnlyUnsupported");
    case "as_user_ended":
      return t("asUserEnded");
    case "bad_credentials":
      return t("badCredentials");
    case "bad_otp":
      return t("badCode");
    case "rate_limited":
      return t("rateLimited", { seconds: Number(error.detail.retryAfter ?? 60) });
  }
  if (error.reason === "captcha") {
    switch (error.detail.captcha) {
      case "not_configured":
        return t("captchaNotConfigured");
      case "unavailable":
        return t("captchaUnavailable");
      default:
        return t("captchaRejected");
    }
  }
  if (error.status === 502 && error.code !== 209) return t("refusedCredential");
  return error.message;
}
