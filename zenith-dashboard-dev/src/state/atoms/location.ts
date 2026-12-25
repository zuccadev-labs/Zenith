import { atom } from "jotai";
import { Zenith } from "@core/api/zenith";
import { sessionAtom } from "@core/state/session";

/** Where the page is. The address is the only source: `LocationSync` copies it here for the atoms that derive from it. */
export const locationAtom = atom({ pathname: "/", search: "" });

export interface Place {
  slug?: string;
  section?: string;
  name?: string;
}

const part = (text: string | undefined): string | undefined => {
  try {
    return text ? decodeURIComponent(text) : undefined;
  } catch {
    return undefined;
  }
};

export function readPlace(pathname: string): Place {
  const [, apps, slug, section, name] = pathname.split("/");
  return apps === "apps" ? { slug: part(slug), section: part(section), name: part(name) } : {};
}

const placeAtom = atom((get) => readPlace(get(locationAtom).pathname));
export const slugAtom = atom((get) => get(placeAtom).slug);
export const sectionAtom = atom((get) => get(placeAtom).section);
export const placeNameAtom = atom((get) => get(placeAtom).name);
export const searchAtom = atom((get) => get(locationAtom).search);

/** The app of the address, among the ones this operator may see. */
export const appAtom = atom((get) => get(sessionAtom)?.apps.find((a) => a.slug === get(slugAtom)) ?? null);

/** The user being browsed as in this app. */
export const browsingAsAtom = atom((get) => {
  const as = get(sessionAtom)?.browsingAs;
  return as && as.app === get(slugAtom) ? as : null;
});

const asUserAtom = atom((get) => get(browsingAsAtom) !== null);
export const zenithAtom = atom((get) => {
  const app = get(appAtom);
  return app ? new Zenith(app.slug, get(asUserAtom)) : null;
});

/** Whether the operator may write in this app. The server enforces it; here it decides what is shown. */
export const canWriteAtom = atom((get) => get(appAtom)?.readOnly === false);
export const canEditSchemaAtom = atom((get) =>
  get(canWriteAtom) && !get(asUserAtom) && !get(appAtom)?.preventSchemaEdits
);
