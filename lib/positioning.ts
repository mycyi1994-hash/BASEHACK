/**
 * The one sentence Basegate says about itself, and the explanation under it. Every place that
 * introduces the project uses these words: the home page, the page title and description, `/start`,
 * the README's first lines, `public/llms.txt`, the mini app manifest, and the submission form and
 * demo script (`tests/positioning.test.mjs` checks each of them against this file).
 *
 * The wording follows docs/COMPLIANCE.md: it names what the contracts read (Coinbase's NAV feeds, the
 * pools) without claiming a relationship, promises no return, and says the demo funds have no value.
 */
export const POSITIONING = {
  /** The line. */
  line: "Programmable stock markets on Base, built to stay correct when the oracle sleeps.",
  /** Three sentences: the gap, what Basegate is, and what the products are. */
  explanation: [
    "Coinbase’s NAV feeds for tokenized stocks on Base update only during US market hours and hold their last value the rest of the week, while the same stocks’ pools trade around the clock.",
    "Basegate is a set of contracts built for that gap: the US session computed on chain, a basket NAV feed with no owner, Uniswap v4 pools that protect liquidity providers while the market is closed, and options that settle on the first in-session price after expiry.",
    "MAG7, lending, the options desks and the index builder are demonstrations of those primitives, on Base Sepolia with demo funds that have no value.",
  ],
  /** The browser tab and the link preview. */
  title: "Basegate — Programmable stock markets on Base",
  /** The page description and the link preview's text: the line, then the gap in one sentence. */
  description: "Programmable stock markets on Base, built to stay correct when the oracle sleeps. Coinbase’s tokenized-stock NAV feeds freeze outside US market hours while the pools trade around the clock; Basegate is the set of contracts built for that gap, shown with a demo MAG7 basket on Base Sepolia. Demo funds have no value.",
} as const;

/** The same words with plain apostrophes, as the Markdown files and JSON carry them. */
export const plain = (text: string) => text.replaceAll("’", "'");
