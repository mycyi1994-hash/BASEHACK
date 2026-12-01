/**
 * The test wallet of the end-to-end harness (scripts/e2e-sepolia.mjs): an EIP-1193 provider backed by
 * a real key, pinned to Base Sepolia. The browser gets it as an injected wallet (EIP-1193
 * `window.ethereum` and an EIP-6963 announcement, `injectedWalletSource`), with every request
 * answered here in Node, where the key stays; the API-only mode sends through the same `request`.
 *
 * It can only ever act on chain 84532:
 * - `eth_chainId` answers 0x14a34 and nothing else; `wallet_switchEthereumChain` and
 *   `wallet_addEthereumChain` are refused for any other chain (so the app's Base mainnet paths, the
 *   index factory and the one-click buy, cannot be reached with it);
 * - before every signature or send it asks the RPC for its chain id and refuses anything but 84532,
 *   and it refuses a transaction that names another chain id;
 * - a raw transaction handed to `eth_sendRawTransaction` is decoded and refused unless it is for 84532;
 * - it signs transactions only: message and typed-data signatures are refused, as are batches
 *   (`wallet_sendCalls`), so the app takes its one-transaction-at-a-time path.
 *
 * The key is never logged, returned or put in an error.
 */
import { keccak256, parseTransaction, type Hex, type TransactionSerializable } from "viem";

export const E2E_CHAIN_ID = 84532;
export const E2E_CHAIN_HEX = "0x14a34";
export const E2E_WALLET_INFO = { uuid: "5c3f1c2e-8b1a-4d57-9f0b-e2e000084532", name: "Grabit E2E test wallet", rdns: "app.grabit.e2e", icon: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%23111'/%3E%3Cpath d='M9 16h14M16 9v14' stroke='%23fff' stroke-width='3'/%3E%3C/svg%3E" } as const;

export type Rpc = (method: string, params: unknown[]) => Promise<unknown>;
/** What the wallet needs of an account: its address and a transaction signature (viem's local account has both). */
export type Signer = { address: string; signTransaction: (transaction: TransactionSerializable) => Promise<Hex> };

export class WalletError extends Error {
  readonly code: number;
  constructor(code: number, message: string) { super(message); this.code = code; }
}

/** Reads the chain passes through to the RPC unchanged. Anything not listed, and not handled below, is refused. */
const READS = new Set([
  "eth_blockNumber", "eth_call", "eth_estimateGas", "eth_feeHistory", "eth_gasPrice", "eth_getBalance", "eth_getBlockByHash", "eth_getBlockByNumber", "eth_getCode", "eth_getLogs",
  "eth_getStorageAt", "eth_getTransactionByHash", "eth_getTransactionCount", "eth_getTransactionReceipt", "eth_maxPriorityFeePerGas", "eth_simulateV1", "web3_clientVersion",
]);

const hexOf = (value: bigint | number) => `0x${BigInt(value).toString(16)}`;
const quantity = (value: unknown, what: string): bigint => {
  if (typeof value !== "string" || !/^0x[0-9a-f]+$/i.test(value)) throw new WalletError(-32602, `The transaction's ${what} is not a hex quantity.`);
  return BigInt(value);
};
const chainOf = (value: unknown): number | null => {
  if (value === undefined || value === null) return null;
  if (typeof value === "number") return value;
  if (typeof value === "string" && /^0x[0-9a-f]+$/i.test(value)) return Number(BigInt(value));
  return NaN;
};

type TransactionRequest = { from?: unknown; to?: unknown; data?: unknown; input?: unknown; value?: unknown; gas?: unknown; gasPrice?: unknown; maxFeePerGas?: unknown; maxPriorityFeePerGas?: unknown; nonce?: unknown; chainId?: unknown };

export type TestWallet = {
  address: string;
  /** EIP-1193 `request`. Throws WalletError (with an EIP-1193 code) for anything refused. */
  request(args: { method: string; params?: unknown }): Promise<unknown>;
  /** The hashes of the transactions it sent itself (`eth_sendTransaction`). */
  sent: string[];
  /**
   * The hashes of the transactions it signed for the page (`eth_signTransaction`): the app broadcasts
   * those itself, so the hash is the signed bytes' own. Signed is not mined: the harness reads each receipt.
   */
  signed: string[];
  /** Every method asked of it, in order, for the report. */
  asked: string[];
};

export function createTestWallet(options: { signer: Signer; rpc: Rpc }): TestWallet {
  const { signer, rpc } = options;
  const address = signer.address.toLowerCase();
  const sent: string[] = [];
  const signed: string[] = [];
  const asked: string[] = [];

  /** The RPC's own chain id, asked afresh: a node that changed under the wallet is refused. */
  async function requireChain(): Promise<void> {
    const reported = chainOf(await rpc("eth_chainId", []));
    if (reported !== E2E_CHAIN_ID) throw new WalletError(4901, `The RPC reports chain ${reported}, not Base Sepolia (${E2E_CHAIN_ID}): the test wallet refuses to sign.`);
  }

  /** The transaction to sign: for this wallet, on 84532, with the caller's fee, gas and nonce or the chain's. */
  async function prepare(input: unknown): Promise<TransactionSerializable> {
    const tx = (input ?? {}) as TransactionRequest;
    if (typeof tx !== "object") throw new WalletError(-32602, "The transaction is not an object.");
    if (tx.from !== undefined && String(tx.from).toLowerCase() !== address) throw new WalletError(4100, "The transaction is from another account than the test wallet's.");
    const named = chainOf(tx.chainId);
    if (named !== null && named !== E2E_CHAIN_ID) throw new WalletError(4901, `The transaction names chain ${named}; the test wallet signs for Base Sepolia (${E2E_CHAIN_ID}) only.`);
    if (tx.to !== undefined && tx.to !== null && (typeof tx.to !== "string" || !/^0x[0-9a-f]{40}$/i.test(tx.to))) throw new WalletError(-32602, "The transaction's recipient is not an address.");
    const data = (tx.data ?? tx.input ?? "0x") as string;
    if (typeof data !== "string" || !/^0x([0-9a-f]{2})*$/i.test(data)) throw new WalletError(-32602, "The transaction's data is not hex.");
    await requireChain();
    const to = (tx.to ?? null) as Hex | null;
    const value = tx.value === undefined ? 0n : quantity(tx.value, "value");
    const nonce = tx.nonce === undefined ? Number(quantity(await rpc("eth_getTransactionCount", [address, "pending"]), "nonce")) : Number(quantity(tx.nonce, "nonce"));
    const gas = tx.gas === undefined ? quantity(await rpc("eth_estimateGas", [{ from: address, to, data, value: hexOf(value) }]), "gas") * 13n / 10n : quantity(tx.gas, "gas");
    const base = { chainId: E2E_CHAIN_ID, to, data: data as Hex, value, nonce, gas };
    if (tx.maxFeePerGas !== undefined) {
      const maxFeePerGas = quantity(tx.maxFeePerGas, "maxFeePerGas");
      return { ...base, type: "eip1559", maxFeePerGas, maxPriorityFeePerGas: tx.maxPriorityFeePerGas === undefined ? maxFeePerGas : quantity(tx.maxPriorityFeePerGas, "maxPriorityFeePerGas") };
    }
    // A legacy fee when the caller names one, as the app does; otherwise twice the node's price, for a base fee that moves.
    const gasPrice = tx.gasPrice === undefined ? quantity(await rpc("eth_gasPrice", []), "gasPrice") * 2n : quantity(tx.gasPrice, "gasPrice");
    return { ...base, type: "legacy", gasPrice };
  }

  async function request({ method, params }: { method: string; params?: unknown }): Promise<unknown> {
    asked.push(method);
    const list = Array.isArray(params) ? params : params === undefined ? [] : [params];
    switch (method) {
      case "eth_requestAccounts": case "eth_accounts": return [address];
      case "eth_chainId": return E2E_CHAIN_HEX;
      case "net_version": return String(E2E_CHAIN_ID);
      case "wallet_switchEthereumChain": case "wallet_addEthereumChain": {
        const wanted = chainOf((list[0] as { chainId?: unknown } | undefined)?.chainId);
        // 4902 is "unrecognised chain"; the app then offers to add it, and that is refused the same way.
        if (wanted !== E2E_CHAIN_ID) throw new WalletError(method === "wallet_switchEthereumChain" ? 4902 : 4001, `The test wallet stays on Base Sepolia (${E2E_CHAIN_ID}); it will not use chain ${wanted}.`);
        return null;
      }
      case "wallet_watchAsset": return true;
      case "wallet_getPermissions": case "wallet_requestPermissions": return [{ parentCapability: "eth_accounts" }];
      // No batching and no paymaster: the app sends one transaction at a time, paid by this wallet.
      case "wallet_getCapabilities": return {};
      case "eth_signTransaction": {
        const raw = await signer.signTransaction(await prepare(list[0]));
        signed.push(keccak256(raw as Hex));
        return raw;
      }
      case "eth_sendTransaction": {
        const raw = await signer.signTransaction(await prepare(list[0]));
        const hash = await rpc("eth_sendRawTransaction", [raw]);
        if (typeof hash !== "string" || !/^0x[0-9a-f]{64}$/i.test(hash)) throw new WalletError(-32603, "The RPC returned no transaction hash.");
        sent.push(hash);
        return hash;
      }
      case "eth_sendRawTransaction": {
        // What the app broadcasts after `eth_signTransaction`: checked again, whoever signed it.
        let chain: number | undefined;
        try { chain = parseTransaction(list[0] as Hex).chainId; } catch { throw new WalletError(-32602, "The raw transaction could not be read."); }
        if (chain !== E2E_CHAIN_ID) throw new WalletError(4901, `The raw transaction is for chain ${chain ?? "none"}, not Base Sepolia (${E2E_CHAIN_ID}).`);
        await requireChain();
        return rpc(method, list);
      }
      default:
        if (READS.has(method)) return rpc(method, list);
        throw new WalletError(4200, `The test wallet does not support ${method}.`);
    }
  }
  return { address, request, sent, signed, asked };
}

/** `{ result }` or `{ error: { code, message } }`, the shape the page's stub turns back into a return or a throw. Never throws. */
export async function answer(wallet: Pick<TestWallet, "request">, method: string, params: unknown): Promise<{ result: unknown } | { error: { code: number; message: string } }> {
  try {
    return { result: await wallet.request({ method, params }) };
  } catch (error) {
    const code = error instanceof WalletError ? error.code : typeof (error as { code?: unknown })?.code === "number" ? (error as { code: number }).code : -32603;
    // An RPC error can quote its URL; the page only needs to know it failed.
    const message = (error instanceof Error ? error.message : "The request failed.").replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, "[url]").split("\n")[0].slice(0, 300);
    return { error: { code, message } };
  }
}

/**
 * The script the browser runs before the page's own: an EIP-1193 provider at `window.ethereum`
 * announced with EIP-6963, whose every request goes to `window[bridge](method, params)` (exposed by
 * Playwright, answered by `answer`). It holds no key.
 */
export function injectedWalletSource(address: string, bridge = "__grabitE2eWallet"): string {
  return `(() => {
  const info = Object.freeze(${JSON.stringify(E2E_WALLET_INFO)});
  const listeners = {};
  const provider = {
    isGrabitE2e: true,
    on(event, listener) { (listeners[event] ||= []).push(listener); return provider; },
    removeListener(event, listener) { listeners[event] = (listeners[event] || []).filter(item => item !== listener); return provider; },
    async request(args) {
      const reply = await window[${JSON.stringify(bridge)}](args.method, args.params === undefined ? [] : args.params);
      if (reply.error) { const error = new Error(reply.error.message); error.code = reply.error.code; throw error; }
      return reply.result;
    },
    selectedAddress: ${JSON.stringify(address.toLowerCase())},
    chainId: ${JSON.stringify(E2E_CHAIN_HEX)},
  };
  const announce = () => window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: Object.freeze({ info, provider }) }));
  window.addEventListener("eip6963:requestProvider", announce);
  try { Object.defineProperty(window, "ethereum", { value: provider, configurable: true, writable: false }); } catch { window.ethereum = provider; }
  announce();
})();`;
}
