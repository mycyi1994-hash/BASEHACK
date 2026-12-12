import Link from "next/link";
import { DocFolds } from "./DocFolds";
import { getAddress } from "viem";
import { PROOF_DEPLOYMENT } from "@/lib/stocks/proof";
import { STOCKS_PRODUCT_KEY } from "@/lib/stocks/onchain";
import { v4PoolDeployment } from "@/lib/stocks/v4-liquidity";
import { NOT_DEPLOYED, deployedAddress, explorerUrlOf, type DeploymentName } from "@/lib/deployment";
import { PageGuide, ProductShell } from "./ProductShell";
import { DocumentBar, DocumentMenu } from "./DocumentMenu";
import { Icon } from "./Icons";
import VerifyYourself from "./VerifyYourself";
import { BasePrimitives } from "./BasePrimitives";

const REPOSITORY = "https://github.com/mycyi1994-hash/BASEHACK";
const CHAIN = PROOF_DEPLOYMENT;

/** A contract's address for a code sample, or what stands in for it while it is not deployed. */
const pin = (name: DeploymentName) => deployedAddress(name) ?? `<${NOT_DEPLOYED.toLowerCase()}>`;
/** Solidity needs the checksummed address literal. */
const solidityPin = (name: DeploymentName) => { const address = deployedAddress(name); return address ? getAddress(address) : `address(0) /* ${NOT_DEPLOYED.toLowerCase()} */`; };

const apiExample = (site: string) => `{
  "product": { "id": "mag7", "ticker": "MAG7", "name": "Magnificent 7 Basket", … },
  "nav": {
    "perShareUsd": "99.449929",
    "perShareMicros": "99449929",
    "sharesOutstandingMicros": "1520833514",
    "effectiveAt": "2026-09-24T18:05:17.000Z",
    "holdingsHash": "0x3858…96fb"
  },
  "record": { "network": "${CHAIN.name}", "chainId": ${CHAIN.chainId}, "registry": "${pin("registry")}", "transactionHash": "0x…", … },
  "pricing": { … },
  "shares": {
    "token": "${pin("fund")}",
    "outstanding": { "recordedMicros": "1520833514", "inWalletsMicros": "1520833514", … },
    …
  },
  "verify": { "page": "${site}/products/mag7/transparency", … }
}`;

const viemExample = () => `import { createPublicClient, http, parseAbi } from "viem";

const client = createPublicClient({ transport: http("${CHAIN.rpcUrl}") });
const [navPerShareMicros, sharesOutstandingMicros, holdingsHash, effectiveAt] = await client.readContract({
  address: "${pin("registry")}",
  abi: parseAbi(["function latestNav(bytes32) view returns (uint256, uint256, bytes32, uint64, uint64)"]),
  functionName: "latestNav",
  args: ["${STOCKS_PRODUCT_KEY}"], // keccak256("mag7")
});`;

const investExample = () => `import { parseAbi } from "viem";

const fund = "${pin("fund")}";   // MAG7 shares, ${CHAIN.name}
const dollar = "${pin("dollar")}"; // dUSD demo dollars, no value
const abi = parseAbi([
  "function claim()",
  "function approve(address spender, uint256 value) returns (bool)",
  "function previewInvest(uint256 dollars) view returns (uint256)",
  "function invest(uint256 dollars, uint256 minShares) returns (uint256)",
  "function redeem(uint256 shares, uint256 minDollars) returns (uint256)",
]);

const amount = 1_000_000_000n; // $1,000 in micros
await wallet.writeContract({ address: dollar, abi, functionName: "claim" }); // 10,000 dUSD, once a day
await wallet.writeContract({ address: dollar, abi, functionName: "approve", args: [fund, amount] });
const shares = await client.readContract({ address: fund, abi, functionName: "previewInvest", args: [amount] });
await wallet.writeContract({ address: fund, abi, functionName: "invest", args: [amount, shares * 99n / 100n] });`;

const feedExample = () => `interface AggregatorV3Interface {
  function latestRoundData() external view
    returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
}

// MAG7 / USD on ${CHAIN.name}, 8 decimals
AggregatorV3Interface constant MAG7_USD = AggregatorV3Interface(${solidityPin("feed")});

function mag7InUsd() view returns (uint256) {
  (, int256 answer, , uint256 updatedAt, ) = MAG7_USD.latestRoundData();
  require(block.timestamp - updatedAt <= 1 hours, "stale NAV"); // a record lands every five minutes
  return uint256(answer);
}`;

const marketExample = () => `import { parseAbi } from "viem";

const pool = "${pin("pool")}";      // MAG7/dUSD pool
const arbitrage = "${pin("arbitrage")}"; // one-transaction NAV arbitrage
const abi = parseAbi([
  "function premiumBps() view returns (int256)",
  "function quote() view returns (bool buyInPool, uint256 dollarsIn, uint256 dollarsOut)",
  "function buyAndRedeem(uint256 dollarsIn, uint256 minProfit) returns (uint256)",
  "function investAndSell(uint256 dollarsIn, uint256 minProfit) returns (uint256)",
]);

const premium = await client.readContract({ address: pool, abi, functionName: "premiumBps" }); // -27n: 0.27% below NAV
const [buyInPool, dollarsIn, dollarsOut] = await client.readContract({ address: arbitrage, abi, functionName: "quote" });
if (dollarsIn > 0n) {
  // Approve dUSD to the arbitrage contract first. It reverts unless you get back at least dollarsIn + minProfit.
  await wallet.writeContract({ address: arbitrage, abi, functionName: buyInPool ? "buyAndRedeem" : "investAndSell", args: [dollarsIn, (dollarsOut - dollarsIn) / 2n] });
}`;

const liquidityExample = () => `import { parseAbi } from "viem";

const pool = "${pin("pool")}"; // MAG7/dUSD pool, and its MAG7-LP token
const abi = parseAbi([
  "function getReserves() view returns (uint256 shares, uint256 dollars)",
  "function addLiquidity(uint256 sharesDesired, uint256 dollarsDesired, uint256 minShares, uint256 minDollars, uint256 deadline) returns (uint256, uint256, uint256)",
  "function removeLiquidity(uint256 liquidity, uint256 minShares, uint256 minDollars, uint256 deadline) returns (uint256, uint256)",
]);

// 1 MAG7 and the demo dollars that go with it at the pool's ratio, approved to the pool first.
const [shares, dollars] = await client.readContract({ address: pool, abi, functionName: "getReserves" });
const dollarsIn = 1_000_000n * dollars / shares;
const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
await wallet.writeContract({ address: pool, abi, functionName: "addLiquidity", args: [1_000_000n, dollarsIn, 990_000n, dollarsIn * 99n / 100n, deadline] });`;

const lendingExample = () => `import { parseAbi } from "viem";

const market = "${pin("lending")}";
const mag7 = "${pin("fund")}";
const abi = parseAbi([
  "function supplyCollateral(uint256 shares)",
  "function borrow(uint256 amount)",
  "function collateralValueOf(address) view returns (uint256 value, uint256 borrowLimit, uint256 liquidationLimit)",
]);

// Post 1 MAG7 (6 decimals), then borrow $20 of demo dollars against it.
await wallet.writeContract({ address: mag7, abi: parseAbi(["function approve(address, uint256) returns (bool)"]), functionName: "approve", args: [market, 1_000_000n] });
await wallet.writeContract({ address: market, abi, functionName: "supplyCollateral", args: [1_000_000n] });
const [value, borrowLimit] = await client.readContract({ address: market, abi, functionName: "collateralValueOf", args: [wallet.account.address] });
await wallet.writeContract({ address: market, abi, functionName: "borrow", args: [20_000_000n] });`;

const mcpExample = (site: string) => `curl -s ${site}/mcp -H 'Content-Type: application/json' -d '{
  "jsonrpc": "2.0", "id": 1, "method": "tools/call",
  "params": { "name": "quote_mag7_order", "arguments": { "side": "buy", "amount": 500 } }
}'`;

const mcpClientExample = (site: string) => `# Claude Code
claude mcp add --transport http grabit-mag7 ${site}/mcp

# Cursor (.cursor/mcp.json) and other clients that take a server URL
{ "mcpServers": { "grabit-mag7": { "url": "${site}/mcp" } } }

# Claude (web or desktop): Settings → Connectors → Add custom connector → ${site}/mcp`;

const embedExample = (site: string) => `<iframe src="${site}/embed/mag7" title="MAG7 verified NAV"
  width="440" height="260" style="border:0" loading="lazy"></iframe>`;

/** A Basescan link for a deployed contract, or NOT_DEPLOYED in its place. */
function PinLink({ name, kind = "address", children }: { name: DeploymentName; kind?: "address" | "token"; children: string }) {
  const href = explorerUrlOf(name, kind);
  return href ? <a className="grb-inline-link" href={href} target="_blank" rel="noreferrer">{children} <Icon name="external" size={14} /></a> : <span className="grb-inline-link">{children}: {NOT_DEPLOYED}</span>;
}

function Code({ label, children }: { label: string; children: string }) {
  // Wide code scrolls sideways, so keyboard users can focus it to scroll.
  return <details className="grb-code bg-code"><summary>{label}</summary><pre tabIndex={0} role="region" aria-label={`${label} code`}><code>{children}</code></pre></details>;
}

/** `site` is this deployment's own origin, which the page reads from the request. */
export function DevelopersPage({ site }: { site: string }) {
  const v4 = v4PoolDeployment();
  return <ProductShell><DocumentBar current="developers" parent={{ href: "/", label: "Markets" }} /><PageGuide />
    <div className="grb-document-layout"><DocumentMenu current="developers" />
      <article className="grb-document"><DocFolds /><header><h1>Build with a NAV anyone can verify.</h1><p>Every MAG7 NAV is priced from Coinbase Chainlink NAV feeds on Base and recorded on {CHAIN.name} with a fingerprint of its composition. Read it from our API, read it straight from the chain, or embed a badge that checks it in your visitor’s browser.</p></header>
        <BasePrimitives />
        <section id="api"><h2>Public NAV API</h2><p>The latest MAG7 record, read from the registry on {CHAIN.name} within the last 90 seconds (<code>readAt</code> says when). No key, no cookies, CORS open to every origin, cacheable for 30 seconds.</p>
          <Code label="Request">{`curl ${site}/api/v1/mag7`}</Code>
          <Code label="Response (abridged)">{apiExample(site)}</Code>
          <p>Also available: <code>GET /api/v1/mag7/activity</code> returns the latest market activity (orders at the fund, pool trades, the keeper’s arbitrage and loans) read from the contracts’ events on Base Sepolia, with the blocks it covers, the last 24 hours’ figures, and every arbitrage and order of $1,000 or more for marking a chart; <code>GET /api/v1/mag7/pools</code> returns the three MAG7/dUSD pools: the constant-product pool&rsquo;s reserves, LP token supply, value at the NAV, the fees of the last 7 days (past demo-dollar fees, not a forecast) and last 24 hours of volume and fees, the Uniswap v4 pool&rsquo;s holdings and fee, and the range pool&rsquo;s price and fee, from a read of Base Sepolia about two minutes old at most (<code>readAt</code>); <code>GET /api/stocks</code> returns the full market snapshot with the composition documents behind recent records; <code>GET /api/fund</code> returns MAG7&rsquo;s shares in wallets, the wallets holding it and the last 24 hours of orders at the fund, all from Base Sepolia; and <code>GET /api/v1/mag7/usage</code> returns usage since launch with the team&rsquo;s wallets apart. While a contract an endpoint reads is not deployed, it answers 503 with <code>code: &quot;not_deployed&quot;</code>. The <code>/api/v1</code> endpoints and the MCP server are described in <a href="/api/v1/openapi.json">OpenAPI 3.1</a> (<code>/api/stocks</code> and <code>/api/fund</code> are the app&rsquo;s own reads, without CORS), and <a href="/llms.txt">/llms.txt</a> is a guide for AI agents.</p>
          <a className="grb-inline-link" href="/api/v1/mag7" target="_blank" rel="noreferrer">Open the live response <Icon name="external" size={14} /></a>
        </section>
        <section id="mcp"><h2>Ask from an AI agent (MCP)</h2><p>AI agents can read MAG7 through the Model Context Protocol at <code>{site}/mcp</code> (Streamable HTTP, JSON responses, no key or session). Its eleven tools read and never sign: <code>get_mag7_nav</code> (the latest record and whether orders accept it), <code>verify_mag7_nav</code> (the record checked against its document), <code>get_mag7_holdings</code> (what one share holds), <code>quote_mag7_order</code> (the fund at the NAV against the three pools, the best, and each price&rsquo;s gap to the last NAV), <code>prepare_mag7_order</code> (the unsigned transactions a wallet would sign for that order: any approval, then the order with a minimum and a deadline), <code>get_mag7_pools</code> (the pools and their results for providers), <code>get_mag7_market_activity</code>, <code>get_index</code> (the stock indexes users created on Base, each with its on-chain NAV), <code>get_session_status</code> (whether the US session is open, by the calendar and by each session guard on chain), <code>get_mag7_calls</code> (the covered call desk: the current epoch and the price of a call, recomputed beside the contract&rsquo;s) and <code>get_mag7_puts</code> (the cash-secured put desk, the same for a put). None signs or sends anything: an order still needs the user&rsquo;s own wallet to sign it, and demo dollars and MAG7 have no value.</p>
          <Code label="Add it to your AI client">{mcpClientExample(site)}</Code>
          <Code label="Or call a tool directly">{mcpExample(site)}</Code>
          <a className="grb-inline-link" href={`${REPOSITORY}/blob/main/examples/agent-quote.mjs`} target="_blank" rel="noreferrer">A runnable agent example: connect, read the NAV and quote an order <Icon name="external" size={14} /></a>
        </section>
        <section id="chain"><h2>Read the record from {CHAIN.name} yourself</h2><p>You do not have to trust our API. The registry is a public contract on {CHAIN.name} (chain {CHAIN.chainId}); its <code>latestNav</code> getter returns the NAV per share, the shares outstanding, the composition fingerprint and the effective time.</p>
          <Code label="TypeScript with viem">{viemExample()}</Code>
          <PinLink name="registry">View the registry on Basescan</PinLink>
        </section>
        <section id="invest"><h2>Invest from a wallet or a contract</h2><p>MAG7 is a token on Base Sepolia. Its contract reads the latest MAG7 record from the registry and issues shares at that NAV when a wallet invests demo dollars (dUSD, no value); redeeming burns shares and pays demo dollars at the same NAV. It holds no tokenized stocks: the demo dollars an investment brings are burned, and a redemption mints new ones. An in-kind vault, <code>GrabitBasketVault</code>, creates shares only against delivery of the tokenized stocks themselves and redeems them for a proportional share of its holdings; it runs on a mainnet fork (<code>npm run fork:vault</code>) and is not deployed. Orders need a record at most an hour old and at least $10, round down, and take a minimum-output limit. No key can issue shares any other way, and <code>investorCount()</code> counts the wallets holding MAG7.</p>
          <Code label="Invest with viem">{investExample()}</Code>
          <div className="grb-terms-links"><PinLink name="fund" kind="token">MAG7 token on Basescan</PinLink><PinLink name="dollar" kind="token">dUSD demo dollars</PinLink></div>
        </section>
        <section id="feed"><h2>Read the NAV from a contract</h2><p>Contracts can price MAG7 too. <code>GrabitNavFeed</code> serves the latest MAG7 record through <code>AggregatorV3Interface</code>, the interface Chainlink price feeds use, so a lending market, vault or dashboard that already reads Chainlink prices can read MAG7 by changing one address. Answers have 8 decimals. The round ID and <code>updatedAt</code> are the record’s effective time, so a staleness check measures the age of the prices. The feed has no owner and nothing to configure.</p>
          <Code label="Read the feed in Solidity">{feedExample()}</Code>
          <div className="grb-terms-links"><PinLink name="feed">MAG7 / USD feed on Basescan</PinLink></div>
        </section>
        <section id="market"><h2>Trade MAG7 on {CHAIN.name}</h2><p>MAG7 also trades on a MAG7/dUSD pool on Base Sepolia: a constant-product market with a 0.3% fee to liquidity providers. Its price moves only with trades, so it drifts from the NAV as the NAV moves. <code>GrabitNavArbitrage</code> closes the gap in one transaction, the way ETF creation and redemption keep a fund near its NAV. Below the NAV it buys MAG7 in the pool and redeems it at the fund; above the NAV it invests at the fund and sells the new MAG7 in the pool. It reverts unless the caller gets back more than it put in, and <code>quote()</code> returns the size that captures most of the gap. A keeper checks the pool every five minutes and sends that trade when closing the gap earns at least a cent, so the pool stays near the NAV without anyone watching it. On the MAG7 page, the wallet order panel quotes the fund and the three pools for each order and routes it to the best price.</p>
          <Code label="Close the gap with viem">{marketExample()}</Code>
          <div className="grb-terms-links"><PinLink name="pool">MAG7/dUSD pool on Basescan</PinLink><PinLink name="keeper">Keeper wallet on Basescan</PinLink></div>
        </section>
        <section id="liquidity"><h2>Provide liquidity</h2><p>Anyone can provide liquidity to the MAG7/dUSD pool. <code>addLiquidity</code> takes MAG7 and demo dollars at the pool&rsquo;s ratio, both approved to the pool, and mints MAG7-LP, the pool&rsquo;s own token; <code>removeLiquidity</code> burns it for its share of both reserves. Both take minimum amounts and a deadline. The 0.3% fee stays in the reserves, so √(MAG7 × dUSD) per LP token rises only with fees: compare it at two blocks for the pool&rsquo;s fee yield, as the Pools page does over the last seven days. The Pools page runs deposits and withdrawals from your wallet, including a deposit of demo dollars alone, which invests part at the fund at the NAV first.</p>
          <Code label="Add liquidity with viem">{liquidityExample()}</Code>
          <p>A second MAG7/dUSD pool runs on Uniswap v4 on Base Sepolia. <code>GrabitRwaLiquidityHook</code> runs a MAG7/dUSD pool around the NAV the feed serves: it holds all the pool&rsquo;s liquidity for its depositors, moves it to each new NAV record, and charges a fee that rises from 0.30% to 1.00% as the record ages. Deposits become LP tokens at the next NAV record, so nobody can deposit at a price they already know is about to change. Swaps go through <code>GrabitV4Router</code>; the arbitrage keeper moves the pool to each NAV record, and <code>npm run fork:v4</code> runs the whole routine on a fork first. A third pool on the same pool manager, <code>GrabitRangeLiquidityHook</code>, lets each provider hold bins of their own, shaped Spot, Curve or Bid-Ask or drawn bin by bin as on Meteora&rsquo;s DLMM: positions open only near the NAV, swaps stop on a NAV over an hour old, and <code>GrabitRangeArbitrage</code> brings the pool back to the NAV through the fund.{v4 ? <> The hook is <a className="grb-inline-link" href={`${CHAIN.explorerUrl}/address/${v4.hook}`} target="_blank" rel="noreferrer"><code>{v4.hook}</code></a> and its pool manager <code>{v4.poolManager}</code>.</> : null}</p>
          <div className="grb-terms-links"><Link className="grb-inline-link" prefetch={false} href="/pools">Provide liquidity on the Pools page <Icon name="arrow" size={14} /></Link><PinLink name="pool" kind="token">MAG7-LP on Basescan</PinLink></div>
        </section>
        <section id="lending"><h2>Use MAG7 as collateral</h2><p><code>GrabitLendingMarket</code> on Base Sepolia lends demo dollars against MAG7. It values collateral with the fund&rsquo;s <code>currentNav()</code>, the same registry record the feed serves, so a stale NAV stops new loans. A wallet can borrow up to 50% of its MAG7 value. Past 65%, anyone can repay up to half of the loan and take MAG7 worth 8% more, which the fund redeems at the NAV. The borrow rate follows a jump-rate curve on utilization, and lenders receive what borrowers pay less a 10% reserve. The Borrow page runs the whole cycle from your wallet.</p>
          <Code label="Borrow against MAG7 with viem">{lendingExample()}</Code>
          <div className="grb-terms-links"><PinLink name="lending">Lending market on Basescan</PinLink><a className="grb-inline-link" href="/borrow">Borrow against MAG7 <Icon name="arrow" size={14} /></a></div>
        </section>
        <section id="embed"><h2>Embed the verified NAV badge</h2><p>Show the MAG7 NAV on your site, wallet or dashboard. The badge reads {CHAIN.name} from the visitor’s browser, hashes the published document and recalculates the NAV before it says “Verified”.</p>
          <Code label="HTML">{embedExample(site)}</Code>
          <div className="grb-embed-preview"><span>Live preview</span><iframe src="/embed/mag7" title="MAG7 verified NAV badge preview" width="440" height="260" loading="lazy" /></div>
        </section>
        <section id="verify"><h2>Verify it yourself</h2><p>The Transparency page shows customers the result. Here are the checks behind it, live in your browser: the registry read from {CHAIN.name}, the SHA-256 fingerprint of the original composition document and the NAV recalculated row by row. Break a copy to see which check catches which edit, then download the evidence file and re-check it anywhere.</p>
          <VerifyYourself />
          <Code label="Re-check a downloaded file">{`git clone ${REPOSITORY}\ncd BASEHACK && npm install\nnpm run verify:evidence -- mag7-evidence.json`}</Code>
        </section>
        <section id="stack"><h2>Built on Base</h2>
          <ul className="grb-stack-list">
            <li><b>Coinbase Chainlink NAV feeds on Base</b><span>Price the basket’s tokenized stocks every five minutes. The NAV is never published without them.</span></li>
            <li><b>{CHAIN.name}</b><span>Holds the NAV registry (every NAV, its composition fingerprint and the shares outstanding), the MAG7 token, which issues shares only at the recorded NAV, a feed that serves that NAV to other contracts in the Chainlink interface, a MAG7/dUSD pool whose gap to the NAV any wallet can close in one transaction, and a market that lends demo dollars against MAG7 at that NAV.</span></li>
            <li><b>Your wallet</b><span>Any EIP-1193 browser wallet buys and sells MAG7 on {CHAIN.name} from the MAG7 page, at the fund or in its pools, borrows against it, and shows its balances on Portfolio.</span></li>
            <li><b>Basescan</b><span>Every record, token and transaction links to Basescan.</span></li>
          </ul>
        </section>
        <footer><p>Source, tests and deployment notes are public. Records are on Base Sepolia and investing uses demo dollars.</p><div className="grb-terms-links"><a className="grb-button" href={REPOSITORY} target="_blank" rel="noreferrer">View the source <Icon name="external" size={16} /></a><Link prefetch={false} className="grb-inline-link" href="/issuers">Launch a basket <Icon name="arrow" size={16} /></Link></div></footer>
      </article></div></ProductShell>;
}

const issuerServices = [
  ["Your basket", "Choose the constituents, target weights and rebalancing schedule."],
  ["Clear pricing", "Give customers a published NAV and a clear view of the holdings behind it."],
  ["Customer verification", "Let customers compare prices and check the basket calculation on their own device."],
  ["Partner access", "Bring published prices and verification into your own app or website."],
] as const;

export function IssuersPage() {
  return <ProductShell><DocumentBar current="issuers" parent={{ href: "/", label: "Markets" }} /><PageGuide />
    <div className="grb-document-layout"><DocumentMenu current="issuers" />
      <article className="grb-document"><DocFolds /><header><h1>Give your basket a clear price.</h1><p>Explore pricing and verification for a stock basket on Base. Start with a testnet evaluation before discussing a wider launch.</p></header>
        <section><h2>Built around your customers</h2><ul className="grb-stack-list">{issuerServices.map(([title, copy]) => <li key={title}><b>{title}</b><span>{copy}</span></li>)}</ul></section>
        <section><h2>See the investor experience</h2><p>MAG7 brings prices, holdings, orders and a portfolio together. Its Transparency page compares two market sources and checks the published price in the customer’s browser.</p><Link prefetch={false} className="grb-button" href="/products/mag7">Explore MAG7 <Icon name="arrow" size={16} /></Link></section>
        <section><h2>Start on Testnet</h2><p>Basket pricing, published records and a verification badge can be evaluated on Base Sepolia. A custom basket does not automatically include MAG7’s trading, lending or scheduled updates; scope these services as part of an evaluation. No paid issuer service or real-money fund is currently offered.</p></section>
        <section><h2>Discuss your requirements</h2><p>Share your proposed holdings, target market, investor experience and reporting needs. Pricing and launch requirements would be agreed individually. A real-money launch requires a licensed issuer, custody arrangements and appropriate reviews.</p></section>
        <footer><p>Demo dollars and fund shares on Testnet have no real value.</p><div className="grb-terms-links"><a className="grb-button" href={`${REPOSITORY}/issues`} target="_blank" rel="noreferrer">Contact us on GitHub <Icon name="external" size={16} /></a><Link prefetch={false} className="grb-inline-link" href="/developers">Integration documentation <Icon name="arrow" size={16} /></Link></div></footer>
      </article></div></ProductShell>;
}
