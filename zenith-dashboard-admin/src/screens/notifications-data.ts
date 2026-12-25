import { atom } from "jotai";
import { isMissing } from "@core/api/zenith";
import { resourceAtom } from "@core/state/resource";
import { ownerOf, zenithAtom } from "../state";

export interface Notice {
  objectId: string;
  title?: string;
  body: string;
  isRead: boolean;
  /** The record it is about. */
  targetClassName?: string;
  targetId?: string;
  createdAt: string | { iso: string };
}

export const PAGE = 20;
export const onlyUnreadAtom = atom(false);
export const pageAtom = atom(1);

export const listAtom = resourceAtom((get, signal) => {
  const page = get(pageAtom), unread = get(onlyUnreadAtom);
  return get(zenithAtom)?.call<{ results: Notice[]; total: number }>("/zen/notifications", {
    query: { limit: PAGE, skip: (page - 1) * PAGE, isRead: unread ? "false" : undefined },
    signal,
  }).catch((e) => {
    if (isMissing(e)) return { results: [], total: 0 };
    throw e;
  });
}, (get) => `${ownerOf(get)}\0${get(onlyUnreadAtom)}\0${get(pageAtom)}`);
