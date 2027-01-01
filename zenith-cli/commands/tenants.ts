/**
 * @module @zenith/cli/commands/tenants
 *
 * Clientes de un Zenith compartido (pieza multiTenant, ADR-022), en el servidor con la master key.
 *
 *   zen tenants list
 *   zen tenants create --id acme --name "Acme SA"
 *   zen tenants suspend --id acme        ·  zen tenants activate --id acme
 *   zen tenants oauth --id acme --issuer https://login.acme.com/realms/acme [--audience <url>]
 *                     [--scopes memory] [--teams-claim groups] [--roles-claim realm_access.roles]
 *   zen tenants member --id acme --user <userId> [--role admin] [--remove]
 *   zen tenants delete --id acme --yes [--erase-data]   (irreversible; con fieldEncryption destruye sus claves)
 *
 * La primera key de un cliente la crea el operador: zen api-keys create --tenant acme --scopes "tenant:admin,…".
 * Servidor y app: ZENITH_SERVER_URL, ZENITH_APP_ID y ZENITH_MASTER_KEY (o el .env del proyecto).
 */
import { parseArgs } from "@std/cli/parse-args";
import { loadZenConfig, printable, zenApiCall } from "./_utils.ts";

export const HELP = `
zen tenants — clientes del servidor (pieza multiTenant)

  list                               Lista los clientes
  create --id <id> --name <n>        Crea un cliente
  suspend --id <id>                  Suspende un cliente: sus peticiones responden 403
  activate --id <id>                 Lo reactiva
  oauth --id <id> --issuer <url>     Acepta los tokens de su proveedor de identidad en /t/<id>/…
                                     Opciones: --audience <url>  --scopes "a,b"
                                     --teams-claim groups  --roles-claim realm_access.roles
  member --id <id> --user <userId>   Añade un usuario al cliente (--role, o --remove para quitarlo)
  delete --id <id> --yes             Borra el cliente: revoca sus keys, quita sus miembros e invitaciones y, con
                                     fieldEncryption, destruye antes sus claves de datos. Irreversible
                                     --erase-data borra también sus objetos, sus archivos y su contenido del CMS
`;

const list = (v: string | undefined) => v?.split(",").map((s) => s.trim()).filter(Boolean);

export async function run(argv: string[]): Promise<void> {
  const args = parseArgs(argv, {
    string: [
      "id",
      "name",
      "issuer",
      "audience",
      "scopes",
      "teams-claim",
      "roles-claim",
      "user",
      "role",
    ],
    boolean: ["help", "json", "remove", "yes", "erase-data"],
    alias: { help: "h" },
  });
  const sub = args._[0] as string | undefined;
  if (!sub || args.help) return void console.log(HELP);
  const cfg = await loadZenConfig();
  const need = (k: "id" | "name" | "issuer" | "user") => {
    if (!args[k]) throw new Error(`--${k} es obligatorio.`);
    return args[k] as string;
  };
  const path = () => `/tenants/${encodeURIComponent(need("id"))}`;

  switch (sub) {
    case "list": {
      const { results } = await zenApiCall(cfg, "GET", "/tenants");
      if (args.json) return void console.log(JSON.stringify(results, null, 2));
      if (!results.length) return void console.log("No hay clientes.");
      for (const t of results) {
        console.log(
          // Whether the customer signs in with its identity provider; the details are in --json.
          `${t.tenantId}  ${t.status.padEnd(9)}  ${printable(t.name)}${
            t.oauth ? "  con OAuth" : ""
          }`,
        );
      }
      return;
    }
    case "create": {
      const t = await zenApiCall(cfg, "POST", "/tenants", {
        tenantId: need("id"),
        name: need("name"),
      });
      return void console.log(`✅ Cliente ${t.tenantId} creado.`);
    }
    case "suspend":
    case "activate": {
      await zenApiCall(cfg, "PUT", path(), { status: sub === "suspend" ? "suspended" : "active" });
      return void console.log(
        `✅ Cliente ${args.id} ${sub === "suspend" ? "suspendido" : "activo"}.`,
      );
    }
    case "oauth": {
      const claims = {
        ...(args["teams-claim"] ? { teams: args["teams-claim"] } : {}),
        ...(args["roles-claim"] ? { roles: args["roles-claim"] } : {}),
      };
      await zenApiCall(cfg, "PUT", path(), {
        oauth: {
          issuer: need("issuer"),
          ...(args.audience ? { audience: args.audience } : {}),
          ...(list(args.scopes)?.length ? { scopes: list(args.scopes) } : {}),
          ...(Object.keys(claims).length ? { claims } : {}),
        },
      });
      return void console.log(
        `✅ ${args.id} acepta los tokens de ${args.issuer} en /t/${args.id}/…`,
      );
    }
    case "member": {
      const user = need("user");
      if (args.remove) {
        await zenApiCall(cfg, "DELETE", `${path()}/members/${encodeURIComponent(user)}`);
        return void console.log(`✅ ${user} ya no es miembro de ${args.id}.`);
      }
      await zenApiCall(cfg, "POST", `${path()}/members`, {
        userId: user,
        role: args.role ?? "member",
      });
      return void console.log(`✅ ${user} es miembro de ${args.id}.`);
    }
    case "delete": {
      const id = need("id");
      if (!args.yes) {
        console.log(
          `Se borraría el cliente ${id}: sus keys, miembros e invitaciones, y con fieldEncryption sus claves de ` +
            "datos (sus campos sensibles se leerían como null y el id no podría volver a usarse)." +
            (args["erase-data"]
              ? " También todos sus objetos de las clases tenantScoped, sus archivos y su contenido del CMS."
              : " Sus objetos quedarían en la base; --erase-data los borra también."),
        );
        throw new Error("Es irreversible: repite el comando con --yes para hacerlo.");
      }
      const r = await zenApiCall(
        cfg,
        "DELETE",
        `${path()}${args["erase-data"] ? "?eraseData=true" : ""}`,
      );
      console.log(
        `✅ Cliente ${id} borrado (${r.keysRevoked} keys revocadas, ${r.members} miembros quitados).`,
      );
      const counts = (o?: Record<string, number>) =>
        Object.entries(o ?? {}).map(([k, n]) => `${k}: ${n}`).join(", ");
      if (counts(r.erased)) console.log(`🗑️  Objetos borrados: ${counts(r.erased)}.`);
      if (counts(r.remaining)) console.log(`⚠️  Quedan en la base: ${counts(r.remaining)}.`);
      if (r.shred) {
        console.log(
          `🗑️  ${r.shred.deleted} claves de datos destruidas; keyring: ${r.shred.keyring}${
            r.shred.keyringImmediate === false ? " (solo programado)" : ""
          }.`,
        );
      }
      return;
    }
    default:
      throw new Error(`Subcomando desconocido: ${sub}. Usa: zen tenants --help`);
  }
}
