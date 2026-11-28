"use client";

import { useEffect } from "react";
import { connectMiniApp, mightBeMiniApp, setMiniAppWallet } from "@/lib/wallet/providers";

/**
 * Inside a Farcaster mini app host: calls `sdk.actions.ready()` once the page has drawn (the host shows
 * its splash screen until then) and hands the host's wallet to the wallet picker (lib/wallet/providers.ts).
 * Outside a host, nothing is loaded and nothing happens.
 */
export function MiniAppReady() {
  useEffect(() => {
    // The frameable badges under /embed/ are framed by other sites, never by a mini app host.
    if (window.location.pathname.startsWith("/embed/") || !mightBeMiniApp(window as unknown as { parent?: unknown; self?: unknown; ReactNativeWebView?: unknown })) return;
    let alive = true;
    connectMiniApp().then(result => { if (alive && result.provider) setMiniAppWallet(result.provider); }).catch(() => { /* Not a host, or it did not answer: the page works as a web page. */ });
    return () => { alive = false; };
  }, []);
  return null;
}
