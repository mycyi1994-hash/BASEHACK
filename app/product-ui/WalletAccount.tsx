"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { FUND_DEPLOYMENT } from "@/lib/stocks/fund";
import {
  BASE_ACCOUNT_ID, MINIAPP_WALLET_ID, currentMiniAppWallet, discoverWallets, loadBaseAccount, onMiniAppWallet, readChoice, restoreChoice, walletOptions, writeChoice,
  type Eip1193Provider, type Eip6963Detail, type WalletOption,
} from "@/lib/wallet/providers";
import { useClientConfig } from "./ClientConfig";
import { Icon } from "./Icons";

type WalletState = {
  address: string; source: "wallet" | "watch"; busy: boolean; message: string;
  /** The chosen wallet's EIP-1193 provider; null until the visitor picks one. Every wallet flow uses it. */
  provider: Eip1193Provider | null;
  /** The chosen wallet's name, for messages. */
  walletName: string | null;
  /** Connects the chosen wallet, or asks which wallet to use when none is chosen. */
  connect: () => Promise<void>;
  /** Asks which wallet to use, even when one is chosen. */
  chooseWallet: () => void;
  watch: (address: string) => boolean; clearWatch: () => void;
};
const Context = createContext<WalletState | null>(null);
const WATCH_KEY = "grabit-public-ledger-address";
const isAddress = (value: unknown): value is string => typeof value === "string" && /^0x[0-9a-f]{40}$/i.test(value);
/** The first account a wallet shares, lowercase; empty when it shares none. */
const sharedWalletAccount = (value: unknown): string => Array.isArray(value) && isAddress(value[0]) ? value[0].toLowerCase() : "";
const storage = () => { try { return window.localStorage; } catch { return null; } };

export function WalletAccountProvider({ children }: { children: ReactNode }) {
  const config = useClientConfig();
  const [address, setAddress] = useState("");
  const [source, setSource] = useState<"wallet" | "watch">("wallet");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [announced, setAnnounced] = useState<Eip6963Detail[]>([]);
  const [legacy, setLegacy] = useState<Eip1193Provider | null>(null);
  const [miniapp, setMiniapp] = useState<Eip1193Provider | null>(null);
  const [chosen, setChosen] = useState<{ option: WalletOption; provider: Eip1193Provider } | null>(null);
  const [picking, setPicking] = useState(false);
  const revision = useRef(0);
  const alive = useRef(true);
  const activeSource = useRef<"wallet" | "watch">("wallet");
  const restored = useRef(false);
  const remember = (value: string) => { try { if (value) sessionStorage.setItem(WATCH_KEY, value); else sessionStorage.removeItem(WATCH_KEY); } catch { /* A public address is optional browser convenience. */ } };
  const apply = useCallback((value: unknown) => {
    revision.current += 1;
    activeSource.current = "wallet";
    setAddress(sharedWalletAccount(value)); setSource("wallet"); setMessage(""); remember("");
  }, []);

  // EIP-6963 discovery, plus a legacy window.ethereum that announces nothing.
  useEffect(() => {
    const stop = discoverWallets(window, setAnnounced);
    queueMicrotask(() => setLegacy((window as { ethereum?: Eip1193Provider }).ethereum ?? null));
    return stop;
  }, []);

  // Inside a Farcaster mini app, the host's wallet (app/product-ui/MiniApp.tsx): offered first, and
  // used straight away when no other wallet was chosen, since it is the wallet the visitor is in.
  useEffect(() => {
    const found = (target: Eip1193Provider | null) => {
      setMiniapp(target);
      if (target) setChosen(current => current ?? { option: walletOptions([], null, target)[0], provider: target });
    };
    const existing = currentMiniAppWallet();
    if (existing) queueMicrotask(() => found(existing));
    return onMiniAppWallet(found);
  }, []);

  // The public address being viewed, kept for this tab.
  useEffect(() => {
    let watchAddress = "";
    try { watchAddress = sessionStorage.getItem(WATCH_KEY) ?? ""; } catch { /* Storage can be disabled. */ }
    if (!isAddress(watchAddress)) return;
    activeSource.current = "watch";
    queueMicrotask(() => { setAddress(watchAddress.toLowerCase()); setSource("watch"); });
  }, []);

  // The wallet chosen on an earlier visit, once it has announced itself again; read without prompting.
  useEffect(() => {
    // Base Account is created with the Builder Code suffix, so it waits for the page's config.
    if (restored.current || chosen || !config.eligibility) return;
    const saved = readChoice(storage());
    if (!saved) { restored.current = true; return; }
    if (saved === BASE_ACCOUNT_ID) {
      restored.current = true;
      // Picked before, so its SDK is loaded to restore its session.
      void loadBaseAccount(window.location.origin, FUND_DEPLOYMENT.chainId, config.builderDataSuffix).then(provider => {
        if (alive.current) setChosen(current => current ?? { option: walletOptions([], null).find(option => option.id === BASE_ACCOUNT_ID)!, provider });
      }).catch(() => {});
      return;
    }
    if (saved === MINIAPP_WALLET_ID) { restored.current = true; return; }
    const option = restoreChoice(walletOptions(announced, legacy), saved);
    if (option?.provider) { restored.current = true; const found = { option, provider: option.provider }; queueMicrotask(() => { if (alive.current) setChosen(current => current ?? found); }); }
  }, [announced, legacy, chosen, config.eligibility, config.builderDataSuffix]);

  // The chosen wallet's account, and its changes.
  const provider = chosen?.provider ?? null;
  useEffect(() => {
    alive.current = true;
    if (!provider) return () => { alive.current = false; };
    const expected = revision.current;
    if (activeSource.current === "wallet") void provider.request({ method: "eth_accounts" }).then(value => { if (alive.current && expected === revision.current) apply(value); }).catch(() => {});
    const changed = (...args: unknown[]) => { if (alive.current && activeSource.current === "wallet") apply(args[0]); };
    const disconnected = () => { if (alive.current && activeSource.current === "wallet") apply([]); };
    provider.on?.("accountsChanged", changed); provider.on?.("disconnect", disconnected);
    return () => { alive.current = false; revision.current += 1; provider.removeListener?.("accountsChanged", changed); provider.removeListener?.("disconnect", disconnected); };
  }, [provider, apply]);

  async function requestAccounts(target: Eip1193Provider) {
    const expected = ++revision.current;
    setBusy(true);
    try {
      const value = await target.request({ method: "eth_requestAccounts" });
      if (expected === revision.current) {
        apply(value);
        if (!sharedWalletAccount(value)) setMessage("No account was shared. You can try again.");
      }
    } catch (error) {
      if (expected === revision.current) setMessage((error as { code?: number }).code === 4001 ? "Connection cancelled. You can keep browsing." : "Connection could not finish. Check your wallet and try again.");
    } finally { setBusy(false); }
  }

  async function connectWith(option: WalletOption) {
    setPicking(false);
    setMessage("");
    let target = option.provider;
    if (option.kind === "base-account") {
      setBusy(true);
      try { target = await loadBaseAccount(window.location.origin, FUND_DEPLOYMENT.chainId, config.builderDataSuffix); } catch {
        setBusy(false);
        setMessage("Base Account could not be loaded. Check your connection and try again.");
        return;
      }
    }
    if (!target) return;
    setChosen({ option, provider: target });
    writeChoice(storage(), option.id);
    await requestAccounts(target);
  }

  async function connect() {
    if (busy) return;
    setMessage("");
    if (!chosen) { setPicking(true); return; }
    await requestAccounts(chosen.provider);
  }
  function watch(value: string) {
    if (!isAddress(value.trim())) { setMessage("Enter a valid public EVM address (0x followed by 40 characters)."); return false; }
    revision.current += 1;
    const normalized = value.trim().toLowerCase();
    activeSource.current = "watch";
    setAddress(normalized); setSource("watch"); setMessage(""); remember(normalized); return true;
  }
  function clearWatch() {
    revision.current += 1;
    activeSource.current = "wallet";
    setAddress(""); setSource("wallet"); setMessage(""); remember("");
  }
  const options = walletOptions(announced, legacy, miniapp);
  return <Context.Provider value={{ address, source, busy, message, provider, walletName: chosen?.option.name ?? null, connect, chooseWallet: () => setPicking(true), watch, clearWatch }}>
    {children}
    {picking && <WalletPicker options={options} onPick={option => void connectWith(option)} onClose={() => setPicking(false)} />}
  </Context.Provider>;
}

/** Which wallet to connect: the injected wallets that announced themselves, then Base Account. */
function WalletPicker({ options, onPick, onClose }: { options: WalletOption[]; onPick: (option: WalletOption) => void; onClose: () => void }) {
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    first.current?.focus();
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [onClose]);
  const injected = options.filter(option => option.kind === "injected");
  // Rendered beside the page's .grb-app frame, so it takes the app's tokens and type itself.
  return <div className="grb-app grb-wallet-picker-backdrop" onPointerDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="grb-wallet-picker" role="dialog" aria-modal="true" aria-labelledby="wallet-picker-title">
      <header><h2 id="wallet-picker-title">Connect a wallet</h2><button type="button" className="grb-text-button" onClick={onClose}>Close</button></header>
      <ul>
        {options.map((option, index) => <li key={option.id}><button type="button" ref={index === 0 ? first : undefined} onClick={() => onPick(option)}>
          <span className="grb-wallet-picker-icon" aria-hidden="true">{/* eslint-disable-next-line @next/next/no-img-element -- the wallet's own data: URI icon (EIP-6963) */}
          {option.icon ? <img src={option.icon} alt="" width={28} height={28} /> : <Icon name="wallet" size={20} />}</span>
          <span><b>{option.name}</b><small>{option.kind === "base-account" ? "Coinbase’s smart wallet. Opens in a window; no extension needed." : option.kind === "miniapp" ? "The wallet of the app you opened Basegate in" : option.id === "injected" ? "The wallet in this browser" : "Installed in this browser"}</small></span>
        </button></li>)}
      </ul>
      {!injected.length && <p className="grb-caption">No wallet extension was found in this browser. On a phone, you can also open this page in your wallet app’s browser. <a className="grb-inline-link" href="https://ethereum.org/en/wallets/find-wallet/" target="_blank" rel="noreferrer">Find a wallet <Icon name="external" size={14} /><span className="grb-sr-only"> (opens in a new tab)</span></a></p>}
      <p className="grb-caption">Connecting shares your address. Every transaction asks your wallet first, on Base Sepolia with demo funds.</p>
    </div>
  </div>;
}

export function useWalletAccount() {
  const state = useContext(Context);
  if (!state) throw new Error("Wallet account provider is required.");
  return state;
}
