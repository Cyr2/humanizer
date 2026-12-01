import type { Mode } from "@humanizer/protocol";
import { get, set } from "idb-keyval";
import type { Done } from "./jobs.ts";

/** A finished document, kept in this browser only: the server keeps nothing. */
export type Entry = { id: string; name: string; mode: Mode; at: number; result: Done };

const KEY = "history";
const KEEP = 30;

export async function history(): Promise<Entry[]> {
  try {
    return (await get<Entry[]>(KEY)) ?? [];
  } catch {
    // Private browsing or storage refused: no history, the rest still works.
    return [];
  }
}

export async function remember(entry: Entry): Promise<void> {
  try {
    await set(KEY, [entry, ...(await history()).filter((e) => e.id !== entry.id)].slice(0, KEEP));
  } catch {
    // Same as above: a history that cannot be written is simply not kept.
  }
}

export async function forget(id: string): Promise<Entry[]> {
  const left = (await history()).filter((e) => e.id !== id);
  try {
    await set(KEY, left);
  } catch {
    // Nothing to do: the list shown is still right for this visit.
  }
  return left;
}
