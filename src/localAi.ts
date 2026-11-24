import { invoke } from "@tauri-apps/api/core";
export type LocalModel = { id: string; name: string; bytes: number; memory: string; installed: boolean; runtime: boolean; contextSizes: number[] };
export type LocalProgress = { phase: string; received: number; total: number; content: string };
export const localAi = {
  models: (): Promise<LocalModel[]> => invoke("local_ai_models"),
  download: (id: string): Promise<void> => invoke("local_ai_download", { id }),
  import: (id: string): Promise<boolean> => invoke("local_ai_import", { id }),
  remove: (id: string): Promise<void> => invoke("local_ai_remove", { id }),
  cancel: (): Promise<void> => invoke("local_ai_cancel"),
  progress: (): Promise<LocalProgress> => invoke("local_ai_progress"),
};
