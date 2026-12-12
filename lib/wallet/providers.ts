/**
 * The one wallet abstraction every wallet flow goes through (connect, switch or add Base Sepolia,
 * invest, redeem, lending, liquidity, portfolio): the visitor picks a wallet, and the pages talk to
 * its EIP-1193 provider.
 *
 * - Injected wallets are found with EIP-6963 (each announces a name, an icon, an rdns and its own
 *   provider), so several extensions never fight over `window.ethereum`. A browser with a legacy
 *   wallet that announces nothing still offers `window.ethereum`.
 * - Base Account, Coinbase's smart wallet, comes from the Base Account SDK (`@base-org/account`),
 *   loaded only when the visitor picks it (see `loadBaseAccount`). It needs no app id or key.
 *
 * The choice is remembered in localStorage as a convenience; nothing else is stored.
 */

export type Eip1193Provider = {
  request: (request: { method: string; params?: unknown[] | Record<string, unknown> }) => Promise<unknown>;
  on?: (event: string, listener: (...args: unknown[]) => void) => void;
  removeListener?: (event: string, listener: (...args: unknown[]) => void) => void;
};

/** EIP-6963 `EIP6963ProviderInfo`. */
export type Eip6963Info = { uuid: string; name: string; icon: string; rdns: string };
export type Eip6963Detail = { info: Eip6963Info; provider: Eip1193Provider };

export type WalletKind = "injected" | "base-account" | "miniapp";
export type WalletOption = {
  /** "eip6963:<rdns>", "injected" (window.ethereum) or "base-account". */
  id: string;
  name: string;
  /** A data: URI from the wallet's announcement; null for the legacy injected wallet and Base Account. */
  icon: string | null;
  kind: WalletKind;
  /** Known for injected wallets; Base Account's is created when it is picked. */
  provider: Eip1193Provider | null;
};

export const BASE_ACCOUNT_ID = "base-account";
/** The wallet a Farcaster mini app host gives the page (`sdk.wallet.getEthereumProvider()`). */
export const MINIAPP_WALLET_ID = "miniapp";
export const LEGACY_INJECTED_ID = "injected";
export const WALLET_CHOICE_KEY = "grabit-wallet-choice";

/** EIP-6963 requires the icon to be a data URI; anything else is dropped rather than loaded. */
const safeIcon = (icon: unknown) => typeof icon === "string" && /^data:image\/(svg\+xml|png|jpeg|webp|gif)[;,]/i.test(icon) ? icon : null;

function validDetail(detail: unknown): detail is Eip6963Detail {
  const value = detail as Eip6963Detail | null;
  return Boolean(value?.info && typeof value.info.uuid === "string" && typeof value.info.name === "string" && typeof value.info.rdns === "string" && value.provider && typeof value.provider.request === "function");
}

/**
 * Listens for EIP-6963 announcements on `target` (the window) and asks every wallet to announce
 * itself. `onChange` gets the announced wallets, one per rdns (the latest announcement wins), in the
 * order they first announced. Returns a function that stops listening.
 */
export function discoverWallets(target: EventTarget, onChange: (wallets: Eip6963Detail[]) => void): () => void {
  const byRdns = new Map<string, Eip6963Detail>();
  const announced = (event: Event) => {
    const detail = (event as CustomEvent).detail;
    if (!validDetail(detail)) return;
    byRdns.set(detail.info.rdns || detail.info.uuid, Object.freeze({ info: { ...detail.info }, provider: detail.provider }));
    onChange([...byRdns.values()]);
  };
  target.addEventListener("eip6963:announceProvider", announced);
  target.dispatchEvent(new Event("eip6963:requestProvider"));
  return () => target.removeEventListener("eip6963:announceProvider", announced);
}

/**
 * The wallets to offer: every announced wallet, then the legacy `window.ethereum` when it is not one of
 * them, then Base Account. The Coinbase Wallet extension, when installed, is an injected wallet like
 * any other; Base Account is the smart wallet in a popup and needs no extension.
 */
export function walletOptions(announced: readonly Eip6963Detail[], legacy: Eip1193Provider | null | undefined, miniapp: Eip1193Provider | null = null): WalletOption[] {
  // Inside a mini app, the host's wallet comes first: it is the wallet the visitor is already in.
  const host: WalletOption[] = miniapp ? [{ id: MINIAPP_WALLET_ID, name: "Mini app wallet", icon: null, kind: "miniapp", provider: miniapp }] : [];
  const options: WalletOption[] = [...host, ...announced.map(detail => ({ id: `eip6963:${detail.info.rdns || detail.info.uuid}`, name: detail.info.name.trim() || "Browser wallet", icon: safeIcon(detail.info.icon), kind: "injected" as const, provider: detail.provider }))];
  if (legacy && typeof legacy.request === "function" && !announced.some(detail => detail.provider === legacy)) {
    options.push({ id: LEGACY_INJECTED_ID, name: "Browser wallet", icon: null, kind: "injected", provider: legacy });
  }
  options.push({ id: BASE_ACCOUNT_ID, name: "Base Account", icon: null, kind: "base-account", provider: null });
  return options;
}

/** The remembered choice, if it is still on offer; Base Account only once its provider exists again. */
export function restoreChoice(options: readonly WalletOption[], saved: string | null): WalletOption | null {
  if (!saved) return null;
  return options.find(option => option.id === saved) ?? null;
}

export function readChoice(storage: Pick<Storage, "getItem"> | null | undefined): string | null {
  try { return storage?.getItem(WALLET_CHOICE_KEY) ?? null; } catch { return null; }
}

export function writeChoice(storage: Pick<Storage, "setItem" | "removeItem"> | null | undefined, id: string | null) {
  try { if (id) storage?.setItem(WALLET_CHOICE_KEY, id); else storage?.removeItem(WALLET_CHOICE_KEY); } catch { /* A remembered wallet is a convenience. */ }
}

/** Smart-wallet providers (Base Account): they cannot sign a raw transaction and pick their own nonce and fee. */
const smartWallets = new WeakSet<object>();
export const markSmartWallet = (provider: Eip1193Provider) => { smartWallets.add(provider); return provider; };
export const isSmartWallet = (provider: object | null | undefined) => Boolean(provider && smartWallets.has(provider));

/** Base mainnet: the one chain besides the settlement rail a wallet is asked to send on (creating an index). */
export const BASE_MAINNET_CHAIN_ID = 8453;

/**
 * What the Base Account SDK is created with (`createBaseAccountSDK`, `@base-org/account`): the
 * settlement rail first, as the default chain, then Base mainnet, so `wallet_switchEthereumChain`
 * to Base works for the Index Builder's `createIndex` (the SDK switches only to chains listed here).
 */
export function baseAccountOptions(origin: string, chainId: number, dataSuffix: `0x${string}` | null) {
  return {
    appName: "Basegate",
    appLogoUrl: `${origin}/favicon.svg`,
    appChainIds: chainId === BASE_MAINNET_CHAIN_ID ? [chainId] : [chainId, BASE_MAINNET_CHAIN_ID],
    // The SDK appends a data suffix to the smart account's calldata (its `preference.attribution`): the
    // Builder Code, when one is configured (lib/builder-code.ts).
    preference: { telemetry: false, ...(dataSuffix ? { attribution: { dataSuffix } } : {}) },
  };
}

type BaseAccountModule = { createBaseAccountSDK: (options: ReturnType<typeof baseAccountOptions>) => { getProvider: () => Eip1193Provider } };

let baseAccount: Promise<Eip1193Provider> | null = null;
/**
 * Base Account's provider, from the SDK loaded on first use so pages that never connect it do not
 * download it. One provider per page.
 */
export function loadBaseAccount(origin: string, chainId: number, dataSuffix: `0x${string}` | null, load: () => Promise<BaseAccountModule> = () => import("@base-org/account") as unknown as Promise<BaseAccountModule>): Promise<Eip1193Provider> {
  baseAccount ??= load().then(module => markSmartWallet(module.createBaseAccountSDK(baseAccountOptions(origin, chainId, dataSuffix)).getProvider())).catch(error => { baseAccount = null; throw error; });
  return baseAccount;
}

/**
 * Whether the page may be inside a mini app host: framed (a web client's iframe) or in a React Native
 * WebView (the mobile clients). Only then is the mini app SDK loaded and asked.
 */
export function mightBeMiniApp(win: { parent?: unknown; self?: unknown; ReactNativeWebView?: unknown } | null | undefined): boolean {
  return Boolean(win && (win.ReactNativeWebView || (win.parent && win.parent !== win.self)));
}

type MiniAppModule = { sdk: { isInMiniApp: () => Promise<boolean>; actions: { ready: () => Promise<void> }; wallet: { getEthereumProvider: () => Promise<unknown> } } };

/**
 * Inside a Farcaster mini app: tells the host the page is ready (`sdk.actions.ready()`, without which
 * the host keeps its splash screen) and returns the host's EIP-1193 wallet, or null when the host has
 * none. Null outside a mini app, where nothing is called. The SDK (`@farcaster/miniapp-sdk` 0.4.0) is
 * loaded only here.
 */
export async function connectMiniApp(load: () => Promise<MiniAppModule> = () => import("@farcaster/miniapp-sdk") as unknown as Promise<MiniAppModule>): Promise<{ inMiniApp: boolean; provider: Eip1193Provider | null }> {
  const { sdk } = await load();
  if (!await sdk.isInMiniApp()) return { inMiniApp: false, provider: null };
  await sdk.actions.ready();
  const provider = await sdk.wallet.getEthereumProvider().catch(() => undefined) as Eip1193Provider | undefined;
  return { inMiniApp: true, provider: provider && typeof provider.request === "function" ? provider : null };
}

let miniappWallet: Eip1193Provider | null = null;
const miniappListeners = new Set<(provider: Eip1193Provider | null) => void>();
/** The mini app host's wallet, once found (app/product-ui/MiniApp.tsx), for the wallet picker. */
export const currentMiniAppWallet = () => miniappWallet;
export function setMiniAppWallet(provider: Eip1193Provider | null) {
  miniappWallet = provider;
  for (const listener of miniappListeners) listener(provider);
}
export function onMiniAppWallet(listener: (provider: Eip1193Provider | null) => void): () => void {
  miniappListeners.add(listener);
  return () => miniappListeners.delete(listener);
}
