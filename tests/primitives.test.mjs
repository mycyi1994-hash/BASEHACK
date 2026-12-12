// The primitives list (lib/primitives.ts): one description of each for the home page, the Primitives
// page and the story, its state from the pins alone, and links only to files that exist.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { setTestDeployment, setTestMainnetDeployment, UNDEPLOYED_DEPLOYMENT, UNDEPLOYED_MAINNET } from "../lib/deployment.ts";
import { CORE_PRIMITIVES, DEMONSTRATIONS, PRIMITIVES, REPOSITORY, primitive, primitiveStatus, sourceUrl } from "../lib/primitives.ts";

test("every primitive names files that exist in the repository, and says what it does and what goes wrong without it", () => {
  assert.deepEqual(PRIMITIVES.map(item => item.id), ["session-guard", "feed-nav", "weekend-pools", "session-options", "publisher-gates", "index-factory", "guard-adapters", "indicative-nav"]);
  assert.deepEqual(CORE_PRIMITIVES, ["session-guard", "feed-nav", "weekend-pools", "session-options"]);
  for (const item of PRIMITIVES) {
    assert.ok(item.source.length > 0 && item.tests.length > 0, item.id);
    for (const path of [...item.source, ...item.tests]) assert.ok(existsSync(new URL(`../${path}`, import.meta.url)), `${item.id}: ${path}`);
    assert.match(item.summary, /\.$/);
    assert.match(item.without, /\.$/);
    assert.match(item.tryIt.href, /^\/[a-z0-9/#-]*$/);
  }
  assert.equal(REPOSITORY, "https://github.com/mycyi1994-hash/BASEHACK");
  assert.equal(sourceUrl("contracts/GrabitSessionGuard.sol"), "https://github.com/mycyi1994-hash/BASEHACK/blob/main/contracts/GrabitSessionGuard.sol");
});

test("each demonstration is a product page built with primitives that exist", () => {
  assert.deepEqual(DEMONSTRATIONS.map(item => [item.name, item.href]), [["MAG7 basket", "/products/mag7"], ["Borrow", "/borrow"], ["Options", "/options"], ["Build your own index", "/indexes"]]);
  for (const item of DEMONSTRATIONS) for (const id of item.uses) assert.ok(primitive(id), `${item.name} uses ${id}`);
});

test("with nothing pinned every primitive is UNAVAILABLE and says where it is not deployed, with no address", () => {
  setTestDeployment(UNDEPLOYED_DEPLOYMENT);
  setTestMainnetDeployment(UNDEPLOYED_MAINNET);
  try {
    for (const item of PRIMITIVES) {
      const status = primitiveStatus(item.id);
      assert.equal(status.state, "unavailable", item.id);
      assert.deepEqual(status.links, [], item.id);
      // The session guard is for both chains; with neither pinned it names Base, where the feeds' guards go.
      assert.match(status.text, item.chain.startsWith("Base mainnet") || item.id === "session-guard" ? /^Not deployed on Base yet\./ : /Not deployed on Base Sepolia yet/, item.id);
      assert.doesNotMatch(status.text, /0x[0-9a-f]{6}/i, item.id);
    }
  } finally {
    setTestDeployment(null);
    setTestMainnetDeployment(null);
  }
});

test("a pinned contract makes its primitive LIVE with a link to that address on the right explorer", () => {
  const address = (digit) => `0x${digit.repeat(40)}`;
  setTestDeployment({ ...UNDEPLOYED_DEPLOYMENT, registry: address("1"), callDesk: address("2"), v4Pool: { hook: address("3") } });
  setTestMainnetDeployment({ sessionGuard: address("a"), indexFactory: address("b"), indexFactoryBlock: 1 });
  try {
    assert.deepEqual(primitiveStatus("session-guard"), { state: "live", text: "Deployed on Base.", links: [{ label: "GrabitSessionGuard 0xaaaa…aaaa", href: `https://basescan.org/address/${address("a")}` }] });
    // The second guard (feed hours) and the indicative value are linked once they are pinned too.
    setTestMainnetDeployment({ sessionGuard: address("a"), sessionGuardFeedHours: address("c"), indexFactory: address("b"), indexFactoryBlock: 1, indicativeNav: address("d") });
    assert.deepEqual(primitiveStatus("session-guard").links.map(link => link.label), ["GrabitSessionGuard 0xaaaa…aaaa", "GrabitSessionGuard, feed hours 0xcccc…cccc"]);
    assert.deepEqual(primitiveStatus("indicative-nav"), { state: "live", text: "Deployed on Base. Indicative only, never a NAV.", links: [{ label: "GrabitIndicativeNav 0xdddd…dddd", href: `https://basescan.org/address/${address("d")}` }] });
    // The adapters are deployed per market by whoever runs it: nothing of Basegate's is ever pinned.
    assert.equal(primitiveStatus("guard-adapters").state, "unavailable", "without --with-adapters the adapters stay per integration");
    setTestMainnetDeployment({ sessionGuard: address("a"), sessionGuardFeedHours: address("c"), indexFactory: address("b"), indexFactoryBlock: 1, indicativeNav: address("d"), adapterGuard: address("e"), morphoOracle: address("f"), guardedAggregator: address("9"), consumer: address("8") });
    assert.deepEqual(primitiveStatus("guard-adapters"), { state: "live", text: "Reference oracles deployed on Base around the Coinbase NVDA feed. Each lending market deploys its own.", links: [{ label: "GrabitMorphoOracle 0xffff…ffff", href: `https://basescan.org/address/${address("f")}` }, { label: "GrabitGuardedAggregator 0x9999…9999", href: `https://basescan.org/address/${address("9")}` }] });
    assert.deepEqual(primitiveStatus("index-factory").links, [{ label: "GrabitIndexFactory 0xbbbb…bbbb", href: `https://basescan.org/address/${address("b")}` }]);
    assert.equal(primitiveStatus("feed-nav").state, "live");
    assert.deepEqual(primitiveStatus("publisher-gates").links, [{ label: "GrabitNavRegistry 0x1111…1111", href: `https://sepolia.basescan.org/address/${address("1")}` }]);
    // One desk of the two, one hook of the two: live, linking only what is pinned.
    assert.deepEqual(primitiveStatus("session-options").links, [{ label: "GrabitCallDesk 0x2222…2222", href: `https://sepolia.basescan.org/address/${address("2")}` }]);
    assert.deepEqual(primitiveStatus("weekend-pools").links, [{ label: "GrabitRwaLiquidityHook 0x3333…3333", href: `https://sepolia.basescan.org/address/${address("3")}` }]);
  } finally {
    setTestDeployment(null);
    setTestMainnetDeployment(null);
  }
});

test("the session guard deployed on Base Sepolia makes the primitive LIVE there, and still says the Base mainnet guards are not deployed", () => {
  const guard = "0xaef72d973052727a6d45b447643091f56cdba810";
  setTestDeployment({ ...UNDEPLOYED_DEPLOYMENT, sessionGuard: guard });
  setTestMainnetDeployment(UNDEPLOYED_MAINNET);
  try {
    const status = primitiveStatus("session-guard");
    assert.equal(status.state, "live");
    assert.match(status.text, /^Deployed on Base Sepolia, where both Uniswap v4 hooks read it before every swap\. The two guards for Base mainnet \(around the basket NAV feed\) are not deployed yet\.$/);
    assert.deepEqual(status.links, [{ label: "GrabitSessionGuard 0xaef7…a810", href: `https://sepolia.basescan.org/address/${guard}` }]);
    // A Base mainnet guard, once pinned, is what the card names.
    setTestMainnetDeployment({ ...UNDEPLOYED_MAINNET, sessionGuard: `0x${"5".repeat(40)}` });
    assert.equal(primitiveStatus("session-guard").text, "Deployed on Base.");
  } finally {
    setTestDeployment(null);
    setTestMainnetDeployment(null);
  }
});
