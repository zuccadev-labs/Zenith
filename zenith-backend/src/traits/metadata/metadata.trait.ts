/**
 * Metadata Trait — Custom Objects y Custom Fields en runtime.
 *
 * Permite crear, editar y eliminar clases y campos personalizados
 * vía API (igual que la Metadata API de Twenty CRM).
 * Los Custom Objects son ciudadanos de primera clase: tienen el mismo
 * soporte CRUD, filtros, vistas y API que los objetos estándar.
 *
 * Integración con SchemaManagementTrait: delega la persistencia
 * en _SCHEMA y llama a db.upsert para aplicar el schema al driver.
 */
import {
  describeAnswers,
  describeBodies,
  listOf,
  mapOf,
  object,
  oneOf,
} from "../../core/openapi-body.ts";
import { type AnyTraitDescriptor, createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithErrors } from "../../core/errors.ts";
import { errRes, jsonRes, NO_CONTENT, now, pathParams } from "../../core/trait-utils.ts";
import { traitClassOwner } from "../../core/cloud-schema.ts";

/**
 * Field types a custom field can declare (a superset of the Parse and Twenty CRM types).
 * `GET /zen/metadata/field-types` returns this list, and `addField` rejects any other type.
 */
export const FIELD_TYPES = [
  "String",
  "Text",
  "RichText",
  "Number",
  "Boolean",
  "Date",
  "DateTime",
  "Email",
  "Phone",
  "URL",
  "JSON",
  "Select",
  "MultiSelect",
  "Rating",
  "Currency",
  "Address",
  "FullName",
  "Pointer",
  "Relation",
  "Array",
  "Position",
] as const;

/** One of the field types listed in {@linkcode FIELD_TYPES}. */
export type FieldType = typeof FIELD_TYPES[number];

/** A field of a custom object, as stored in its metadata and applied to the class schema. */
export interface MetaField {
  /** Field (column) name, unique within the object. */
  name: string;
  /** Data type of the field. */
  type: FieldType;
  /** Human-readable label shown in UIs. */
  label?: string;
  /** Free-text description of what the field holds. */
  description?: string;
  /** Whether the schema requires a value for this field. */
  required?: boolean;
  /** Value the schema uses when a record omits the field. */
  defaultValue?: unknown;
  /** Select/MultiSelect only: the allowed options. */
  options?: Array<{ value: string; label: string; color?: string }>;
  /** Pointer/Relation only: the class the field points to. */
  targetClass?: string;
  /** Currency only: ISO 4217 currency code. */
  currency?: string;
  /** Rating only: maximum rating value. */
  maxRating?: number;
  /**
   * Built-in field (`objectId`, `createdAt`, `updatedAt`, `ACL`): it cannot be updated or removed
   * and is not sent to the schema manager.
   */
  isSystem?: boolean;
}

/** A custom object (a user-defined class) created at runtime through the metadata API. */
export interface MetaObject {
  /** Unique id of the metadata record. */
  objectId: string;
  /** Class name in PascalCase; it cannot be one of the reserved system classes. */
  name: string;
  /** Singular display name (defaults to `name`). */
  nameSingular: string;
  /** Plural display name (defaults to `name` + "s"). */
  namePlural: string;
  /** Icon identifier shown in UIs. */
  icon?: string;
  /** Free-text description of the object. */
  description?: string;
  /** True for objects created through the API; only custom objects can be modified or deleted. */
  isCustom: boolean;
  /** The object's fields, starting with the built-in system fields. */
  fields: MetaField[];
  /** Creation time (ISO 8601). */
  createdAt: string;
  /** Last update time (ISO 8601). */
  updatedAt: string;
}

/**
 * The type a field has in the class schema: only Parse's are checked when a record is written (111) and understood by a
 * Parse client. What a type adds on top of it (the options of a Select, the format of an Email) is for the interface.
 */
const PARSE_TYPE: Record<FieldType, string> = {
  String: "String",
  Text: "String",
  RichText: "Object",
  Number: "Number",
  Boolean: "Boolean",
  Date: "Date",
  DateTime: "Date",
  Email: "String",
  Phone: "String",
  URL: "String",
  JSON: "Object",
  Select: "String",
  MultiSelect: "Array",
  Rating: "Number",
  Currency: "Number",
  Address: "Object",
  FullName: "Object",
  Pointer: "Pointer",
  Relation: "Relation",
  Array: "Array",
  Position: "Number",
};

/** The options of a field in the class schema: only the ones it has (a stored `null` would count as a default). */
const columnOptions = (f: MetaField) => ({
  ...(f.targetClass ? { targetClass: f.targetClass } : {}),
  ...(f.required ? { required: true } : {}),
  ...(f.defaultValue !== undefined && f.defaultValue !== null
    ? { defaultValue: f.defaultValue }
    : {}),
});

/** A field as a request sends it, or 142. */
function checkField(field: MetaField): void {
  if (!field?.name || !field.type) {
    throw ZenithErrors.validationFailed("name y type son obligatorios para el campo.");
  }
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(field.name)) {
    throw ZenithErrors.validationFailed(`'${field.name}' no es un nombre de campo válido.`);
  }
  if (!FIELD_TYPES.includes(field.type)) {
    throw ZenithErrors.validationFailed(
      `Tipo '${field.type}' no soportado. Usa: ${FIELD_TYPES.join(", ")}`,
    );
  }
  if ((field.type === "Pointer" || field.type === "Relation") && !field.targetClass) {
    throw ZenithErrors.validationFailed(`El campo '${field.name}' necesita targetClass.`);
  }
}

/** Prefijo protegido — el usuario no puede crear objetos con estos nombres */
const SYSTEM_CLASSES = new Set([
  "_User",
  "_Role",
  "_Session",
  "_File",
  "_Tenant",
  "ERP_Audit",
  "WorkspaceMember",
  "WorkspaceInvitation",
  "ZenithApiKey",
  "ZenithView",
  "ZenithViewFilter",
  "ZenithViewSort",
  "ZenithViewField",
  "Note",
  "Task",
  "Comment",
  "Attachment",
  "Contact",
  "Lead",
  "Deal",
  "Account",
  "Pipeline",
  "Campaign",
  "Activity",
  "CRM_Insight",
  "Product",
  "Order",
  "ErpOrder",
  "Invoice",
  "Employee",
  "Warehouse",
  "InventoryEntry",
]);

/**
 * Trait that provides the runtime custom objects and custom fields API (`metadata`) and its routes
 * under `/zen/metadata` (`metadata_routes`). Objects are persisted in `_CustomObject` and their
 * fields are applied to the class schema through the `schema` capability, so a new entity gets
 * CRUD, views, search and API support without a redeploy.
 *
 * @barrits-trait ZenithMetadata
 * @barrits-summary ZenithMetadata
 * @barrits-provides metadata_routes, metadata
 * @barrits-consumes db, schema
 * @barrits-stability stable
 * @barrits-runtime deno
 */
export const MetadataTrait: AnyTraitDescriptor = createTraitDescriptor({
  name: "ZenithMetadata",
  provides: ["metadata_routes", "metadata"],
  consumes: ["db", "schema"],
  state: [],
  runtimes: ["deno"],

  summary:
    "Custom Objects and Custom Fields runtime API. Create any business entity with full CRUD, views, search and API support — no redeploy needed.",

  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    const schema = deps.traits["schema"];

    // Read each time: another instance may have changed them.
    const objectNamed = async (name: string): Promise<MetaObject> => {
      const [obj] = await db.find("_CustomObject", { name });
      if (!obj) throw ZenithErrors.notFound("CustomObject", name);
      return obj;
    };

    const api = {
      // ── Custom Objects ─────────────────────────────────────────────────────

      async listObjects(): Promise<{ objects: MetaObject[] }> {
        const all: MetaObject[] = await db.find("_CustomObject", {});
        return { objects: all.sort((a, b) => a.name.localeCompare(b.name)) };
      },

      async getObject(name: string): Promise<MetaObject> {
        return await objectNamed(name);
      },

      async createObject(
        data: {
          name: string;
          nameSingular?: string;
          namePlural?: string;
          icon?: string;
          description?: string;
          fields?: MetaField[];
        },
      ): Promise<MetaObject> {
        const name = data.name?.trim();
        if (!name) throw ZenithErrors.validationFailed("name es obligatorio.");
        if (!/^[A-Z][A-Za-z0-9]+$/.test(name)) {
          throw ZenithErrors.validationFailed("name debe ser PascalCase (ej: CustomerOrder).");
        }
        // A class an engine trait keeps its data in is reserved too (core/cloud-schema.ts).
        if (SYSTEM_CLASSES.has(name) || traitClassOwner(name)) {
          throw ZenithErrors.forbidden(`'${name}' es un sistema de clase reservado.`);
        }
        const [taken] = await db.find("_CustomObject", { name });
        if (taken) throw ZenithErrors.validationFailed(`El objeto '${name}' ya existe.`);
        // Defining it again would replace its fields and open its permissions (CLP).
        if (await schema.resolve(name)) {
          throw ZenithErrors.validationFailed(`Ya hay una clase '${name}'.`);
        }
        (data.fields ?? []).forEach(checkField);

        // Campos base siempre incluidos (Parse compat)
        const baseFields: MetaField[] = [
          { name: "objectId", type: "String", isSystem: true },
          { name: "createdAt", type: "DateTime", isSystem: true },
          { name: "updatedAt", type: "DateTime", isSystem: true },
          { name: "ACL", type: "JSON", isSystem: true },
        ];

        const metaObj: MetaObject = {
          objectId: crypto.randomUUID(),
          name,
          nameSingular: data.nameSingular ?? name,
          namePlural: data.namePlural ?? `${name}s`,
          icon: data.icon,
          description: data.description,
          isCustom: true,
          fields: [...baseFields, ...(data.fields ?? [])],
          createdAt: now(),
          updatedAt: now(),
        };

        // The class first: if it cannot be defined, there is no object.
        await schema.defineClass(
          name,
          Object.fromEntries(
            (data.fields ?? []).map((f) => [f.name, {
              type: PARSE_TYPE[f.type],
              ...columnOptions(f),
            }]),
          ),
          {},
        );
        await db.create("_CustomObject", metaObj);
        return metaObj;
      },

      async updateObject(
        name: string,
        data: Partial<Pick<MetaObject, "nameSingular" | "namePlural" | "icon" | "description">>,
      ): Promise<MetaObject> {
        const obj = await objectNamed(name);
        const updated = { ...obj, ...data, updatedAt: now() };
        await db.update("_CustomObject", { objectId: obj.objectId }, updated);
        return updated;
      },

      async deleteObject(name: string): Promise<{ success: boolean }> {
        const obj = await objectNamed(name);
        if (!obj.isCustom) {
          throw ZenithErrors.forbidden(`No se puede eliminar un objeto de sistema.`);
        }
        await db.delete("_CustomObject", { objectId: obj.objectId });
        return { success: true };
      },

      // ── Custom Fields ──────────────────────────────────────────────────────

      async addField(objectName: string, field: MetaField): Promise<MetaObject> {
        const obj = await objectNamed(objectName);
        checkField(field);
        if (obj.fields.find((f) => f.name === field.name)) {
          throw ZenithErrors.validationFailed(
            `El campo '${field.name}' ya existe en '${objectName}'.`,
          );
        }

        await schema.addColumn(
          objectName,
          field.name,
          PARSE_TYPE[field.type],
          columnOptions(field),
        );
        obj.fields.push(field);
        obj.updatedAt = now();
        await db.update("_CustomObject", { objectId: obj.objectId }, obj);
        return obj;
      },

      async updateField(
        objectName: string,
        fieldName: string,
        data: Partial<MetaField>,
      ): Promise<MetaObject> {
        const obj = await objectNamed(objectName);
        const idx = obj.fields.findIndex((f) => f.name === fieldName);
        if (idx < 0) throw ZenithErrors.notFound("Field", fieldName);
        if (obj.fields[idx].isSystem) {
          throw ZenithErrors.forbidden("Los campos de sistema no se pueden modificar.");
        }
        const field: MetaField = { ...obj.fields[idx], ...data, name: fieldName };
        checkField(field);
        await schema.addColumn(objectName, fieldName, PARSE_TYPE[field.type], columnOptions(field));
        obj.fields[idx] = field;
        obj.updatedAt = now();
        await db.update("_CustomObject", { objectId: obj.objectId }, obj);
        return obj;
      },

      async deleteField(objectName: string, fieldName: string): Promise<MetaObject> {
        const obj = await objectNamed(objectName);
        const field = obj.fields.find((f) => f.name === fieldName);
        if (!field) throw ZenithErrors.notFound("Field", fieldName);
        if (field.isSystem) {
          throw ZenithErrors.forbidden("Los campos de sistema no se pueden eliminar.");
        }
        await schema.deleteColumn(objectName, fieldName);
        obj.fields = obj.fields.filter((f) => f.name !== fieldName);
        obj.updatedAt = now();
        await db.update("_CustomObject", { objectId: obj.objectId }, obj);
        return obj;
      },

      /** Retorna los tipos de campo y sus opciones de configuración */
      getFieldTypes() {
        return {
          types: FIELD_TYPES,
          descriptions: {
            String: "Texto de una línea",
            Text: "Texto multilínea",
            RichText: "Editor de bloque (JSON Tiptap/Lexical)",
            Number: "Número entero o decimal",
            Boolean: "Verdadero / Falso",
            Date: "Fecha",
            DateTime: "Fecha y hora",
            Email: "Email",
            Phone: "Teléfono con código de país",
            URL: "URL",
            JSON: "Objeto JSON libre",
            Select: "Lista desplegable (opciones configurables)",
            MultiSelect: "Selección múltiple (opciones configurables)",
            Rating: "Calificación 1-N estrellas",
            Currency: "Monto; la moneda (USD, EUR, MXN...) es del campo",
            Address: "Dirección estructurada (street, city, state, zip, country)",
            FullName: "Nombre completo (firstName + lastName)",
            Pointer: "Puntero a un objeto de otra clase",
            Relation: "Relación N:M",
            Array: "Array de valores",
            Position: "Float para drag & drop (Kanban)",
          },
        };
      },
    };

    const metadata_routes = [
      // Objects
      {
        method: "GET" as const,
        path: "/zen/metadata/objects",
        readOnly: true,
        _openapi: { summary: "Lista los Custom Objects", tags: ["Metadata"] },
        handler: async (_req: Request, _ctx: any) => {
          try {
            return jsonRes(await api.listObjects());
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        method: "GET" as const,
        path: "/zen/metadata/objects/:name",
        readOnly: true,
        _openapi: { summary: "Lee un Custom Object con sus campos", tags: ["Metadata"] },
        handler: async (req: Request, _ctx: any) => {
          try {
            const p = pathParams("/zen/metadata/objects/:name", req.url)!;
            return jsonRes(await api.getObject(p.name));
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        method: "POST" as const,
        path: "/zen/metadata/objects",
        _openapi: {
          summary: "Crea un Custom Object",
          description: "Genera su clase y su esquema.",
          tags: ["Metadata"],
        },
        handler: async (req: Request, _ctx: any) => {
          try {
            return jsonRes(await api.createObject(await req.json()), 201);
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        method: "PUT" as const,
        path: "/zen/metadata/objects/:name",
        _openapi: { summary: "Actualiza los metadatos de un Custom Object", tags: ["Metadata"] },
        handler: async (req: Request, _ctx: any) => {
          try {
            const p = pathParams("/zen/metadata/objects/:name", req.url)!;
            return jsonRes(await api.updateObject(p.name, await req.json()));
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        method: "DELETE" as const,
        path: "/zen/metadata/objects/:name",
        _openapi: { summary: "Borra un Custom Object", tags: ["Metadata"] },
        handler: async (req: Request, _ctx: any) => {
          try {
            const p = pathParams("/zen/metadata/objects/:name", req.url)!;
            await api.deleteObject(p.name);
            return NO_CONTENT;
          } catch (e) {
            return errRes(e);
          }
        },
      },
      // Fields
      {
        method: "POST" as const,
        path: "/zen/metadata/objects/:name/fields",
        _openapi: { summary: "Añade un campo a un Custom Object", tags: ["Metadata"] },
        handler: async (req: Request, _ctx: any) => {
          try {
            const p = pathParams("/zen/metadata/objects/:name/fields", req.url)!;
            return jsonRes(await api.addField(p.name, await req.json()), 201);
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        method: "PUT" as const,
        path: "/zen/metadata/objects/:name/fields/:fieldName",
        _openapi: { summary: "Actualiza un campo de un Custom Object", tags: ["Metadata"] },
        handler: async (req: Request, _ctx: any) => {
          try {
            const p = pathParams("/zen/metadata/objects/:name/fields/:fieldName", req.url)!;
            return jsonRes(await api.updateField(p.name, p.fieldName, await req.json()));
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        method: "DELETE" as const,
        path: "/zen/metadata/objects/:name/fields/:fieldName",
        _openapi: { summary: "Borra un campo de un Custom Object", tags: ["Metadata"] },
        handler: async (req: Request, _ctx: any) => {
          try {
            const p = pathParams("/zen/metadata/objects/:name/fields/:fieldName", req.url)!;
            await api.deleteField(p.name, p.fieldName);
            return NO_CONTENT;
          } catch (e) {
            return errRes(e);
          }
        },
      },
      // Types reference
      {
        method: "GET" as const,
        path: "/zen/metadata/field-types",
        readOnly: true,
        _openapi: { summary: "Tipos de campo disponibles", tags: ["Metadata"] },
        handler: async (_req: Request, _ctx: any) => jsonRes(api.getFieldTypes()),
      },
    ];

    const labels = {
      nameSingular: "string",
      namePlural: "string",
      icon: "string",
      description: "string",
    };
    const field = {
      name: "string!",
      type: oneOf(FIELD_TYPES),
      label: "string",
      description: "string",
      required: "boolean",
      defaultValue: "any",
      options: listOf(object({ value: "string!", label: "string!", color: "string" })),
      targetClass: "string Pointer y Relation: la clase a la que apunta",
      currency: "string Currency: su código ISO 4217",
      maxRating: "integer Rating: el valor más alto",
    };
    describeBodies(metadata_routes, {
      "POST /zen/metadata/objects": object({
        name: "string! La clase, en PascalCase",
        ...labels,
        fields: listOf(object(field)),
      }),
      "PUT /zen/metadata/objects/:name": object(labels),
      "POST /zen/metadata/objects/:name/fields": object(field, { required: ["type"] }),
      "PUT /zen/metadata/objects/:name/fields/:fieldName": object({
        ...field,
        name: "string No cambia",
      }),
    });

    const meta = object({
      objectId: "string!",
      name: "string!",
      nameSingular: "string!",
      namePlural: "string!",
      icon: "string?",
      description: "string?",
      isCustom: "boolean!",
      fields: listOf(object({ ...field, isSystem: "boolean" })),
      createdAt: "date!",
      updatedAt: "date!",
    }, { required: ["fields"] });
    describeAnswers(metadata_routes, {
      "GET /zen/metadata/objects": object({ objects: listOf(meta) }, { required: ["objects"] }),
      "GET /zen/metadata/objects/:name": meta,
      "POST /zen/metadata/objects": { 201: meta },
      "PUT /zen/metadata/objects/:name": meta,
      "DELETE /zen/metadata/objects/:name": null,
      "POST /zen/metadata/objects/:name/fields": { 201: meta },
      "PUT /zen/metadata/objects/:name/fields/:fieldName": meta,
      "DELETE /zen/metadata/objects/:name/fields/:fieldName": null,
      "GET /zen/metadata/field-types": object({
        types: listOf(oneOf(FIELD_TYPES)),
        descriptions: mapOf({ type: "string" }, "Cada tipo con su explicación"),
      }, { required: ["types", "descriptions"] }),
    });

    return { metadata_routes, metadata: api };
  },
});
