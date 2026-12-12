export const dynamic = "force-static";

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, OPTIONS", "Access-Control-Max-Age": "86400" };

const micros = { type: "string", pattern: "^-?[0-9]+$", description: "An amount in micros (6 decimals), as a string." };
const nullableMicros = { ...micros, type: ["string", "null"], description: "An amount in micros (6 decimals), as a string; null when it cannot be valued now." };
const iso = { type: "string", format: "date-time" };
const address = { type: "string", pattern: "^0x[0-9a-fA-F]{40}$" };
const readMeta = {
  readAt: { ...iso, description: "When Base Sepolia was read for this answer." },
  stale: { type: "boolean", description: "True when Base Sepolia could not be read and an earlier read (at most 10 minutes old) is served." },
};
const error = { type: "object", required: ["error", "code"], properties: { error: { type: "string" }, code: { type: "string" } } };
const state = { enum: ["live", "stale", "unavailable"], description: "live; stale (the value is from an earlier time, given beside it); or unavailable (reason says why)." };
const reason = { type: ["string", "null"] };
const pinSet = { type: "object", required: ["state", "filled", "total", "pins"], properties: {
  state, reason, filled: { type: "integer" }, total: { type: "integer" },
  pins: { type: "array", items: { type: "object", required: ["name", "contract", "address"], properties: { name: { type: "string" }, contract: { type: "string" }, address: { type: ["string", "null"], pattern: "^0x[0-9a-fA-F]{40}$", description: "Null until the contract is deployed." } } } },
} };

/** The public API, described for code generators and AI agents. */
export const OPENAPI = {
  openapi: "3.1.0",
  info: {
    title: "Basegate MAG7 public API",
    version: "1.0.0",
    summary: "The verified NAV of MAG7, a basket of seven Coinbase tokenized US tech stocks on Base, its pools and its market activity.",
    description: "Read-only, no key, no cookies, CORS open to every origin. Prices come from Coinbase Chainlink NAV feeds on Base; every NAV is recorded on Base Sepolia (chain 84532) with a SHA-256 fingerprint of its document. Demo dollars and MAG7 on Base Sepolia have no value; nothing here is an offer or investment advice. AI agents can read the same data through the MCP server at /mcp. While a contract an endpoint reads is not deployed on Base Sepolia, it answers 503 with code not_deployed.",
  },
  servers: [{ url: "/", description: "This deployment" }],
  externalDocs: { description: "Developer guide, verification and MCP setup", url: "/developers" },
  paths: {
    "/api/v1/mag7": {
      get: {
        operationId: "getMag7Nav",
        summary: "The latest MAG7 NAV record",
        description: "The latest record in the NAV registry on Base Sepolia, its validity window for orders and loans, the contracts behind MAG7 and how to verify the record.",
        responses: {
          200: { description: "The latest record", content: { "application/json": { schema: { type: "object", required: ["product", "nav", "record"], properties: {
            product: { type: "object", properties: { ticker: { const: "MAG7" }, name: { type: "string" }, constituents: { type: "array", items: { type: "string" } } } },
            nav: { type: "object", required: ["perShareUsd", "perShareMicros", "effectiveAt", "validUntil", "usableForOrders", "holdingsHash"], properties: {
              perShareUsd: { type: "string", examples: ["99.648746"] }, perShareMicros: micros, sharesOutstandingMicros: { type: ["string", "null"], pattern: "^[0-9]+$", description: "MAG7 outstanding as recorded with this NAV; null when the count could not be read on Base Sepolia as the record was taken (the registry then stores 0, which is not a count)." },
              effectiveAt: { ...iso, description: "The time of the record's oldest price." }, calculatedAt: { type: ["string", "null"], format: "date-time" },
              validUntil: { ...iso, description: "Orders and loans accept the record until this time (one hour)." },
              usableForOrders: { type: "boolean", description: "Whether the fund and the lending market accept the record now. False while the record is over an hour old: orders wait for the next record." },
              timeRule: { type: "string" }, recordedAt: iso, holdingsHash: { type: "string", pattern: "^0x[0-9a-f]{64}$", description: "SHA-256 of the record's composition document." },
            } },
            record: { type: "object", properties: { chainId: { const: 84532 }, registry: address, transactionHash: { type: ["string", "null"] }, explorerUrl: { type: "string", format: "uri" } } },
            shares: { type: "object" }, feed: { type: "object" }, market: { type: "object" }, lending: { type: "object" }, verify: { type: "object" },
            ...readMeta,
          } } } } },
          503: { description: "Base Sepolia could not be read and no recent read is kept, or a contract it reads is not deployed (code not_deployed)", content: { "application/json": { schema: error } } },
        },
      },
    },
    "/api/v1/mag7/pools": {
      get: {
        operationId: "getMag7Pools",
        summary: "The MAG7/dUSD pools and their results for liquidity providers",
        description: "The constant-product pool, the Uniswap v4 pool held at the NAV and the range pool of providers' own bins: price, fee and, for the first two, reserves or holdings, value at the NAV, the fees of the last 7 days (feeApr: their growth per LP token, and that growth annualised for comparison; past demo-dollar fees, not a forecast or a return), last 24 hours, and what each pool's trades made or lost for its providers over the same NAV records. Values at the NAV are null while the record is over an hour old.",
        responses: {
          200: { description: "The pools", content: { "application/json": { schema: { type: "object", required: ["pools"], properties: {
            pools: { type: "array", items: { type: "object", required: ["id", "type"], properties: {
              id: { enum: ["mag7-dusd", "mag7-dusd-v4", "mag7-dusd-range"] }, type: { enum: ["constant-product", "uniswap-v4-nav-pegged", "uniswap-v4-range"] },
              address, hook: address, poolManager: address, router: address, poolId: { type: "string", pattern: "^0x[0-9a-f]{64}$" }, block: { type: "integer" },
              priceMicros: nullableMicros, navMicros: nullableMicros, valueMicros: nullableMicros, lpTokenValueMicros: nullableMicros,
              feeBps: { type: "integer", description: "The constant-product pool's fee in basis points." },
              feePips: { type: ["integer", "null"], description: "A v4 pool's swap fee now, in hundredths of a basis point." },
              feePipsBySide: { type: "object", description: "A v4 pool's fee now for buying and for selling MAG7, in hundredths of a basis point; they differ while the US market is closed (the closed-market fee away from the last NAV, 0.30% back toward it).", properties: { buy: { type: ["integer", "null"] }, sell: { type: ["integer", "null"] } } },
              marketSession: { type: "object", description: "The US session a v4 pool follows: guard null for a pool without a session guard (always open), else the guard's address, whether it says open (null when unreadable), its state and next open.", properties: { guard: { type: ["string", "null"] }, open: { type: ["boolean", "null"] }, state: { type: "string" }, nextOpenAt: { type: ["string", "null"] }, reason: { type: "string" } } },
              tick: { type: "integer", description: "The range pool's tick." },
              navUnavailable: { type: ["string", "null"], description: "Why the range pool's NAV cannot be used now; its swaps stop meanwhile." },
              last24h: { type: ["object", "null"] }, feeApr: { type: ["object", "null"] },
              lpResult: { type: ["object", "null"], properties: { trades: { type: "integer" }, volumeMicros: micros, resultMicros: micros, arbitrages: { type: "integer" }, arbitrageResultMicros: micros, per10kYearMicros: nullableMicros, repegs: { type: "integer" } } },
            } } },
            lpResults: { type: ["object", "null"] }, rule: { type: "string" }, ...readMeta,
          } } } } },
          503: { description: "Base Sepolia could not be read and no recent read is kept, or a contract it reads is not deployed (code not_deployed)", content: { "application/json": { schema: error } } },
        },
      },
    },
    "/api/v1/mag7/dex-gauge": {
      get: {
        operationId: "getMag7DexGauge",
        summary: "Each constituent's Base pool price against its NAV feed, and the basket at pool prices",
        description: "Read from Base mainnet (8453) at readAt: for each c-token, its deepest Aerodrome Slipstream USDC pool's mid price beside its Coinbase Chainlink NAV feed answer and the gap; for the basket, the units of the current fixing valued at the pools (dexMicros) against the same units at the feeds (navMicros). Outside the US session the feeds hold their last answer while the pools keep trading: state is frozen and frozenSince is the latest feed update (on a weeknight the feeds still update: feedsLive is true and the label says so), and indicative gives the weekend indicative value, the basket's units at the pools' 30-minute average price: a DEX TWAP labelled indicative, never a NAV. Needs no Base Sepolia deployment.",
        responses: {
          200: { description: "The gauge", content: { "application/json": { schema: { type: "object", required: ["state", "constituents", "basket"], properties: {
            state: { enum: ["live", "frozen"] }, label: { type: ["string", "null"] }, frozenSince: { type: ["string", "null"], format: "date-time" },
            feedsLive: { type: "boolean", description: "Whether the feeds' own hours are open (Sunday 20:00 to Friday 20:00 New York, NYSE holidays and early closes apart). True on a weeknight, when state is frozen because the US session is closed and no NAV is recorded, yet the feeds still update." },
            session: { type: "object", properties: { open: { type: "boolean" } } },
            feeds: { type: "object", properties: { blockNumber: { type: "integer" }, blockTime: iso } },
            pools: { type: "object", properties: { factory: address, tickSpacing: { type: "integer" }, blockNumber: { type: "integer" }, blockTime: iso } },
            constituents: { type: "array", items: { type: "object", required: ["symbol", "navMicros", "poolMicros", "gapBps"], properties: {
              symbol: { type: "string" }, token: address, pool: address, feed: address, navMicros: micros, poolMicros: micros, navUsd: { type: "string" }, poolUsd: { type: "string" },
              gapBps: { type: "number", description: "(pool − feed) / feed in basis points, two decimals; positive when the pool is above." }, feedUpdatedAt: iso,
            } } },
            basket: { type: "object", required: ["state"], properties: {
              state: { enum: ["live", "frozen", "unavailable"] }, reason: { type: "string" }, unitsFixedAt: iso, navMicros: micros, dexMicros: micros, gapBps: { type: "number" },
            } },
            rpc: { type: "object", description: "The RPC endpoint(s) this server read Base mainnet through for this answer.", properties: { chainId: { type: "integer" }, hosts: { type: "array", items: { type: "string", description: "A host name, or private:<provider's domain> for the operator's own endpoint; never a URL." } } } },
            indicative: { type: ["object", "null"], required: ["state"], description: "Indicative only, not a NAV; nothing settles on it. Null only while the US session is open. While it is closed it is always an object: the basket's units at each pool's time-weighted average price (a DEX TWAP, USDC counted as $1) beside the frozen NAV, or state unavailable with the reason and no number (no basket fixing yet, the pools' averages unreadable, a pool's history too short, the value too far from the last NAV).", properties: {
              state: { enum: ["indicative", "unavailable"] }, reason: { type: "string" }, label: { type: "string" }, notANav: { type: "boolean" },
              value8: { type: "string", description: "Σ floor(units × TWAP price / 1e18), 8 decimals." }, valueMicros: micros, valueUsd: { type: "string" },
              frozenNav8: { type: "string", description: "The same units at the feeds' last answers, 8 decimals." }, frozenNavMicros: micros, frozenNavUsd: { type: "string" },
              gapBps: { type: "number", description: "(indicative − frozen NAV) / frozen NAV in basis points, two decimals." },
              windowSeconds: { type: "integer" }, maxTickDeviation: { type: "integer" }, maxNavDeviationBps: { type: "integer" }, blockNumber: { type: "integer" }, blockTime: iso,
              rows: { type: "array", items: { type: "object", properties: { symbol: { type: "string" }, pool: address, twapTick: { type: "integer" }, spotTick: { type: "integer" }, twapPrice8: { type: "string" } } } },
              contract: { type: ["object", "null"], description: "GrabitIndicativeNav's own answer at the same block once it is deployed on Base; null until then.", properties: { state: { enum: ["matches", "differs", "unreadable"] }, address, value8: { type: "string" }, status: { type: "string" }, reason: { type: "string" } } },
            } },
            indicativeRule: { type: "string" },
            rule: { type: "string" },
            readAt: { ...iso, description: "When Base mainnet was read for this answer." },
            stale: { type: "boolean", description: "True when Base could not be read and an earlier read (at most 10 minutes old) is served." },
          } } } } },
          503: { description: "The NAV feeds or the pools on Base could not be read (code gauge_unavailable; error gives the reason)", content: { "application/json": { schema: error } } },
        },
      },
    },
    "/api/v1/mag7/activity": {
      get: {
        operationId: "getMag7Activity",
        summary: "The market's latest activity and its last 24 hours",
        description: "The latest 40 events of the MAG7 contracts on Base Sepolia (orders at the fund, pool trades, the keeper's arbitrage, loans), with 24-hour figures and the arbitrages and large orders worth marking on a chart.",
        responses: {
          200: { description: "The activity", content: { "application/json": { schema: { type: "object", required: ["rows", "day"], properties: {
            fromBlock: { type: "integer" }, toBlock: { type: "integer" },
            day: { type: "object", properties: { complete: { type: "boolean" }, since: iso, trades: { type: "integer" }, volumeMicros: micros, arbitrages: { type: "integer" }, earnedMicros: micros, loans: { type: "integer" } } },
            rows: { type: "array", items: { type: "object", properties: { kind: { type: "string" }, hash: { type: "string" }, block: { type: "integer" }, at: iso, account: address, explorerUrl: { type: "string", format: "uri" } } } },
            highlights: { type: "array", items: { type: "object" } },
          } } } } },
        },
      },
    },
    "/api/v1/mag7/usage": {
      get: {
        operationId: "getMag7Usage",
        summary: "Usage since launch, the team's wallets apart",
        description: "Every event of the MAG7 fund, both pools, the lending market, the covered call desk and the cash-secured put desk on Base Sepolia since launch: wallets outside the team's list, their actions and demo-dollar volume, the team's and test wallets' actions, actions by kind, the call desk's and the put desk's use, the indexes created on Base mainnet, distinct wallets across both chains, and questions asked of Ask Basegate. A part that cannot be read has state unavailable and a reason; 503 not_deployed while neither the fund nor the index factory is deployed.",
        responses: {
          200: { description: "The usage", content: { "application/json": { schema: { type: "object", required: ["baseSepolia", "callDesk", "putDesk", "indexes", "distinctWallets"], properties: {
            baseSepolia: { type: "object", properties: { state: { type: "string", enum: ["live", "unavailable"] }, reason: { type: "string" } } },
            callDesk: { type: "object", properties: { state: { type: "string", enum: ["live", "unavailable"] }, reason: { type: "string" }, actions: { type: "integer" }, outsideActions: { type: "integer" }, wallets: { type: "integer" }, callsBought: { type: "integer" }, premiumsMicros: micros } },
            putDesk: { type: "object", properties: { state: { type: "string", enum: ["live", "unavailable"] }, reason: { type: "string" }, actions: { type: "integer" }, outsideActions: { type: "integer" }, wallets: { type: "integer" }, putsBought: { type: "integer" }, premiumsMicros: micros } },
            indexes: { type: "object", properties: { state: { type: "string", enum: ["live", "stale", "unavailable"] }, reason: { type: "string" }, total: { type: "integer" }, counted: { type: "integer" }, creators: { type: "integer" }, factory: address, readAt: iso } },
            distinctWallets: { type: "integer" },
            fromBlock: { type: "integer" }, toBlock: { type: "integer" }, since: { type: ["string", "null"], format: "date-time" },
            outside: { type: "object", properties: { wallets: { type: "integer" }, activeLast7Days: { type: "integer" }, actions: { type: "integer" }, volumeMicros: micros } },
            team: { type: "object", properties: { wallets: { type: "integer" }, actions: { type: "integer" }, volumeMicros: micros } },
            kinds: { type: "object", additionalProperties: { type: "object", properties: { all: { type: "integer" }, outside: { type: "integer" } } } },
            askGrabit: { type: "object", properties: { questions: { type: "integer" }, since: { type: "string", format: "date" } } },
            teamWallets: { type: "object", additionalProperties: { type: "string" } },
            rule: { type: "string" },
          } } } } },
          503: { description: "Not read yet", content: { "application/json": { schema: error } } },
        },
      },
    },
    "/api/v1/mag7/calls": {
      get: {
        operationId: "getMag7Calls",
        summary: "The MAG7 covered call desk: terms, the current epoch, the price of a call now and settled epochs",
        description: "GrabitCallDesk on Base Sepolia. MAG7 holders deposit shares for a weekly epoch; the desk sells one-week calls struck strikeBps above the epoch's starting NAV for demo dollars, priced by Black–Scholes computed in the contract at the latest NAV (at most an hour old), the time left, and a volatility and rate fixed at deployment. quote.recomputedPerShareMicros is the same price recomputed by this server in double precision; recomputationMatches says whether the two agree within 2 micros. Calls settle in MAG7 against the first NAV record at or after expiry, so an expiry outside the US session settles on the next session's first record. Amounts are micros (6 decimals).",
        responses: {
          200: { description: "The desk", content: { "application/json": { schema: { type: "object", required: ["desk", "terms", "pendingEpoch", "currentEpoch", "quote", "history"], properties: {
            desk: { type: "object", properties: { address, chainId: { const: 84532 }, network: { type: "string" }, explorerUrl: { type: "string", format: "uri" } } },
            terms: { type: "object", required: ["strikeBps", "volatility", "rate", "epochDays"], properties: { strikeBps: { type: "integer" }, volatility: { type: "number" }, rate: { type: "number" }, epochDays: { type: "integer" }, salesCloseHoursBeforeExpiry: { type: "integer" }, settlementDelayHours: { type: "integer", description: "Hours between the submission of the settlement record and settle()." }, challengeHours: { type: "integer", description: "The same as settlementDelayHours, under its earlier name. Nothing can be challenged: only the first record at or after expiry is accepted." }, voidAfterDays: { type: "integer" }, pricing: { type: "string" }, settlement: { type: "string" } } },
            block: { type: "integer" }, blockTime: iso,
            pendingEpoch: { type: "object", required: ["id", "depositedSharesMicros"], properties: { id: { type: "integer" }, depositedSharesMicros: micros } },
            currentEpoch: { type: ["object", "null"], description: "The latest epoch that started, live or final; null before the first.", properties: {
              id: { type: "integer" }, status: { enum: ["live", "settled", "voided"] }, startedAt: iso, expiry: iso, strikeMicros: micros, startPremiumPerShareMicros: micros,
              depositedSharesMicros: micros, soldSharesMicros: micros, availableSharesMicros: micros, premiumsMicros: micros,
              settlement: { type: ["object", "null"], properties: { navMicros: micros, effectiveAt: iso, submittedAt: iso, final: { type: "boolean" }, settleableFrom: { type: ["string", "null"], description: "When settle() can be called; null once settled." }, replaceableUntil: { type: ["string", "null"], description: "The same instant as settleableFrom, under its earlier name. No record replaces the first one at or after expiry." }, payoutSharesMicros: { type: ["string", "null"] } } },
            } },
            quote: { type: ["object", "null"], description: "The price of one call now while an epoch is live; perShareMicros is null with a reason when it cannot be bought (sales closed, a NAV over an hour old).", properties: {
              perShareMicros: { type: ["string", "null"] }, navMicros: micros, navEffectiveAt: iso, secondsToExpiry: { type: "integer" }, recomputedPerShareMicros: { type: ["string", "null"] }, recomputationMatches: { type: ["boolean", "null"] }, reason: { type: "string" },
            } },
            history: { type: "array", items: { type: "object", properties: { id: { type: "integer" }, status: { enum: ["settled", "voided"] } } } },
            ...readMeta,
          } } } } },
          503: { description: "Base Sepolia could not be read (code calls_unavailable), or the desk is not deployed (code not_deployed)", content: { "application/json": { schema: error } } },
        },
      },
    },
    "/api/v1/mag7/puts": {
      get: {
        operationId: "getMag7Puts",
        summary: "The MAG7 cash-secured put desk: terms, the current epoch, the price of a put now and settled epochs",
        description: "GrabitPutDesk on Base Sepolia. Writers deposit demo dollars (dUSD) as collateral for a weekly epoch; the desk sells one-week puts on MAG7 struck strikeBps below the epoch's starting NAV, on at most collateral / strike shares (capacitySharesMicros), for demo dollars, priced by Black–Scholes computed in the contract at the latest NAV (at most an hour old), the time left, and a volatility and rate fixed at deployment. quote.recomputedPerShareMicros is the same price recomputed by this server in double precision; recomputationMatches says whether the two agree within 2 micros. Puts settle in dUSD against the first NAV record at or after expiry, each paying shares × max(strike − NAV, 0) and never more than the collateral; an expiry outside the US session settles on the next session's first record. Amounts are micros (6 decimals).",
        responses: {
          200: { description: "The desk", content: { "application/json": { schema: { type: "object", required: ["desk", "terms", "pendingEpoch", "currentEpoch", "quote", "history"], properties: {
            desk: { type: "object", properties: { address, chainId: { const: 84532 }, network: { type: "string" }, explorerUrl: { type: "string", format: "uri" } } },
            terms: { type: "object", required: ["strikeBps", "volatility", "rate", "epochDays"], properties: { strikeBps: { type: "integer" }, volatility: { type: "number" }, rate: { type: "number" }, epochDays: { type: "integer" }, salesCloseHoursBeforeExpiry: { type: "integer" }, settlementDelayHours: { type: "integer", description: "Hours between the submission of the settlement record and settle()." }, challengeHours: { type: "integer", description: "The same as settlementDelayHours, under its earlier name. Nothing can be challenged: only the first record at or after expiry is accepted." }, voidAfterDays: { type: "integer" }, collateral: { type: "string" }, pricing: { type: "string" }, settlement: { type: "string" } } },
            block: { type: "integer" }, blockTime: iso,
            pendingEpoch: { type: "object", required: ["id", "collateralMicros"], properties: { id: { type: "integer" }, collateralMicros: micros } },
            currentEpoch: { type: ["object", "null"], description: "The latest epoch that started, live or final; null before the first.", properties: {
              id: { type: "integer" }, status: { enum: ["live", "settled", "voided"] }, startedAt: iso, expiry: iso, strikeMicros: micros, startPremiumPerShareMicros: micros,
              collateralMicros: micros, capacitySharesMicros: micros, soldSharesMicros: micros, availableSharesMicros: micros, premiumsMicros: micros,
              settlement: { type: ["object", "null"], properties: { navMicros: micros, effectiveAt: iso, submittedAt: iso, final: { type: "boolean" }, settleableFrom: { type: ["string", "null"], description: "When settle() can be called; null once settled." }, replaceableUntil: { type: ["string", "null"], description: "The same instant as settleableFrom, under its earlier name. No record replaces the first one at or after expiry." }, payoutMicros: { type: ["string", "null"] } } },
            } },
            quote: { type: ["object", "null"], description: "The price of one put now while an epoch is live; perShareMicros is null with a reason when it cannot be bought (sales closed, a NAV over an hour old).", properties: {
              perShareMicros: { type: ["string", "null"] }, navMicros: micros, navEffectiveAt: iso, secondsToExpiry: { type: "integer" }, recomputedPerShareMicros: { type: ["string", "null"] }, recomputationMatches: { type: ["boolean", "null"] }, reason: { type: "string" },
            } },
            history: { type: "array", items: { type: "object", properties: { id: { type: "integer" }, status: { enum: ["settled", "voided"] } } } },
            ...readMeta,
          } } } } },
          503: { description: "Base Sepolia could not be read (code puts_unavailable), or the desk is not deployed (code not_deployed)", content: { "application/json": { schema: error } } },
        },
      },
    },
    "/api/v1/status": {
      get: {
        operationId: "getStatus",
        summary: "Whether the system is alive right now",
        description: "The last NAV record and its age, the last record attempt with its outcome and each pricing gate's verdict, the US session now and when it next opens or closes, the scheduled jobs' heartbeats, the Base Sepolia RPC and the settlement relayer, which contracts are pinned and the build's commit. Every part carries state: live, stale (with the time it is from) or unavailable (with the reason). Always 200: a part that is down says so in its own state. While nothing is deployed on Base Sepolia it says so. It names no key, token or RPC address.",
        responses: {
          200: { description: "The status", content: { "application/json": { schema: { type: "object", required: ["generatedAt", "version", "session", "nav", "cycle", "gates", "crons", "settlement", "deployment", "database"], properties: {
            generatedAt: iso,
            version: { type: "object", required: ["state", "commit", "dirty"], properties: { state, reason, commit: { type: ["string", "null"], description: "The git commit the Worker was built from." }, dirty: { type: "boolean" }, builtAt: { type: ["string", "null"], format: "date-time" } } },
            session: { type: "object", required: ["open", "text"], properties: { open: { type: "boolean" }, reason: { type: ["string", "null"] }, holiday: { type: ["string", "null"] }, nextOpenAt: { type: ["string", "null"], format: "date-time" }, closesAt: { type: ["string", "null"], format: "date-time" }, text: { type: "string" } } },
            nav: { type: "object", required: ["state", "usableForOrders"], properties: {
              state, reason, source: { enum: ["registry-snapshot", "confirmed-log", null] }, effectiveAt: { type: ["string", "null"], format: "date-time" }, ageSeconds: { type: ["integer", "null"] },
              perShareMicros: nullableMicros, transactionHash: { type: ["string", "null"] }, readAt: { type: ["string", "null"], format: "date-time" },
              usableForOrders: { type: "boolean", description: "Whether the record is under an hour old, which the fund and the lending market require." },
            } },
            cycle: { type: "object", required: ["state", "blockers", "warnings"], properties: {
              state, reason, evaluatedAt: { type: ["string", "null"], format: "date-time" }, ageSeconds: { type: ["integer", "null"] },
              outcome: { enum: ["recorded", "settlement_simulated", "settlement_pending", "settlement_failed", "market_closed", "base_rpc", "feed", "coinbase_api", "oracle_registry", "pool_deviation", "nothing_new", "blocked", null] },
              outcomeText: { type: ["string", "null"] }, blockers: { type: "array", items: { type: "string" } }, warnings: { type: "array", items: { type: "string" } }, retryAt: { type: ["string", "null"], format: "date-time" },
              publication: { type: ["object", "null"], properties: { status: { enum: ["queued", "submitted", "confirmed", "failed", "simulated"] }, asOf: iso, transactionHash: { type: ["string", "null"] }, error: { type: ["string", "null"] } } },
              coinbaseApi: { type: ["object", "null"], description: "What the attempt read from the Coinbase Tokenized Stocks API.", properties: { tokenList: { enum: ["api", "cache", "unread"] }, tokenListReadAt: { type: ["string", "null"], format: "date-time" }, bytes: { type: "integer" } } },
            } },
            gates: { type: "array", items: { type: "object", required: ["id", "name", "state", "current"], properties: {
              id: { enum: ["session", "feeds", "coinbaseApi", "oracleRegistry", "pools", "record"] }, name: { type: "string" }, what: { type: "string" },
              state: { enum: ["pass", "block", "warn", "not_checked"] }, detail: { type: ["string", "null"] }, asOf: { type: ["string", "null"], format: "date-time" },
              current: { type: "boolean", description: "False when the verdict is from an attempt more than eleven minutes old." },
            } } },
            crons: { type: "array", items: { type: "object", required: ["job", "cron", "state"], properties: {
              job: { type: "string" }, cron: { type: "string" }, what: { type: "string" }, state, ok: { type: ["boolean", "null"] }, lastRunAt: { type: ["string", "null"], format: "date-time" }, ageSeconds: { type: ["integer", "null"] }, outcome: { type: ["string", "null"] }, reason,
            } } },
            settlement: { type: "object", required: ["chain", "rpc", "relayer", "log"], properties: {
              chain: { type: "object", properties: { name: { type: "string" }, chainId: { type: "integer" } } },
              rpc: { type: "object", required: ["state", "custom"], properties: { state, reason, custom: { type: "boolean", description: "Whether a private RPC is configured; its address is never served." }, host: { type: ["string", "null"], description: "The endpoint that answered the check: a public host, or private:<provider's domain>." }, blockNumber: { type: ["string", "null"] }, checkedAt: { type: ["string", "null"], format: "date-time" } } },
              relayer: { type: "object", required: ["state", "configured"], properties: { state, reason, configured: { type: "boolean" }, ready: { type: ["boolean", "null"] }, signerConfigured: { type: ["boolean", "null"] }, checkedAt: { type: ["string", "null"], format: "date-time" } } },
              log: { type: "object", required: ["state"], properties: { state, reason, pending: { type: ["integer", "null"] }, last: { type: ["object", "null"], properties: { status: { type: "string" }, action: { type: "string" }, at: { type: "string" }, error: { type: ["string", "null"] } } } } },
            } },
            pricing: { type: "object", properties: { chain: { type: "object", properties: { name: { type: "string" }, chainId: { type: "integer" } } }, rpc: { type: "string" }, custom: { type: "boolean" },
              feedSource: { type: ["object", "null"], description: "Which RPC endpoints served the feed read of the last attempt, whether any was a fallback, and the second endpoint the rounds were read from again.", properties: { hosts: { type: "array", items: { type: "string" } }, fallback: { type: "boolean" }, crossCheck: { type: ["object", "null"] } } } } },
            deployment: { type: "object", required: ["baseSepolia", "baseMainnet"], properties: { baseSepolia: pinSet, baseMainnet: pinSet } },
            features: { type: "object", properties: { oneClickBuy: { type: "boolean" }, gasSponsorship: { type: "boolean" }, builderCode: { type: "boolean" } } },
            database: { type: "object", required: ["state"], properties: { state, reason } },
          } } } } },
        },
      },
    },
    "/api/v1/indexes": {
      get: {
        operationId: "listIndexes",
        summary: "Stock indexes users created on Base mainnet",
        description: "The newest indexes (up to 50) made with GrabitIndexFactory on Base mainnet (8453): each is a GrabitFeedNav of up to ten Coinbase tokenized stocks with chosen weights, started at 100 USD, whose NAV per share is computed on chain from the Coinbase Chainlink NAV feeds. Read from the factory's views at block. While the factory is not deployed, 503 with code not_deployed and the universe an index is built from.",
        responses: {
          200: { description: "The indexes", content: { "application/json": { schema: { type: "object", required: ["factory", "total", "indexes"], properties: {
            factory: address, chainId: { const: 8453 }, total: { type: "integer" }, shown: { type: "integer" }, block: { type: "integer" }, blockTime: iso,
            indexes: { type: "array", items: { type: "object", properties: { address, name: { type: "string" }, symbol: { type: "string" }, creator: address, createdAt: iso, constituents: { type: "integer" }, nav: { type: ["string", "null"], description: "NAV per share, 8 decimals; null when a feed is unusable now." }, navUsd: { type: ["string", "null"] }, status: { type: "string" }, explorerUrl: { type: "string", format: "uri" }, page: { type: "string" } } } },
            rule: { type: "string" }, readAt: iso, stale: { type: "boolean" },
          } } } } },
          503: { description: "The factory is not deployed on Base yet (code not_deployed), or Base could not be read", content: { "application/json": { schema: error } } },
        },
      },
    },
    "/api/v1/indexes/{address}": {
      get: {
        operationId: "getIndex",
        summary: "One user-created index, checked",
        description: "An index's constituents (feed, weight, units per share), its navStatus() on chain, each feed's latestRoundData() at the same block and the NAV recomputed from them (Σ floor(unitsWad × answer / 1e18)); matches says whether the two agree.",
        parameters: [{ name: "address", in: "path", required: true, schema: address }],
        responses: {
          200: { description: "The index", content: { "application/json": { schema: { type: "object", required: ["address", "constituents", "onchain", "recomputed"], properties: {
            address, factory: address, name: { type: "string" }, symbol: { type: "string" }, description: { type: "string" }, creator: address, createdAt: iso,
            constituents: { type: "array", items: { type: "object", properties: { symbol: { type: ["string", "null"] }, feed: address, weightBps: { type: "integer" }, unitsWad: { type: "string" }, answer: { type: "string" }, updatedAt: iso, value: { type: "string" } } } },
            onchain: { type: "object", properties: { nav: { type: ["string", "null"] }, status: { type: "string" }, statusCode: { type: "integer" }, roundId: { type: "string" } } },
            recomputed: { type: "string" }, matches: { type: ["boolean", "null"] }, navUsd: { type: ["string", "null"] }, blockNumber: { type: "integer" }, blockTime: iso, readAt: iso, stale: { type: "boolean" },
          } } } } },
          400: { description: "Not an address", content: { "application/json": { schema: error } } },
          404: { description: "No index made by the factory has this address", content: { "application/json": { schema: error } } },
          503: { description: "The factory is not deployed on Base yet (code not_deployed), or Base could not be read", content: { "application/json": { schema: error } } },
        },
      },
    },
    "/api/v1/session": {
      get: {
        operationId: "getSession",
        summary: "Whether the US equity session is open, by the calendar and by each session guard on chain",
        description: "The app's NYSE calendar (2026–2028, holidays and early closes) in two modes, extended (Mon–Fri 04:00–20:00 New York) and feed_hours (Sunday 20:00 to Friday 20:00 New York), and every GrabitSessionGuard the app pins on Base and Base Sepolia, read live, with whether each agrees with the calendar. A guard that is not pinned is not_deployed and nothing is read; one that cannot be read is unavailable with a reason. Always 200.",
        responses: {
          200: { description: "The session now", content: { "application/json": { schema: { type: "object", required: ["about", "at", "calendar", "guards"], properties: {
            about: { type: "string" }, at: { type: "string", format: "date-time" },
            calendar: { type: "object", required: ["extended", "feed_hours"], properties: Object.fromEntries(["extended", "feed_hours"].map(mode => [mode, { type: "object", required: ["open", "reason", "holiday", "nextOpenAt", "closesAt"], properties: {
              open: { type: "boolean" }, reason: { type: ["string", "null"], enum: ["weekend", "holiday", "before_open", "after_close", "calendar", "early_close", null] }, holiday: { type: ["string", "null"] },
              nextOpenAt: { type: ["string", "null"], format: "date-time" }, closesAt: { type: ["string", "null"], format: "date-time" },
            } }])) },
            guards: { type: "array", items: { type: "object", required: ["id", "chain", "chainId", "mode", "address", "status", "state", "nextOpenAt", "closesAt", "agreesWithCalendar", "reason"], properties: {
              id: { enum: ["base-extended", "base-feed-hours", "base-sepolia-extended"] }, chain: { enum: ["Base", "Base Sepolia"] }, chainId: { enum: [8453, 84532] },
              mode: { enum: ["extended", "feed_hours"] }, address: { type: ["string", "null"] },
              status: { enum: ["live", "not_deployed", "unavailable"] },
              state: { type: ["string", "null"], enum: ["open", "weekend", "holiday", "before_open", "after_close", "calendar_expired", "early_close", null] },
              nextOpenAt: { type: ["string", "null"], format: "date-time" }, closesAt: { type: ["string", "null"], format: "date-time" },
              agreesWithCalendar: { type: ["boolean", "null"] }, reason: { type: ["string", "null"] },
            } } },
          } } } } },
        },
      },
    },
    "/api/v1/permissions": {
      get: {
        operationId: "getPermissions",
        summary: "Who can do what: every contract's keys, what each can and cannot do, and who holds them now",
        description: "Every contract of the project on Base Sepolia and the read-only ones meant for Base, deployed or not. For each: the keys that exist (administrator, publisher, minter; none for most), what each key can do, what nobody can do with the test or source line that shows it, and what the contract relies on. For a deployed contract the holders of its roles and its pause flag are read from Base Sepolia; a contract that is not deployed says so (status not_deployed) and nothing is read. The contracts are unaudited demo contracts.",
        responses: {
          200: { description: "The contracts", content: { "application/json": { schema: { type: "object", required: ["network", "chainId", "deployed", "noKey", "contracts"], properties: {
            about: { type: "string" }, network: { type: "string" }, chainId: { const: 84532 },
            deployed: { type: "boolean", description: "Whether any contract is deployed; false while every status is not_deployed." },
            noKey: { type: "array", items: { type: "string" }, description: "The contracts with no owner, administrator, pause or setter." },
            contracts: { type: "array", items: { type: "object", required: ["id", "name", "contract", "chain", "status", "statusText", "keys", "roles", "pausable", "can", "cannot"], properties: {
              id: { type: "string" }, name: { type: "string" }, contract: { type: "string" }, chain: { enum: ["Base Sepolia", "Base"] },
              address: { type: ["string", "null"] }, explorerUrl: { type: ["string", "null"] },
              status: { enum: ["live", "not_deployed", "unavailable"], description: "live: deployed and read; not_deployed: not pinned, nothing read; unavailable: deployed, but a role or the pause flag could not be read." },
              statusText: { type: "string" }, keys: { type: "string" },
              roles: { type: "array", items: { type: "object", properties: { role: { type: "string" }, holder: { type: ["string", "null"] } } } },
              pausable: { type: "boolean" }, paused: { type: ["boolean", "null"] },
              can: { type: "array", items: { type: "string" } },
              cannot: { type: "array", items: { type: "object", properties: { statement: { type: "string" }, evidence: { type: "string", description: "A file of the public repository and the test title or source line in it." } } } },
              dependsOn: { type: ["string", "null"] },
            } } },
            readAt: { type: ["string", "null"], format: "date-time" }, stale: { type: "boolean" },
          } } } } },
          503: { description: "Base Sepolia could not be read (code permissions_unavailable)", content: { "application/json": { schema: error } } },
        },
      },
    },
    "/mcp": {
      post: {
        operationId: "mcp",
        summary: "Model Context Protocol (Streamable HTTP, JSON responses)",
        description: "JSON-RPC 2.0: initialize, ping, tools/list and tools/call. Tools: get_mag7_nav, verify_mag7_nav, get_mag7_holdings, quote_mag7_order, prepare_mag7_order, get_mag7_pools, get_mag7_market_activity, get_index, get_mag7_calls, get_mag7_puts. All read only; prepare_mag7_order returns unsigned transactions.",
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["jsonrpc", "method"], properties: { jsonrpc: { const: "2.0" }, id: { type: ["string", "integer"] }, method: { type: "string" }, params: { type: "object" } } },
          examples: { quote: { value: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "quote_mag7_order", arguments: { side: "buy", amount: 500 } } } } } } } },
        responses: { 200: { description: "A JSON-RPC response" }, 202: { description: "Notifications accepted" } },
      },
    },
  },
} as const;

export function GET() {
  return new Response(JSON.stringify(OPENAPI, null, 2), { headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "public, max-age=3600" } });
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}
