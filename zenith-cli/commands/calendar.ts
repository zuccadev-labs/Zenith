/**
 * zen calendar — Gestión de calendarios, eventos y booking de slots.
 *
 * Uso:
 *   zen calendar channels list
 *   zen calendar channels create --email sales@corp.com --provider caldav --url https://dav.corp.com/sales/
 *   zen calendar channels delete <channelId>
 *   zen calendar sync   <channelId>
 *   zen calendar events list  [--channel <id>] [--from <ISO>] [--to <ISO>]
 *   zen calendar events create --channel <id> --title <text> --start <ISO> --end <ISO>
 *   zen calendar events delete <eventId>
 *   zen calendar conflicts --channel <id> --start <ISO> --end <ISO>
 *   zen calendar slots list   <channelId>
 *   zen calendar slots create <channelId> --start <ISO> --end <ISO> [--title <text>]
 *   zen calendar slots book   <slotId> --email client@co.com [--name "Name"]
 *   zen calendar ics record   <ClassName> <objectId>
 *   zen calendar ics channel  <channelId>
 */
import { parseArgs } from "@std/cli/parse-args";
import {
  channelCredentials,
  loadZenConfig,
  printJson,
  printTable,
  required,
  spinner,
  zenApiCall,
} from "./_utils.ts";

export const HELP = `
zen calendar — Gestión de calendarios, eventos y booking

Uso:
  zen calendar channels list
  zen calendar channels create --email <email> --provider caldav --url <https://…> [--user <usuario>]
                               [--name <name>] [--timezone Europe/Madrid]
  zen calendar channels create --email <email> --provider <outlook|ical|custom> [--name <name>]
  zen calendar channels delete <channelId>
  zen calendar sync   <channelId>
  zen calendar events list    [--channel <id>] [--from <ISO>] [--to <ISO>]
  zen calendar events create  --channel <id> --title <text> --start <ISO> --end <ISO>
  zen calendar events delete  <eventId>
  zen calendar conflicts      --channel <id> --start <ISO> --end <ISO>
  zen calendar slots list     <channelId>
  zen calendar slots create   <channelId> --start <ISO> --end <ISO> [--title <text>]
  zen calendar slots book     <slotId> --email <email> [--name <name>]
  zen calendar ics record     <ClassName> <objectId>
  zen calendar ics channel    <channelId>

Con caldav, la contraseña no va en la orden: la lee de ZENITH_CHANNEL_PASSWORD, la pregunta en el terminal o
la toma de la entrada estándar. Un calendario de Google lo conecta su dueño desde tu app, con su permiso
(POST /zen/calendar/channels/connect); los demás proveedores necesitan un adaptador tuyo.
`;

export async function run(args: string[]): Promise<void> {
  const parsed = parseArgs(args, {
    string: [
      "email",
      "provider",
      "name",
      "channel",
      "title",
      "start",
      "end",
      "from",
      "to",
      "url",
      "user",
      "timezone",
    ],
    boolean: ["json"],
  });
  const sub = String(parsed._[0] ?? "");
  if (!sub) return void console.log(HELP);
  const sub2 = String(parsed._[1] ?? "");
  const id = parsed._[2];
  const cfg = await loadZenConfig();

  // ── channels ──────────────────────────────────────────────────────────────

  if (sub === "channels") {
    switch (sub2) {
      case "list": {
        const res = await zenApiCall(cfg, "GET", "/zen/calendar/channels");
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
          "timezone",
          "lastSyncAt",
        ]);
        break;
      }
      case "create": {
        if (!parsed.email || !parsed.provider) {
          console.error("❌ --email y --provider son obligatorios");
          Deno.exit(1);
        }
        const caldav = parsed.provider === "caldav";
        if (caldav) required(parsed.url, "--url (la dirección https del calendario)");
        const res = await zenApiCall(cfg, "POST", "/zen/calendar/channels", {
          name: parsed.name ?? parsed.email,
          email: parsed.email,
          provider: parsed.provider,
          url: parsed.url,
          timezone: parsed.timezone,
          ...(caldav ? { credentials: await channelCredentials(parsed.user) } : {}),
        });
        console.log(`✅ Canal creado: ${res.objectId} (${res.email})`);
        break;
      }
      case "delete": {
        const channelId = required(id, "<channelId>");
        await zenApiCall(cfg, "DELETE", `/zen/calendar/channels/${channelId}`);
        console.log(`✅ Canal ${channelId} eliminado.`);
        break;
      }
      default:
        throw new Error(`zen calendar ${sub}: list | create | delete`);
    }
    return;
  }

  // ── sync ──────────────────────────────────────────────────────────────────

  if (sub === "sync") {
    const channelId = String(parsed._[1] ?? "");
    if (!channelId) {
      console.error("❌ Proporciona el channelId");
      Deno.exit(1);
    }
    const spin = spinner(`Sincronizando calendario ${channelId}...`);
    const res = await zenApiCall(cfg, "POST", `/zen/calendar/channels/${channelId}/sync`);
    spin.stop(true);
    console.log(
      `📅 Sync completado: ${res.synced} eventos, ${res.created} creados, ${res.updated} actualizados.`,
    );
    return;
  }

  // ── events ────────────────────────────────────────────────────────────────

  if (sub === "events") {
    switch (sub2) {
      case "list": {
        const q: Record<string, string> = {};
        if (parsed.channel) q.channelId = parsed.channel;
        if (parsed.from) q.from = parsed.from;
        if (parsed.to) q.to = parsed.to;
        const qs = new URLSearchParams(q).toString();
        const res = await zenApiCall(cfg, "GET", `/zen/calendar/events${qs ? "?" + qs : ""}`);
        if (parsed.json) {
          printJson(res);
          break;
        }
        printTable(res.results, [
          "objectId",
          "title",
          "startAt",
          "endAt",
          "status",
          "targetClassName",
          "targetId",
          "meetingUrl",
        ]);
        break;
      }
      case "create": {
        if (!parsed.channel || !parsed.title || !parsed.start || !parsed.end) {
          console.error("❌ --channel, --title, --start y --end son obligatorios");
          Deno.exit(1);
        }
        const res = await zenApiCall(cfg, "POST", "/zen/calendar/events", {
          channelId: parsed.channel,
          title: parsed.title,
          startAt: parsed.start,
          endAt: parsed.end,
        });
        console.log(`✅ Evento creado: ${res.objectId}`);
        if (res.conflictsDetected) {
          console.log(`⚠️  Detectados ${res.conflicts} conflictos de horario.`);
        }
        if (res.meetingUrl) console.log(`🔗 Meeting URL: ${res.meetingUrl}`);
        break;
      }
      case "cancel":
      case "delete": {
        const eventId = required(id, "<eventId>");
        await zenApiCall(cfg, "DELETE", `/zen/calendar/events/${eventId}`);
        console.log(`✅ Evento cancelado.`);
        break;
      }
      default:
        throw new Error(`zen calendar ${sub}: list | create | delete`);
    }
    return;
  }

  // ── conflicts ─────────────────────────────────────────────────────────────

  if (sub === "conflicts") {
    if (!parsed.channel || !parsed.start || !parsed.end) {
      console.error("❌ --channel, --start y --end requeridos");
      Deno.exit(1);
    }
    const res = await zenApiCall(cfg, "POST", "/zen/calendar/conflicts", {
      channelId: parsed.channel,
      startAt: parsed.start,
      endAt: parsed.end,
    });
    if (res.hasConflicts) {
      console.log(`⚠️  ${res.conflicts.length} conflicto(s) detectado(s):`);
      printTable(res.conflicts, ["title", "startAt", "endAt", "status"]);
    } else {
      console.log("✅ No hay conflictos en ese rango.");
    }
    return;
  }

  // ── slots ─────────────────────────────────────────────────────────────────

  if (sub === "slots") {
    switch (sub2) {
      case "list": {
        const channelId = required(id, "<channelId>");
        const res = await zenApiCall(cfg, "GET", `/zen/calendar/channels/${channelId}/slots`);
        printTable(res.results, [
          "objectId",
          "title",
          "startAt",
          "endAt",
          "duration",
          "isBooked",
          "bookedBy",
        ]);
        break;
      }
      case "create": {
        if (!parsed.start || !parsed.end) {
          console.error("❌ --start y --end requeridos");
          Deno.exit(1);
        }
        const channelId = required(id, "<channelId>");
        const res = await zenApiCall(cfg, "POST", `/zen/calendar/channels/${channelId}/slots`, {
          startAt: parsed.start,
          endAt: parsed.end,
          title: parsed.title ?? "Meeting",
        });
        console.log(`✅ Slot creado: ${res.objectId} (${res.startAt} → ${res.endAt})`);
        break;
      }
      case "book": {
        const slotId = required(id, "<slotId>");
        required(parsed.email, "--email");
        const res = await zenApiCall(cfg, "POST", `/zen/calendar/slots/${slotId}/book`, {
          email: parsed.email,
          name: parsed.name,
        });
        console.log(`✅ Slot reservado por ${parsed.email}`);
        if (res.event?.meetingUrl) console.log(`🔗 Meeting: ${res.event.meetingUrl}`);
        break;
      }
      default:
        throw new Error(`zen calendar ${sub}: list | create | book`);
    }
    return;
  }

  // ── ics ───────────────────────────────────────────────────────────────────

  if (sub === "ics") {
    if (sub2 === "record") {
      const cls = required(id, "<ClassName>");
      const tid = required(parsed._[3], "<objectId>");
      console.log(`📅 iCal feed: ${cfg.serverURL}/zen/calendar/ics/record/${cls}/${tid}`);
    } else if (sub2 === "channel") {
      const channelId = required(id, "<channelId>");
      console.log(`📅 iCal feed: ${cfg.serverURL}/zen/calendar/ics/channel/${channelId}`);
    } else {
      throw new Error("zen calendar ics: record | channel");
    }
    return;
  }

  throw new Error(`Subcomando desconocido: ${sub}. Usa: zen calendar --help`);
}
