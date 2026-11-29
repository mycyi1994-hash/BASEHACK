/**
 * Written by scripts/vault-simulate.mjs (npm run simulate:vault) from the run recorded in
 * fixtures/base-tokenized-stocks/vault-simulation.json; do not edit by hand.
 * tests/vault-simulation.test.mjs fails when it differs from that record.
 */
import type { VaultSimulationSummary } from "./simulate";

export const VAULT_SIMULATION: VaultSimulationSummary = {
  "recordedAt": "2026-11-29T16:50:24.563Z",
  "blockNumber": 63903202,
  "blockTime": "2026-11-29T16:50:16.000Z",
  "logicHash": "0xa5c5d22ee9a4641371b9cc93cee3e391d7ed95a416a234a4634c9df288fe7294",
  "usdcMicros": "200000000",
  "shares": "1960000",
  "moved": "784000",
  "legs": [
    {
      "symbol": "AAPLc",
      "bought": "7938019",
      "delivered": "7816402",
      "returned": "7816398",
      "left": "4"
    },
    {
      "symbol": "MSFTc",
      "bought": "5749880",
      "delivered": "5659410",
      "returned": "5659406",
      "left": "4"
    },
    {
      "symbol": "NVDAc",
      "bought": "18855024",
      "delivered": "18720764",
      "returned": "18720760",
      "left": "4"
    },
    {
      "symbol": "AMZNc",
      "bought": "11153645",
      "delivered": "11007259",
      "returned": "11007255",
      "left": "4"
    },
    {
      "symbol": "METAc",
      "bought": "4524582",
      "delivered": "4451027",
      "returned": "4451023",
      "left": "4"
    },
    {
      "symbol": "TSLAc",
      "bought": "7087945",
      "delivered": "7018663",
      "returned": "7018659",
      "left": "4"
    },
    {
      "symbol": "GOOGLc",
      "bought": "10221910",
      "delivered": "10139806",
      "returned": "10139802",
      "left": "4"
    }
  ],
  "gas": {
    "deploy": "1705784",
    "approveUsdc": "55437",
    "swaps": "2492268",
    "approveVault": "319002",
    "create": "396714",
    "moveShares": "51790",
    "redeemHolder": "332251",
    "redeemAccount": "207691"
  },
  "multiplier": [
    {
      "symbol": "AAPLc",
      "before": "1000500389301980219",
      "after": "2001000778603960438",
      "vaultRawBefore": "7816402",
      "vaultRawAfter": "7816402",
      "vaultUiBefore": "7820313",
      "vaultUiAfter": "15640626"
    },
    {
      "symbol": "NVDAc",
      "before": "1000537939576369481",
      "after": "500268969788184740",
      "vaultRawBefore": "18720764",
      "vaultRawAfter": "18720764",
      "vaultUiBefore": "18730834",
      "vaultUiAfter": "9365417"
    }
  ],
  "blocklist": {
    "policyId": "5",
    "policyKind": "blocklist",
    "transferIn": "PolicyForbids",
    "redeem": "TransferFailed"
  },
  "checks": {
    "passed": 23,
    "total": 23
  }
};
