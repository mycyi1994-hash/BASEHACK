"use client";

import { createContext, useContext, type ReactNode } from "react";

/** What the server tells the page about this visitor and this deployment. */
export type ClientConfig = {
  /** The ERC-8021 Builder Code suffix the wallet flows append, or null when none is configured. */
  builderDataSuffix: `0x${string}` | null;
};

const DEFAULT_CONFIG: ClientConfig = { builderDataSuffix: null };
const Context = createContext<ClientConfig>(DEFAULT_CONFIG);

export function ClientConfigProvider({ children }: { children: ReactNode }) {
  return <Context.Provider value={DEFAULT_CONFIG}>{children}</Context.Provider>;
}

export function useClientConfig(): ClientConfig {
  return useContext(Context);
}
