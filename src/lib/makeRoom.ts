import { useSyncExternalStore } from "react";

import { RpcError } from "../api/transport";

/** The actions the server refused because the account has its 5 computers on the relay, to run again once one is removed. */
let retries: (() => void)[] | null = null;
const listeners = new Set<() => void>();
const set = (r: typeof retries) => {
  retries = r;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** Asks which computer to remove when `e` is the account's computers being full, and runs `retry` once one is. False for any other error. */
export function askRoom(e: unknown, retry: () => void): boolean {
  if (!(e instanceof RpcError && e.code === "too_many_devices")) return false;
  set([...(retries ?? []), retry]);
  return true;
}

export const useRoomAsk = () => useSyncExternalStore(subscribe, () => retries);

/** Close the ask; `retry` runs again the actions that waited for it. */
export function endRoom(retry: boolean) {
  const r = retries;
  set(null);
  if (retry) r?.forEach((f) => f());
}
