import { createContext } from "react";
import type { P4IntegrationInitial } from "@/types/p4-integration";

type Target<T> = T & { close: () => void };
export interface P4Dialogs {
  integration: Target<{ initial: P4IntegrationInitial }> | null;
  stream: { close: () => void } | null;
  scan: Target<{ operation: "clean" | "reconcile"; scope?: string; key: string }> | null;
  switchStream: Target<{ target: string }> | null;
  update: Target<{ stream: string; disabled: boolean; apply: () => void }> | null;
  login: { open: boolean; id: number; client: string; port: string; user: string; finish: (password: string | null, remember?: boolean) => void };
}
export const P4DialogContext = createContext<P4Dialogs | null>(null);
