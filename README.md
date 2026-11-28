# Ganymede on Base

Entry for **Base Builder Quest: Stocks Maxxing Season** (Programmable Stock Markets track).
Quest period: 5 November – 12 December 2026.

## Where this code comes from

- The first commit (`Baseline: Ganymede codebase imported ...`) is the pre-existing Ganymede codebase,
  built before the quest period. Nothing in it was built during the quest period.
- Every commit after it is quest-period work.

## Status

USTX is priced from Coinbase's Chainlink NAV feeds on Base mainnet for seven Coinbase tokenized
stocks, gated by the US market session, feed staleness and the Coinbase Tokenized Stocks API, with
Base pool prices as a second check. The contracts are not deployed on Base Sepolia yet.
