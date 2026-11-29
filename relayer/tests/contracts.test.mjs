import assert from "node:assert/strict";
import test from "node:test";
import { classifyRevert, planCall, RequestError } from "../src/contracts.ts";
import { idempotencyKey, productKey, toBytes32, toMicros, toUnixSeconds } from "../src/ids.ts";

const HASH = "23ab95cb6f4d59b7a12e61c8a61c960d0e1b064f0bb430c1cdb3820709c6c1c7";
const EFFECTIVE_AT = "2026-09-23T11:15:53.624Z";

test("publish_nav maps to publishNav on the registry with the product key", () => {
  const plan = planCall({
    entityType: "nav", entityId: `mag7:${EFFECTIVE_AT}`, action: "publish_nav",
    productId: "mag7", navPerShareMicros: "99999994", holdingsHash: HASH, effectiveAt: EFFECTIVE_AT,
  });
  assert.equal(plan.target, "navRegistry");
  assert.equal(plan.functionName, "publishNav");
  assert.deepEqual(plan.args, [productKey("mag7"), 99999994n, 0n, `0x${HASH}`, 1790162153n]);
});

test("publish_nav without a holdings hash is rejected before any RPC call", () => {
  assert.throws(
    () => planCall({ entityType: "nav", entityId: "x", action: "publish_nav", productId: "mag7", navPerShareMicros: "1", effectiveAt: EFFECTIVE_AT }),
    (error) => error instanceof RequestError && error.status === 400,
  );
});

test("publish_rebalance maps to publishRebalance with the holdings hash as evidence", () => {
  const plan = planCall({ entityType: "rebalance", entityId: `mag7:${EFFECTIVE_AT}`, action: "publish_rebalance", productId: "mag7", holdingsHash: HASH, effectiveAt: EFFECTIVE_AT });
  assert.equal(plan.target, "navRegistry");
  assert.equal(plan.functionName, "publishRebalance");
  assert.deepEqual(plan.args, [productKey("mag7"), `0x${HASH}`, 1790162153n]);
  assert.equal(idempotencyKey("rebalance", "mag7:x", "publish_rebalance"), "rebalance:mag7:x:publish_rebalance");
});

test("the retired share-ledger actions are refused", () => {
  for (const action of ["mint_subscription", "burn_redemption"]) {
    assert.throws(
      () => planCall({ entityType: "subscription", entityId: "sub_1", action, productId: "mag7", effectiveAt: EFFECTIVE_AT }),
      (error) => error instanceof RequestError && error.code === "unsupported_action",
    );
  }
});

test("reverts that mean the chain already holds the state count as settled", () => {
  assert.equal(classifyRevert("DuplicatePayload")?.kind, "settled");
  // A newer snapshot alone does not prove this payload landed; the submitter checks publishedPayload.
  assert.equal(classifyRevert("StalePublication")?.status, 409);
  assert.deepEqual([classifyRevert("FutureRecord")?.kind, classifyRevert("FutureRecord")?.status, classifyRevert("FutureRecord")?.code], ["client", 400, "future_record"]);
  assert.equal(classifyRevert("Unauthorized")?.code, "role_misconfigured");
  assert.equal(classifyRevert("ContractPaused")?.status, 503);
  assert.equal(classifyRevert("SomethingElse"), null);
  assert.equal(classifyRevert(undefined), null);
});

test("identifier helpers accept the engine's formats and reject the rest", () => {
  assert.equal(toBytes32(HASH), `0x${HASH}`);
  assert.equal(toBytes32(`0x${HASH.toUpperCase()}`), `0x${HASH}`);
  assert.throws(() => toBytes32("0x1234"));
  assert.equal(toMicros("2500000", "navPerShareMicros"), 2500000n);
  assert.throws(() => toMicros("2.5", "navPerShareMicros"));
  assert.throws(() => toMicros("", "navPerShareMicros"));
  assert.equal(toUnixSeconds(EFFECTIVE_AT), 1790162153n);
  assert.throws(() => toUnixSeconds("not a date"));
  assert.match(productKey("other"), /^0x[0-9a-f]{64}$/);
  assert.notEqual(productKey("other"), productKey("mag7"));
});
