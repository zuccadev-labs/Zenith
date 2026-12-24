/**
 * Plugin registry (`/zen/plugins/*`, master only): a fixed catalog of the engine's own pieces and a record, in
 * `_InstalledPlugin`, of the plugins an operator marks as installed, their state and configuration.
 *
 * It does not download, load, start or stop any code: a plugin's code is loaded at boot from `pluginsPath` or the
 * compiled binary (plugins/, plugin-signing/). A plugin that wants to honour its record reads it from `pluginRegistry`.
 */
import { type AnyTraitDescriptor, createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithErrors } from "../../core/errors.ts";
import {
  errRes,
  jsonObject,
  jsonRes,
  NO_CONTENT,
  now,
  parsePage,
  pathParams,
  queryParams,
} from "../../core/trait-utils.ts";

/** Catalog entry describing a plugin that can be installed from the marketplace. */
export interface PluginManifest {
  /** Scoped package identifier, e.g. `@vendor/plugin-name`. */
  id: string;
  /** Human-readable name shown in the catalog. */
  name: string;
  /** Semantic version of the plugin. */
  version: string;
  /** Short description of what the plugin adds. */
  description: string;
  /** Author or vendor that publishes the plugin. */
  author: string;
  /** Optional icon URL for catalog listings. */
  icon?: string;
  /** Free-form tags matched by the catalog text search. */
  tags: string[];
  /** Catalog category, usable as a filter in `GET /zen/plugins/catalog`. */
  category: "crm" | "erp" | "analytics" | "integration" | "ai" | "media" | "dev" | "other";
  /** Path or URL of the plugin's main module. */
  entryPoint: string;
  /** Capabilities the plugin exposes, e.g. `["email-sync", "slack-notifications"]`. */
  provides: string[];
  /** Core capabilities the plugin needs, e.g. `["db", "events"]`. */
  requires: string[];
  /** Optional project homepage URL. */
  homepage?: string;
  /** Optional source repository URL. */
  repository?: string;
  /** Optional SPDX license identifier. */
  license?: string;
  /** Pricing model, usable as a filter in the catalog. */
  pricing: "free" | "freemium" | "paid";
  /** Monthly price in USD when `pricing` is `"paid"`. */
  price?: number;
}

/** A plugin installed in this server, persisted in the `_InstalledPlugin` collection. */
export interface InstalledPlugin {
  /** Database object id of the installation record. */
  objectId: string;
  /** Identifier of the installed plugin (matches {@linkcode PluginManifest.id}). */
  pluginId: string;
  /** Installed version (`"latest"` when the install config gives none). */
  version: string;
  /** Whether the plugin is running, turned off by an admin, or failed. */
  status: "active" | "disabled" | "error";
  /** Plugin-specific configuration given at install time and merged by updates. */
  config: Record<string, any>;
  /** ISO timestamp of the installation. */
  installedAt: string;
  /** ISO timestamp of the last enable, disable or config change. */
  updatedAt: string;
  /** Error message when `status` is `"error"`. */
  error?: string;
}

/**
 * Barrits trait for the server-side plugin registry. Provides `marketplace_routes` (the
 * `/zen/plugins/*` HTTP API: browse the catalog, install, enable, disable,
 * reconfigure and uninstall) and `pluginRegistry`, where plugins register their adapters at
 * startup. Installations are persisted through the `db` capability.
 *
 * @barrits-trait ZenithPluginMarketplace
 * @barrits-summary ZenithPluginMarketplace
 * @barrits-provides marketplace_routes, pluginRegistry
 * @barrits-consumes db
 * @barrits-stability stable
 * @barrits-runtime deno
 */
export const PluginMarketplaceTrait: AnyTraitDescriptor = createTraitDescriptor({
  name: "ZenithPluginMarketplace",
  provides: ["marketplace_routes", "pluginRegistry"],
  consumes: ["db"],
  state: [],
  runtimes: ["deno"],

  summary:
    "Plugin registry: a catalog and the record of installed plugins, their state and configuration. It loads no code.",

  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];

    /** Handlers plugins register at startup, in this app only. */
    const adapters = new Map<string, { manifest: PluginManifest; adapter: any }>();

    /** The installation record, read from the database each time: every replica and app sees its own state. */
    const installed = async (pluginId: string): Promise<InstalledPlugin> => {
      const p = await db.findOne("_InstalledPlugin", { pluginId });
      if (!p) throw ZenithErrors.notFound("InstalledPlugin", pluginId);
      return p;
    };
    const change = async (pluginId: string, patch: Partial<InstalledPlugin>) => {
      const p = await installed(pluginId);
      return await db.update("_InstalledPlugin", { objectId: p.objectId }, {
        ...patch,
        updatedAt: now(),
      });
    };
    const configOf = (raw: unknown): Record<string, any> => {
      if (raw === undefined) return {};
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw ZenithErrors.validationFailed("config must be an object.");
      }
      return raw as Record<string, any>;
    };

    const api = {
      // ── Catálogo (puede expandirse conectando a un registry remoto) ───────

      async listCatalog(q: Record<string, any>) {
        // The engine's own pieces. There is no remote registry.
        const builtin: PluginManifest[] = [
          {
            id: "@zenith/crm-core",
            name: "CRM Core",
            version: "1.0.0",
            description: "Contacts, Leads, Deals, Pipeline.",
            author: "Zenith",
            tags: ["crm"],
            category: "crm",
            pricing: "free",
            entryPoint: "traits/crm/crm.trait.ts",
            provides: ["crm_routes"],
            requires: ["db", "cloud"],
            license: "MIT",
          },
          {
            id: "@zenith/erp-core",
            name: "ERP Core",
            version: "1.0.0",
            description: "Products, Orders, Invoices, Employees.",
            author: "Zenith",
            tags: ["erp"],
            category: "erp",
            pricing: "free",
            entryPoint: "traits/erp/erp.trait.ts",
            provides: ["erp_routes"],
            requires: ["db", "cloud"],
            license: "MIT",
          },
          {
            id: "@zenith/blog-forum",
            name: "Blog & Forum",
            version: "1.0.0",
            description: "Monetizable blog + community forum.",
            author: "Zenith",
            tags: ["content", "forum"],
            category: "other",
            pricing: "free",
            entryPoint: "traits/blogforum/blogforum.trait.ts",
            provides: ["blogforum_routes"],
            requires: ["db"],
            license: "MIT",
          },
          {
            id: "@zenith/adk-agents",
            name: "AI Agents (ADK)",
            version: "1.0.0",
            description: "CRM, Marketing, Support AI agents.",
            author: "Zenith",
            tags: ["ai", "agents"],
            category: "ai",
            pricing: "free",
            entryPoint: "traits/agents/adk.agents.trait.ts",
            provides: ["adk_routes"],
            requires: ["ai", "db"],
            license: "MIT",
          },
          {
            id: "@zenith/email-sync",
            name: "Email Sync",
            version: "0.9.0",
            description: "Sync IMAP/SMTP emails to CRM records.",
            author: "Zenith",
            tags: ["email"],
            category: "integration",
            pricing: "freemium",
            entryPoint: "traits/email/email.sync.trait.ts",
            provides: ["email_routes"],
            requires: ["db", "events"],
            license: "Apache-2.0",
          },
          {
            id: "@zenith/stripe-billing",
            "name": "Stripe Billing",
            version: "1.0.0",
            description: "Invoice payments via Stripe.",
            author: "Zenith",
            tags: ["billing", "stripe"],
            category: "integration",
            pricing: "free",
            entryPoint: "traits/billing/billing.trait.ts",
            provides: ["billing_routes"],
            requires: ["db", "events"],
            license: "MIT",
          },
        ];

        let results: any[] = builtin;
        if (q.category) results = results.filter((p) => p.category === q.category);
        if (q.pricing) results = results.filter((p) => p.pricing === q.pricing);
        if (q.q) {
          results = results.filter((p) =>
            `${p.name} ${p.description} ${p.tags.join(" ")}`.toLowerCase().includes(
              q.q.toLowerCase(),
            )
          );
        }

        const { limit, skip } = parsePage(q);
        return { results: results.slice(skip, skip + limit), total: results.length };
      },

      // ── Plugins instalados ────────────────────────────────────────────────

      listInstalled: async () => ({ results: await db.find("_InstalledPlugin", {}) }),

      getInstalled: installed,

      /** Records the plugin as installed. It downloads and loads nothing: plugins load at boot (`pluginsPath`). */
      async install(pluginId: string, rawConfig?: Record<string, any>): Promise<InstalledPlugin> {
        if (typeof pluginId !== "string" || !/^(@[\w.-]+\/)?[\w.-]{1,100}$/.test(pluginId)) {
          throw ZenithErrors.validationFailed("pluginId: a package name, such as @vendor/plugin.");
        }
        const config = configOf(rawConfig);
        if (await db.findOne("_InstalledPlugin", { pluginId })) {
          throw ZenithErrors.validationFailed(`Plugin '${pluginId}' ya está instalado.`);
        }
        return await db.create("_InstalledPlugin", {
          pluginId,
          version: config.version ?? "latest",
          status: "active",
          config,
          installedAt: now(),
          updatedAt: now(),
        });
      },

      enable: (pluginId: string) => change(pluginId, { status: "active" }),

      disable: (pluginId: string) => change(pluginId, { status: "disabled" }),

      async uninstall(pluginId: string) {
        const p = await installed(pluginId);
        await db.delete("_InstalledPlugin", { objectId: p.objectId });
        return { success: true };
      },

      async updateConfig(pluginId: string, rawConfig: Record<string, any>) {
        const patch = configOf(rawConfig);
        const p = await installed(pluginId);
        return await change(pluginId, { config: { ...p.config, ...patch } });
      },

      // ── Adapter Pattern ────────────────────────────────────────────────────

      /** Los plugins llaman esto al arrancar para registrar su adaptador */
      registerPlugin: (manifest: PluginManifest, adapter: any) => {
        adapters.set(manifest.id, { manifest, adapter });
        return { registered: true, pluginId: manifest.id };
      },

      getAdapter: (pluginId: string) => adapters.get(pluginId),

      listAdapters: () => Array.from(adapters.values()).map(({ manifest }) => manifest),
    };

    const marketplace_routes = [
      // Catálogo
      {
        method: "GET" as const,
        path: "/zen/plugins/catalog",
        _openapi: { summary: "Lista el catálogo de plugins", tags: ["Plugins"] },
        handler: async (req: Request, _ctx: any) => {
          try {
            return jsonRes(await api.listCatalog(queryParams(new URL(req.url))));
          } catch (e) {
            return errRes(e);
          }
        },
      },
      // Instalados
      {
        method: "GET" as const,
        path: "/zen/plugins/installed",
        _openapi: { summary: "Lista los plugins instalados", tags: ["Plugins"] },
        handler: async (_req: Request, _ctx: any) => {
          try {
            return jsonRes(await api.listInstalled());
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        method: "GET" as const,
        path: "/zen/plugins/installed/:pluginId",
        _openapi: { summary: "Lee el estado de un plugin instalado", tags: ["Plugins"] },
        handler: async (req: Request, _ctx: any) => {
          try {
            const p = pathParams("/zen/plugins/installed/:pluginId", req.url)!;
            return jsonRes(await api.getInstalled(decodeURIComponent(p.pluginId)));
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        method: "POST" as const,
        path: "/zen/plugins/install",
        _openapi: {
          summary: "Instala un plugin",
          description:
            "Cuerpo {pluginId, config?}. Solo apunta el plugin y su configuración en la base de datos: no descarga ni carga código.",
          tags: ["Plugins"],
        },
        handler: async (req: Request, _ctx: any) => {
          try {
            const b = await jsonObject(req);
            return jsonRes(await api.install(b.pluginId, b.config), 201);
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        method: "POST" as const,
        path: "/zen/plugins/installed/:pluginId/enable",
        _openapi: { summary: "Activa un plugin desactivado", tags: ["Plugins"] },
        handler: async (req: Request, _ctx: any) => {
          try {
            const p = pathParams("/zen/plugins/installed/:pluginId/enable", req.url)!;
            return jsonRes(await api.enable(decodeURIComponent(p.pluginId)));
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        method: "POST" as const,
        path: "/zen/plugins/installed/:pluginId/disable",
        _openapi: { summary: "Desactiva un plugin", tags: ["Plugins"] },
        handler: async (req: Request, _ctx: any) => {
          try {
            const p = pathParams("/zen/plugins/installed/:pluginId/disable", req.url)!;
            return jsonRes(await api.disable(decodeURIComponent(p.pluginId)));
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        method: "PUT" as const,
        path: "/zen/plugins/installed/:pluginId/config",
        _openapi: {
          summary: "Actualiza la configuración de un plugin instalado",
          tags: ["Plugins"],
        },
        handler: async (req: Request, _ctx: any) => {
          try {
            const p = pathParams("/zen/plugins/installed/:pluginId/config", req.url)!;
            return jsonRes(
              await api.updateConfig(decodeURIComponent(p.pluginId), await jsonObject(req)),
            );
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        method: "DELETE" as const,
        path: "/zen/plugins/installed/:pluginId",
        _openapi: { summary: "Desinstala un plugin", tags: ["Plugins"] },
        handler: async (req: Request, _ctx: any) => {
          try {
            const p = pathParams("/zen/plugins/installed/:pluginId", req.url)!;
            await api.uninstall(decodeURIComponent(p.pluginId));
            return NO_CONTENT;
          } catch (e) {
            return errRes(e);
          }
        },
      },
    ];

    return { marketplace_routes, pluginRegistry: api };
  },
});
