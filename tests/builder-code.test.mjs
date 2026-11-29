import "./fixtures/deployment.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { Attribution } from "ox/erc8021";
import { ERC8021_MARKER, attributed, builderCodeSuffix, decodeBuilderCodes, encodeBuilderCodes, withDataSuffix } from "../lib/builder-code.ts";
import { GET as eligibility } from "../app/api/eligibility/route.ts";
import { env } from "cloudflare:workers";

const MARKER = "0x80218021802180218021802180218021";

test("the suffix is ERC-8021 schema 0: codes, their length, schema 0 and the 8021 marker, as ox encodes it", () => {
  assert.equal(`0x${ERC8021_MARKER}`, Attribution.ercSuffix);
  for (const codes of [["baseapp"], ["baseapp", "morpho"], ["bc_b7k3p9da"]]) assert.equal(encodeBuilderCodes(codes), Attribution.toDataSuffix({ codes }), codes.join(","));
  // The ERC's own test vector: calldata 0xdddddddd attributed to "baseapp".
  assert.equal(withDataSuffix("0xdddddddd", encodeBuilderCodes(["baseapp"])), "0xdddddddd62617365617070070080218021802180218021802180218021");
  assert.deepEqual(Attribution.fromData(withDataSuffix("0xdddddddd", builderCodeSuffix("bc_b7k3p9da"))), { codes: ["bc_b7k3p9da"], id: 0 });
  assert.deepEqual(decodeBuilderCodes(`0xdddddddd${encodeBuilderCodes(["a", "b"]).slice(2)}`), ["a", "b"]);
  assert.equal(decodeBuilderCodes("0xdddddddd"), null);
});

test("BASE_BUILDER_CODE takes a code or its encoded suffix; empty or unusable values add nothing", () => {
  assert.equal(builderCodeSuffix(""), null);
  assert.equal(builderCodeSuffix(undefined), null);
  assert.equal(builderCodeSuffix("   "), null);
  assert.equal(builderCodeSuffix(" bc_b7k3p9da "), "0x62635f62376b33703964610b0080218021802180218021802180218021");
  const encoded = Attribution.toDataSuffix({ codes: ["bc_b7k3p9da"] });
  assert.equal(builderCodeSuffix(encoded), encoded);
  assert.equal(builderCodeSuffix(encoded.toUpperCase().replace("0X", "0x")), encoded);
  // The example suffix on Base's wallet-developer page puts the length first; it does not parse as ERC-8021, so it is refused.
  assert.equal(builderCodeSuffix("0x07626173656170700080218021802180218021802180218021"), null);
  assert.equal(builderCodeSuffix(MARKER), null);
  assert.equal(builderCodeSuffix("has space"), null);
  assert.equal(builderCodeSuffix("x".repeat(256)), null);
});

test("a call carries the suffix once, at the very end of its calldata; with none it is unchanged", () => {
  const suffix = builderCodeSuffix("bc_b7k3p9da");
  const call = { to: "0x000000000000000000000000000000000000f0d2", data: "0x4e71d92d" };
  assert.deepEqual(attributed(call, suffix), { ...call, data: `0x4e71d92d${suffix.slice(2)}` });
  assert.equal(attributed(attributed(call, suffix), suffix).data, `0x4e71d92d${suffix.slice(2)}`, "never twice");
  assert.equal(attributed(call, null), call);
  assert.equal(withDataSuffix("0x4e71d92d", null), "0x4e71d92d");
});

test("the page learns the suffix from GET /api/eligibility, and nothing when none is configured", async () => {
  delete env.BASE_BUILDER_CODE;
  assert.equal((await (await eligibility(new Request("https://grabit.test/api/eligibility"))).json()).builderDataSuffix, null);
  env.BASE_BUILDER_CODE = "bc_b7k3p9da";
  try {
    assert.equal((await (await eligibility(new Request("https://grabit.test/api/eligibility"))).json()).builderDataSuffix, builderCodeSuffix("bc_b7k3p9da"));
  } finally { delete env.BASE_BUILDER_CODE; }
});
