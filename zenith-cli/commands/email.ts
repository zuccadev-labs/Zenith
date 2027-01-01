/**
 * zen email — Gestión de canales de email y sync.
 *
 * Uso:
 *   zen email channels list
 *   zen email channels create --email sales@corp.com --provider imap --imap-host imap.corp.com
 *   zen email channels delete <channelId>
 *   zen email sync   <channelId>
 *   zen email threads list [--channel <id>] [--target <className>/<objectId>]
 *   zen email threads get   <threadId>
 *   zen email threads close <threadId>
 *   zen email send --channel <id> --to user@co.com --subject "Hola" --body "Texto"
 */
import { parseArgs } from "@std/cli/parse-args";
import {
  channelCredentials,
  loadZenConfig,
  printable,
  printJson,
  printTable,
  required,
  spinner,
  zenApiCall,
} from "./_utils.ts";

export const HELP = `
zen email — Gestión de canales de email y sincronización IMAP/SMTP

Uso:
  zen email channels list
  zen email channels create --email <email> --provider imap --imap-host <host> [--smtp-host <host>]
                            [--imap-port 993] [--smtp-port 465] [--user <usuario>] [--name <name>]
  zen email channels create --email <email> --provider <sendgrid|ses|mailgun|custom> [--name <name>]
  zen email channels delete <channelId>
  zen email sync   <channelId>
  zen email threads list    [--channel <id>] [--target Contact/<id>]
  zen email threads get     <threadId>
  zen email threads close   <threadId>
  zen email threads assign  <threadId> --assign <userId>
  zen email send --channel <id> --to <email> --subject <text> [--body <text>]

Con imap, la contraseña no va en la orden: la lee de ZENITH_CHANNEL_PASSWORD, la pregunta en el terminal o la
toma de la entrada estándar. Sin --smtp-host el buzón lee y no envía. Uno de Gmail o de Outlook lo conecta su
dueño desde tu app, con su permiso (POST /zen/email/channels/connect); los demás necesitan un adaptador tuyo.
`;

export async function run(args: string[]): Promise<void> {
  const parsed = parseArgs(args, {
    string: [
      "email",
      "provider",
      "name",
      "imap-host",
      "imap-port",
      "smtp-host",
      "smtp-port",
      "user",
      "channel",
      "to",
      "subject",
      "body",
      "target",
      "assign",
    ],
    boolean: ["json"],
  });
  const sub = String(parsed._[0] ?? "");
  if (!sub) return void console.log(HELP);
  const sub2 = String(parsed._[1] ?? "");
  const id = parsed._[2];
  const cfg = await loadZenConfig();

  if (sub === "channels") {
    switch (sub2) {
      case "list": {
        const res = await zenApiCall(cfg, "GET", "/zen/email/channels");
        if (parsed.json) {
          printJson(res);
          break;
        }
        printTable(res.results, [
          "objectId",
          "name",
          "email",
          "provider",
          "status",
          "syncInterval",
          "lastSyncAt",
        ]);
        break;
      }
      case "create": {
        if (!parsed.email || !parsed.provider) {
          console.error("❌ --email y --provider son obligatorios");
          Deno.exit(1);
        }
        const imap = parsed.provider === "imap";
        if (imap) required(parsed["imap-host"], "--imap-host");
        const port = (v: string | undefined) => v === undefined ? undefined : Number(v);
        const data = {
          name: parsed.name ?? parsed.email,
          email: parsed.email,
          provider: parsed.provider,
          imapHost: parsed["imap-host"],
          imapPort: port(parsed["imap-port"]),
          smtpHost: parsed["smtp-host"],
          smtpPort: port(parsed["smtp-port"]),
          ...(imap ? { credentials: await channelCredentials(parsed.user) } : {}),
        };
        const res = await zenApiCall(cfg, "POST", "/zen/email/channels", data);
        console.log(`✅ Canal creado: ${res.objectId} (${res.email})`);
        break;
      }
      case "delete": {
        const channelId = required(id, "<channelId>");
        await zenApiCall(cfg, "DELETE", `/zen/email/channels/${channelId}`);
        console.log(`✅ Canal ${channelId} eliminado.`);
        break;
      }
      default:
        throw new Error(`zen email ${sub}: list | create | delete`);
    }
    return;
  }

  if (sub === "sync") {
    const channelId = String(parsed._[1] ?? "");
    if (!channelId) {
      console.error("❌ Proporciona el channelId");
      Deno.exit(1);
    }
    const spin = spinner(`Sincronizando canal ${channelId}...`);
    const res = await zenApiCall(cfg, "POST", `/zen/email/channels/${channelId}/sync`);
    spin.stop(true);
    console.log(`📬 Sync completado: ${res.synced} mensajes, ${res.threads} hilos nuevos.`);
    return;
  }

  if (sub === "threads") {
    const threadId = () => required(id, "<threadId>");
    switch (sub2) {
      case "list": {
        const q: Record<string, string> = {};
        if (parsed.channel) q.channelId = parsed.channel;
        if (parsed.target) {
          const [cls, tid] = parsed.target.split("/");
          q.targetClassName = cls;
          q.targetId = tid;
        }
        const qs = new URLSearchParams(q).toString();
        const res = await zenApiCall(cfg, "GET", `/zen/email/threads${qs ? "?" + qs : ""}`);
        if (parsed.json) {
          printJson(res);
          break;
        }
        printTable(res.results, [
          "objectId",
          "subject",
          "status",
          "isRead",
          "messageCount",
          "lastMessageAt",
          "targetClassName",
          "targetId",
        ]);
        break;
      }
      case "get": {
        const res = await zenApiCall(cfg, "GET", `/zen/email/threads/${threadId()}`);
        printJson(res);
        break;
      }
      case "close": {
        const res = await zenApiCall(cfg, "POST", `/zen/email/threads/${threadId()}/close`);
        console.log(`✅ Hilo cerrado: ${printable(res.subject)}`);
        break;
      }
      case "assign": {
        if (!parsed.assign) {
          console.error("❌ --assign <userId> requerido");
          Deno.exit(1);
        }
        await zenApiCall(cfg, "POST", `/zen/email/threads/${threadId()}/assign`, {
          userId: parsed.assign,
        });
        console.log(`✅ Hilo asignado a: ${parsed.assign}`);
        break;
      }
      default:
        throw new Error(`zen email ${sub}: list | get | close | assign`);
    }
    return;
  }

  if (sub === "send") {
    if (!parsed.channel || !parsed.to || !parsed.subject) {
      console.error("❌ --channel, --to y --subject son obligatorios");
      Deno.exit(1);
    }
    const res = await zenApiCall(cfg, "POST", "/zen/email/send", {
      channelId: parsed.channel,
      to: [parsed.to],
      subject: parsed.subject,
      body: parsed.body ?? "",
    });
    console.log(`✅ Email enviado. MessageID: ${res.messageId}`);
    return;
  }

  throw new Error(`Subcomando desconocido: ${sub}. Usa: zen email --help`);
}
