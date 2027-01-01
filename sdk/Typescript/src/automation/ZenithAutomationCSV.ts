/**
 * ZenithAutomation — SDK client for /zen/automation
 * Rules CRUD + test + execution logs
 *
 * ZenithCSV — SDK client for /zen/csv
 * Import (File upload / raw text) + Export (download)
 */
import type { Zenith } from "../core/Zenith.ts";
import { RESTController } from "../rest/RESTController.js";

// ── Automation Types ──────────────────────────────────────────────────────────

export type ConditionOp = "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "in" | "notIn" | "contains" | "is" | "isNot";
export type ActionType  = "create_task" | "update_record" | "send_notification" | "send_email" | "send_webhook" | "run_agent" | "add_tag" | "remove_tag" | "assign_record" | "create_note" | "wait" | "run_sequence" | "custom";

export interface AutoCondition      { field: string; op: ConditionOp; value: unknown; }
export interface AutoConditionGroup { and?: Array<AutoCondition | AutoConditionGroup>; or?: Array<AutoCondition | AutoConditionGroup>; }
export interface AutoAction         { type: ActionType; params: Record<string, unknown>; }

export interface AutomationRule {
  objectId:     string;
  name:         string;
  description?: string;
  isActive:     boolean;
  trigger:      { event: string; className?: string; conditions?: AutoConditionGroup };
  actions:      AutoAction[];
  runCount:     number;
  errorCount:   number;
  lastRunAt?:   string;
  lastError?:   string;
  createdAt:    string;
}

export interface AutomationLog {
  objectId:     string;
  ruleId:       string;
  triggerEvent: string;
  recordId?:    string;
  status:       "success" | "error" | "partial";
  actionsRun:   number;
  durationMs:   number;
  error?:       string;
  createdAt:    string;
}

const enc = encodeURIComponent;

/** Las reglas de automatización. Solo desde un servidor con la master key en `Zenith.initialize`. */
export class ZenithAutomation {
  // Every call goes through RESTController.send: the server's refusal is a ZenithError, a 209 ends the session and a
  // cookie session renews first.
  constructor(_z?: typeof Zenith) {}

  async listRules(opts?: { isActive?: boolean; limit?: number; skip?: number }): Promise<{ results: AutomationRule[]; total: number }> {
    return await RESTController.send("GET", "/zen/automation/rules", { query: opts, useMasterKey: true });
  }

  async getRule(objectId: string): Promise<AutomationRule> {
    return await RESTController.send("GET", `/zen/automation/rules/${enc(objectId)}`, { useMasterKey: true });
  }

  async createRule(data: { name: string; trigger: AutomationRule["trigger"]; actions: AutoAction[]; description?: string; isActive?: boolean }): Promise<AutomationRule> {
    return await RESTController.send("POST", "/zen/automation/rules", { body: data, useMasterKey: true });
  }

  async updateRule(objectId: string, data: Partial<AutomationRule>): Promise<AutomationRule> {
    return await RESTController.send("PUT", `/zen/automation/rules/${enc(objectId)}`, { body: data, useMasterKey: true });
  }

  /** Activar / desactivar sin modificar la regla */
  async toggleRule(objectId: string): Promise<AutomationRule> {
    return await RESTController.send("POST", `/zen/automation/rules/${enc(objectId)}/toggle`, { useMasterKey: true });
  }

  /** Ejecutar la regla con datos de muestra y ver qué haría */
  async testRule(objectId: string, sampleData: Record<string, unknown>): Promise<{ log: AutomationLog; message: string }> {
    return await RESTController.send("POST", `/zen/automation/rules/${enc(objectId)}/test`, { body: sampleData, useMasterKey: true });
  }

  async getLogs(ruleId: string, opts?: { limit?: number; skip?: number }): Promise<{ results: AutomationLog[]; total: number }> {
    return await RESTController.send("GET", `/zen/automation/rules/${enc(ruleId)}/logs`, { query: opts, useMasterKey: true });
  }

  async deleteRule(objectId: string): Promise<void> {
    await RESTController.send("DELETE", `/zen/automation/rules/${enc(objectId)}`, { useMasterKey: true });
  }

  async listActions(): Promise<{ actions: string[] }> {
    return await RESTController.send("GET", "/zen/automation/actions", { useMasterKey: true });
  }
}

// ── CSV Types ─────────────────────────────────────────────────────────────────

export type CSVSupportedClass = "Contact" | "Lead" | "Deal" | "Account" | "Product" | "Employee" | "Invoice";

export interface CSVImportResult {
  dryRun?:    boolean;
  totalRows:  number;
  inserted:   number;
  skipped?:   number;
  valid?:     number;
  errors:     Array<{ row: number; field: string; message: string }>;
}

export class ZenithCSV {
  // Every call goes through RESTController.send (see ZenithAutomation).
  constructor(_z?: typeof Zenith) {}

  /** Esquema de clases y campos disponibles para Import/Export */
  async schema(): Promise<{ classes: Array<{ name: string; fields: string[]; required: string[] }> }> {
    return await RESTController.send("GET", "/zen/csv/schema", { useMasterKey: true });
  }

  /**
   * Importar un CSV, con la master key: solo desde un servidor. Acepta File (browser) o string (Node/Deno).
   * @param dryRun Si es true, valida sin insertar — útil para previsualizar errores.
   */
  async import(
    className: CSVSupportedClass,
    csv: File | string,
    opts?: { dryRun?: boolean; batchSize?: number }
  ): Promise<CSVImportResult> {
    const query = { dryRun: opts?.dryRun ? "true" : undefined, batchSize: opts?.batchSize || undefined };
    if (typeof csv === "string") {
      return await RESTController.send("POST", `/zen/csv/import/${enc(className)}`, {
        query, rawBody: csv, contentType: "text/plain", useMasterKey: true,
      });
    }
    // FormData sets its own content-type with the boundary.
    const form = new FormData();
    form.append("file", csv);
    return await RESTController.send("POST", `/zen/csv/import/${enc(className)}`, { query, rawBody: form, useMasterKey: true });
  }

  /**
   * Exportar registros como CSV y descargar el blob.
   * En browser, dispara descarga automática. En Node/Deno retorna el texto.
   * Con la master key en `Zenith.initialize`, cualquier clase; con la sesión de una persona, lo que ella puede leer, y
   * nada de las clases del CRM y del ERP.
   */
  async export(
    className: CSVSupportedClass | (string & {}),
    opts?: { filter?: object; fields?: string[]; filename?: string }
  ): Promise<string> {
    const text: string = await RESTController.send("GET", `/zen/csv/export/${enc(className)}`, {
      query: { filter: opts?.filter, fields: opts?.fields?.join(",") },
      as: "text",
      useMasterKey: true,
    });

    // Browser: disparar descarga
    if (typeof window !== "undefined" && typeof document !== "undefined") {
      const blob = new Blob([text], { type: "text/csv" });
      const url  = URL.createObjectURL(blob);
      const a    = document.createElement("a");
      a.href     = url;
      a.download = opts?.filename ?? `${className.toLowerCase()}_export.csv`;
      a.click();
      URL.revokeObjectURL(url);
    }

    return text;
  }
}
