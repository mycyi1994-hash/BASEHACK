# Source verification: Base Sepolia (chain 84532)

The stack deployed on 30 Nov 2026 (`onchain/deployments/base-sepolia.json`, from commit
`d2644a8`). Solidity 0.8.28 (`v0.8.28+commit.7893614a`), optimizer 200 runs, `paris`, except the
two Uniswap v4 hooks, compiled for `cancun`; metadata hash `ipfs`.

## Sourcify: all 14 contracts, exact match

Verified on 2026-11-30 with `npm run verify:sourcify` in `onchain/`
(`scripts/verify-sourcify.mjs`): plain Node, no explorer API key, no `.env`, no transaction. It sends
each contract's `<Contract>.standard-input.json` from this folder (the exact solc input of the
deployed build) to Sourcify's API v2 (`POST https://sourcify.dev/server/v2/verify/84532/<address>`
with the compiler version, the contract's fully qualified name and its creation transaction), waits
for the job, and writes the result to [`sourcify.json`](sourcify.json). `-- --check` only asks what
Sourcify holds.

| Contract | Address | Sourcify | Verified source |
| --- | --- | --- | --- |
| `GrabitNavRegistry` | [`0x6ca0207434E8c97eE3981AbA9f47DE35245A5760`](https://sepolia.basescan.org/address/0x6ca0207434E8c97eE3981AbA9f47DE35245A5760) | exact match (creation and runtime bytecode, metadata hash included) | [repo.sourcify.dev/84532/0x6ca02074…](https://repo.sourcify.dev/84532/0x6ca0207434E8c97eE3981AbA9f47DE35245A5760) |
| `GrabitDemoDollar` | [`0x9E9671D355385f29E2c61c9dD332a761E54FB2c6`](https://sepolia.basescan.org/address/0x9E9671D355385f29E2c61c9dD332a761E54FB2c6) | exact match (creation and runtime bytecode, metadata hash included) | [repo.sourcify.dev/84532/0x9E9671D3…](https://repo.sourcify.dev/84532/0x9E9671D355385f29E2c61c9dD332a761E54FB2c6) |
| `GrabitBasketFund` | [`0x710aCBf23636dDbae7eb0c42999deF02a174B9D1`](https://sepolia.basescan.org/address/0x710aCBf23636dDbae7eb0c42999deF02a174B9D1) | exact match (creation and runtime bytecode, metadata hash included) | [repo.sourcify.dev/84532/0x710aCBf2…](https://repo.sourcify.dev/84532/0x710aCBf23636dDbae7eb0c42999deF02a174B9D1) |
| `GrabitNavFeed` | [`0x397C73D4c68F765cf9C7bf01Ea5EBf01F3E0144F`](https://sepolia.basescan.org/address/0x397C73D4c68F765cf9C7bf01Ea5EBf01F3E0144F) | exact match (creation and runtime bytecode, metadata hash included) | [repo.sourcify.dev/84532/0x397C73D4…](https://repo.sourcify.dev/84532/0x397C73D4c68F765cf9C7bf01Ea5EBf01F3E0144F) |
| `GrabitSessionGuard` | [`0xAef72D973052727a6d45b447643091F56CDBa810`](https://sepolia.basescan.org/address/0xAef72D973052727a6d45b447643091F56CDBa810) | exact match (creation and runtime bytecode, metadata hash included) | [repo.sourcify.dev/84532/0xAef72D97…](https://repo.sourcify.dev/84532/0xAef72D973052727a6d45b447643091F56CDBa810) |
| `GrabitLendingMarket` | [`0xAcdc39620c9d0908764B6B4db3f0514832Bdd4f3`](https://sepolia.basescan.org/address/0xAcdc39620c9d0908764B6B4db3f0514832Bdd4f3) | exact match (creation and runtime bytecode, metadata hash included) | [repo.sourcify.dev/84532/0xAcdc3962…](https://repo.sourcify.dev/84532/0xAcdc39620c9d0908764B6B4db3f0514832Bdd4f3) |
| `GrabitCallDesk` | [`0xD8F612ab82811188474665CdE66B4aa0c5d6E7B9`](https://sepolia.basescan.org/address/0xD8F612ab82811188474665CdE66B4aa0c5d6E7B9) | exact match (creation and runtime bytecode, metadata hash included) | [repo.sourcify.dev/84532/0xD8F612ab…](https://repo.sourcify.dev/84532/0xD8F612ab82811188474665CdE66B4aa0c5d6E7B9) |
| `GrabitPutDesk` | [`0x99d762F6a6c67B597aE04e1559Afa29B472c59Dd`](https://sepolia.basescan.org/address/0x99d762F6a6c67B597aE04e1559Afa29B472c59Dd) | exact match (creation and runtime bytecode, metadata hash included) | [repo.sourcify.dev/84532/0x99d762F6…](https://repo.sourcify.dev/84532/0x99d762F6a6c67B597aE04e1559Afa29B472c59Dd) |
| `GrabitMag7Pool` | [`0xd80db0040b8b0aCf5c0dF8B702b9F1D926585949`](https://sepolia.basescan.org/address/0xd80db0040b8b0aCf5c0dF8B702b9F1D926585949) | exact match (creation and runtime bytecode, metadata hash included) | [repo.sourcify.dev/84532/0xd80db004…](https://repo.sourcify.dev/84532/0xd80db0040b8b0aCf5c0dF8B702b9F1D926585949) |
| `GrabitNavArbitrage` | [`0xe5077Ca7C33538b27ae194Ced1605217C34dADF6`](https://sepolia.basescan.org/address/0xe5077Ca7C33538b27ae194Ced1605217C34dADF6) | exact match (creation and runtime bytecode, metadata hash included) | [repo.sourcify.dev/84532/0xe5077Ca7…](https://repo.sourcify.dev/84532/0xe5077Ca7C33538b27ae194Ced1605217C34dADF6) |
| `GrabitRwaLiquidityHook` | [`0xD8C0454300D1381656890BFC5Bce40E52AF6e8c0`](https://sepolia.basescan.org/address/0xD8C0454300D1381656890BFC5Bce40E52AF6e8c0) | exact match (creation and runtime bytecode, metadata hash included) | [repo.sourcify.dev/84532/0xD8C04543…](https://repo.sourcify.dev/84532/0xD8C0454300D1381656890BFC5Bce40E52AF6e8c0) |
| `GrabitV4Router` | [`0x900EBd70Aca637D32C08034AF99518Ef0c59eC4b`](https://sepolia.basescan.org/address/0x900EBd70Aca637D32C08034AF99518Ef0c59eC4b) | exact match (creation and runtime bytecode, metadata hash included) | [repo.sourcify.dev/84532/0x900EBd70…](https://repo.sourcify.dev/84532/0x900EBd70Aca637D32C08034AF99518Ef0c59eC4b) |
| `GrabitRangeLiquidityHook` | [`0x0B293ac373690D36167bB9f01A46f88F6d21E8C0`](https://sepolia.basescan.org/address/0x0B293ac373690D36167bB9f01A46f88F6d21E8C0) | exact match (creation and runtime bytecode, metadata hash included) | [repo.sourcify.dev/84532/0x0B293ac3…](https://repo.sourcify.dev/84532/0x0B293ac373690D36167bB9f01A46f88F6d21E8C0) |
| `GrabitRangeArbitrage` | [`0x5D16fe1814e4a42dBdA27448d69E01B6be58FBaE`](https://sepolia.basescan.org/address/0x5D16fe1814e4a42dBdA27448d69E01B6be58FBaE) | exact match (creation and runtime bytecode, metadata hash included) | [repo.sourcify.dev/84532/0x5D16fe18…](https://repo.sourcify.dev/84532/0x5D16fe1814e4a42dBdA27448d69E01B6be58FBaE) |

`exact_match` means the recompiled creation and runtime bytecode equal the chain's, including the
metadata hash, so the published source files are byte for byte the ones compiled (Sourcify used to
call this a "full match"). Anyone can ask again: `GET
https://sourcify.dev/server/v2/contract/84532/<address>?fields=compilation.fullyQualifiedName`.

Two things seen on the day:

- A minute after the deploy, before anything was submitted, Sourcify already listed
  `GrabitBasketFund`, `GrabitNavFeed`, `GrabitNavArbitrage` and `GrabitV4Router` as `match` (bytecode
  only) under sources named `Ganymede…`: its own guess from similar contracts of an earlier version
  of this project, verified elsewhere. Submitting our input replaced each with an exact match under
  the right name. The script therefore leaves only an `exact_match` alone.
- For some minutes after that upgrade the bare lookup (`/v2/contract/84532/<address>`) still answered
  `match` while the same lookup with `?fields=` answered `exact_match`; the script asks with `fields`.

Uniswap's `PoolManager` (`0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408`) is Uniswap's own contract and is not verified from here;
the deploy checks its code on chain against v4-core 1.0.2.

## Blockscout (base-sepolia.blockscout.com)

All 14 verified there too on 2026-11-30, without a key (`npm run verify:sourcify -- --blockscout`, result in
[`blockscout.json`](blockscout.json)). Blockscout showed the first two as verified by itself
within a minute of their verification on Sourcify (it does not say where it took them from: its
`is_verified_via_sourcify` flag is false); the other twelve were sent to its own API (`POST
/api/v2/smart-contracts/<address>/verification/via/standard-input`, the same Standard JSON input,
constructor arguments detected by Blockscout). Two things to know: Blockscout answers "Address is not a
smart-contract" until the address has been asked for once (the script asks first), and its keyless
limit is a few requests a minute (HTTP 429; the script waits 30 seconds and asks again).

| Contract | Blockscout | Source |
| --- | --- | --- |
| `GrabitNavRegistry` | verified, full match | [blockscout](https://base-sepolia.blockscout.com/address/0x6ca0207434E8c97eE3981AbA9f47DE35245A5760?tab=contract) |
| `GrabitDemoDollar` | verified, full match | [blockscout](https://base-sepolia.blockscout.com/address/0x9E9671D355385f29E2c61c9dD332a761E54FB2c6?tab=contract) |
| `GrabitBasketFund` | verified, full match | [blockscout](https://base-sepolia.blockscout.com/address/0x710aCBf23636dDbae7eb0c42999deF02a174B9D1?tab=contract) |
| `GrabitNavFeed` | verified, full match | [blockscout](https://base-sepolia.blockscout.com/address/0x397C73D4c68F765cf9C7bf01Ea5EBf01F3E0144F?tab=contract) |
| `GrabitSessionGuard` | verified, full match | [blockscout](https://base-sepolia.blockscout.com/address/0xAef72D973052727a6d45b447643091F56CDBa810?tab=contract) |
| `GrabitLendingMarket` | verified, full match | [blockscout](https://base-sepolia.blockscout.com/address/0xAcdc39620c9d0908764B6B4db3f0514832Bdd4f3?tab=contract) |
| `GrabitCallDesk` | verified, full match | [blockscout](https://base-sepolia.blockscout.com/address/0xD8F612ab82811188474665CdE66B4aa0c5d6E7B9?tab=contract) |
| `GrabitPutDesk` | verified, full match | [blockscout](https://base-sepolia.blockscout.com/address/0x99d762F6a6c67B597aE04e1559Afa29B472c59Dd?tab=contract) |
| `GrabitMag7Pool` | verified, full match | [blockscout](https://base-sepolia.blockscout.com/address/0xd80db0040b8b0aCf5c0dF8B702b9F1D926585949?tab=contract) |
| `GrabitNavArbitrage` | verified, full match | [blockscout](https://base-sepolia.blockscout.com/address/0xe5077Ca7C33538b27ae194Ced1605217C34dADF6?tab=contract) |
| `GrabitRwaLiquidityHook` | verified, full match | [blockscout](https://base-sepolia.blockscout.com/address/0xD8C0454300D1381656890BFC5Bce40E52AF6e8c0?tab=contract) |
| `GrabitV4Router` | verified, full match | [blockscout](https://base-sepolia.blockscout.com/address/0x900EBd70Aca637D32C08034AF99518Ef0c59eC4b?tab=contract) |
| `GrabitRangeLiquidityHook` | verified, full match | [blockscout](https://base-sepolia.blockscout.com/address/0x0B293ac373690D36167bB9f01A46f88F6d21E8C0?tab=contract) |
| `GrabitRangeArbitrage` | verified, full match | [blockscout](https://base-sepolia.blockscout.com/address/0x5D16fe1814e4a42dBdA27448d69E01B6be58FBaE?tab=contract) |

## Basescan (sepolia.basescan.org)

Not verified there: Basescan's API needs `ETHERSCAN_API_KEY`, and none is set. Two keyless ways are
left to the owner:

- its form, "Verify and publish" → "Solidity (Standard-Json-Input)": upload
  `<Contract>.standard-input.json` and paste the constructor arguments from `<Contract>.txt` (both in
  this folder, written by the deploy and by `npm run verify:export`);
- or set `ETHERSCAN_API_KEY` in `onchain/.env` and run `npm run verify:sepolia`.
