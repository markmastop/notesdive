import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { desktop } from "./api";
let local = true;
let loaded: Promise<boolean> | undefined;
export const NETWORK_MODE_EVENT = "notesdive-network-mode";
export function networkMode(): Promise<boolean> {
  return loaded ??= (desktop ? invoke<boolean>("network_mode") : Promise.resolve(true)).then((value) => {
    local = value; window.dispatchEvent(new Event(NETWORK_MODE_EVENT)); return value;
  }).catch((error) => { loaded = undefined; throw error; });
}
export async function setNetworkMode(value: boolean): Promise<void> {
  await invoke("set_network_mode", { local: value });
  local = value; loaded = Promise.resolve(value); window.dispatchEvent(new Event(NETWORK_MODE_EVENT));
}
export function useLocalMode() {
  const [value, setValue] = useState(local);
  useEffect(() => {
    const update = () => setValue(local);
    window.addEventListener(NETWORK_MODE_EVENT, update);
    void networkMode().then(update).catch(() => {});
    return () => window.removeEventListener(NETWORK_MODE_EVENT, update);
  }, []);
  return value;
}
