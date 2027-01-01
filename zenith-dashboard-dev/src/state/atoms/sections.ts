import { atom } from "jotai";
import { canWriteAtom } from "./location";
import { serverFeaturesAtom, serverInfoAtom } from "./schemas";
import { providersAtom } from "./assistant";
import { hasPieceAtom, piecesAtom } from "./zenith";

export type SectionId =
  | "browser"
  | "cloud"
  | "logs"
  | "config"
  | "console"
  | "push"
  | "security"
  | "views"
  | "settings"
  | "assistant"
  | "health"
  | "pieces"
  | "keys"
  | "webhooks"
  | "automation"
  | "engine"
  | "flags"
  | "devices"
  | "data"
  | "customers";

export type EngineTab = "queue" | "migrations" | "cells" | "limits" | "encryption" | "audit";
export type DataTab = "backup" | "objects" | "segments" | "person";
export type CustomersTab = "tenants" | "licenses" | "usage";

const when = <T>(yes: unknown, ...ids: T[]): T[] => (yes ? ids : []);

export const engineTabsAtom = atom((get): EngineTab[] => {
  const has = get(hasPieceAtom);
  return [
    ...when<EngineTab>(has("queue"), "queue"),
    ...when<EngineTab>(has("migrations"), "migrations"),
    ...when<EngineTab>(has("cells"), "cells"),
    ...when<EngineTab>(has("rateLimit"), "limits"),
    ...when<EngineTab>(has("fieldEncryption"), "encryption"),
    ...when<EngineTab>(has("compliance"), "audit"),
  ];
});
export const customersTabsAtom = atom((get): CustomersTab[] => {
  const has = get(hasPieceAtom);
  return [
    ...when<CustomersTab>(has("multiTenant"), "tenants"),
    ...when<CustomersTab>(has("licenses"), "licenses"),
    ...when<CustomersTab>(has("metering"), "usage"),
  ];
});

/** A backup and a person take data out whole, which Zenith does not open to read-only access. */
export const dataTabsAtom = atom((get): DataTab[] => {
  const has = get(hasPieceAtom);
  const canWrite = get(canWriteAtom);
  return [
    ...when<DataTab>(canWrite && has("backup"), "backup"),
    ...when<DataTab>(has("metadata"), "objects"),
    ...when<DataTab>(has("segmentation"), "segments"),
    ...when<DataTab>(canWrite && has("segmentation"), "person"),
  ];
});

/** Sections this Zenith can fill, in two groups: Parse's, and Zenith's own. One it cannot is not in the menu. */
export const sectionsAtom = atom((get): { parse: SectionId[]; zenith: SectionId[] } => {
  const ready = get(serverInfoAtom).data !== undefined;
  const f = get(serverFeaturesAtom);
  const has = get(hasPieceAtom);
  // Zenith opens neither its log nor its API keys to read-only access.
  const canWrite = get(canWriteAtom);
  return {
    parse: [
      "browser",
      "cloud",
      ...when<SectionId>(canWrite, "logs"),
      ...when<SectionId>(ready && f.globalConfig?.read, "config"),
      "console",
      ...when<SectionId>(ready && (f.push?.immediatePush || f.push?.pushAudiences), "push"),
      "views",
      "security",
      "settings",
    ],
    zenith: [
      "health",
      ...when<SectionId>(canWrite && get(providersAtom).data?.length, "assistant"),
      ...when<SectionId>(get(piecesAtom).data?.length, "pieces"),
      ...when<SectionId>(canWrite && get(piecesAtom).data?.length, "keys"),
      ...when<SectionId>(has("webhooks"), "webhooks"),
      ...when<SectionId>(has("automation"), "automation"),
      ...when<SectionId>(has("featureFlags"), "flags"),
      ...when<SectionId>(has("iot"), "devices"),
      ...when<SectionId>(get(dataTabsAtom).length, "data"),
      ...when<SectionId>(get(engineTabsAtom).length, "engine"),
      ...when<SectionId>(get(customersTabsAtom).length, "customers"),
    ],
  };
});
