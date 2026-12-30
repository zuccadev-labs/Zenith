/**
 * @module @zenith/cli/commands/licenses
 *
 * Licencias de micro-apps por cliente y su consumo (piezas licenses y metering, ADR-022), con la master key.
 *
 *   zen licenses apps                                  Micro-apps declaradas y sus planes
 *   zen licenses list [--tenant acme] [--app memory]
 *   zen licenses grant --tenant acme --app memory --plan starter [--limits '{"maxRecords":200000}']
 *                      [--starts 2026-12-01] [--expires 2027-12-01] [--grace 7] [--subscription sub_…]
 *   zen licenses set --id <licenseId> [--plan pro] [--limits '{…}'] [--expires …] [--grace …] [--subscription …|none]
 *                    [--status active|suspended|revoked]
 *   zen licenses usage [--month 2026-12] [--tenant acme] [--csv]
 *
 * Servidor y app: ZENITH_SERVER_URL, ZENITH_APP_ID y ZENITH_MASTER_KEY (o el .env del proyecto).
 */
import { parseArgs } from "@std/cli/parse-args";
import { credentialHeader, loadZenConfig, zenApiCall } from "./_utils.ts";

const HELP = `
zen licenses — licencias de micro-apps por cliente

  apps                                    Micro-apps declaradas (Zen.Apps.define) y sus planes
  list [--tenant <id>] [--app <id>]       Lista las licencias
  grant --tenant <id> --app <id> --plan <p>
                                          Da una licencia. Opciones: --limits '<json>'
                                          --starts <fecha>  --expires <fecha>
                                          --grace <días> que vale después de caducar
                                          --subscription <id> que la paga y le pone la fecha
  set --id <licenseId>                    Cambia --plan, --limits, --expires, --grace, --status
                                          (active, suspended, revoked) o --subscription (none
                                          deja de seguirla)
  usage [--month AAAA-MM] [--tenant <id>] Consumo del mes; --csv para facturar
`;

const limitsOf = (v: string | undefined) => {
  if (v === undefined) return undefined;
  try {
    return JSON.parse(v);
  } catch (_e) {
    throw new Error("--limits no es JSON válido.");
  }
};

const graceOf = (v: string | undefined) => {
  if (v !== undefined && !/^\d+$/.test(v)) throw new Error("--grace: un número de días.");
  return v === undefined ? undefined : Number(v);
};

export async function run(argv: string[]): Promise<void> {
  const args = parseArgs(argv, {
    string: [
      "tenant",
      "app",
      "plan",
      "limits",
      "starts",
      "expires",
      "id",
      "status",
      "month",
      "grace",
      "subscription",
    ],
    boolean: ["help", "json", "csv"],
    alias: { help: "h" },
  });
  const sub = args._[0] as string | undefined;
  if (!sub || args.help) return void console.log(HELP);
  const cfg = await loadZenConfig();

  switch (sub) {
    case "apps": {
      const { results } = await zenApiCall(cfg, "GET", "/licenses/apps");
      if (args.json) return void console.log(JSON.stringify(results, null, 2));
      if (!results.length) return void console.log("El servidor no declara micro-apps.");
      for (const a of results) {
        console.log(
          `${a.id}${a.name ? `  ${a.name}` : ""}  planes: ${
            Object.keys(a.plans ?? {}).join(", ") || "—"
          }`,
        );
      }
      return;
    }
    case "list": {
      const q = new URLSearchParams();
      if (args.tenant) q.set("tenantId", args.tenant);
      if (args.app) q.set("app", args.app);
      const { results } = await zenApiCall(cfg, "GET", `/licenses${q.size ? `?${q}` : ""}`);
      if (args.json) return void console.log(JSON.stringify(results, null, 2));
      if (!results.length) return void console.log("No hay licencias.");
      for (const l of results) {
        console.log(
          `${l.objectId}  ${l.tenantId}  ${l.app}  ${l.plan}  ${l.status}  hasta ${
            l.expiresAt ?? "sin fecha"
          }`,
        );
      }
      return;
    }
    case "grant": {
      for (const k of ["tenant", "app", "plan"] as const) {
        if (!args[k]) throw new Error(`--${k} es obligatorio.`);
      }
      const l = await zenApiCall(cfg, "POST", "/licenses", {
        tenantId: args.tenant,
        app: args.app,
        plan: args.plan,
        limits: limitsOf(args.limits),
        startsAt: args.starts,
        expiresAt: args.expires,
        graceDays: graceOf(args.grace),
        subscriptionId: args.subscription,
      });
      return void console.log(
        `✅ Licencia ${l.objectId}: ${l.tenantId} usa ${l.app} con el plan ${l.plan}.`,
      );
    }
    case "set": {
      if (!args.id) throw new Error("--id es obligatorio.");
      const l = await zenApiCall(cfg, "PUT", `/licenses/${encodeURIComponent(args.id)}`, {
        plan: args.plan,
        limits: limitsOf(args.limits),
        expiresAt: args.expires,
        graceDays: graceOf(args.grace),
        subscriptionId: args.subscription === "none" ? null : args.subscription,
        status: args.status,
      });
      return void console.log(`✅ Licencia ${args.id}: ${l.plan}, ${l.status}.`);
    }
    case "usage": {
      const q = new URLSearchParams();
      if (args.month) q.set("month", args.month);
      if (args.csv) {
        const res = await fetch(`${cfg.serverURL}/metering/usage.csv${q.size ? `?${q}` : ""}`, {
          headers: { "x-parse-application-id": cfg.appId, ...credentialHeader(cfg) },
        });
        const text = await res.text();
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${text}`);
        return void console.log(text.trimEnd());
      }
      if (args.tenant) q.set("tenantId", args.tenant);
      const u = await zenApiCall(cfg, "GET", `/metering/usage${q.size ? `?${q}` : ""}`);
      if (args.json) return void console.log(JSON.stringify(u, null, 2));
      console.log(
        `${u.month}${
          u.tenantId ? ` · ${u.tenantId}` : ""
        }: ${u.totals.billable} facturables (ok ${u.totals.ok}, error ${u.totals.error}), ${u.totals.denied} denegadas`,
      );
      for (
        const [op, c] of Object.entries(
          u.byOperation as Record<string, { ok: number; error: number; denied: number }>,
        )
      ) {
        console.log(`  ${op.padEnd(40)} ok ${c.ok}  error ${c.error}  denegadas ${c.denied}`);
      }
      return;
    }
    default:
      throw new Error(`Subcomando desconocido: ${sub}. Usa: zen licenses --help`);
  }
}
