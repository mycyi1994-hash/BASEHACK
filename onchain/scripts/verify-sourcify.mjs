/**
 * Source verification without an explorer API key: sends each deployed contract's exported solc
 * Standard JSON input (deployments/verification/<network>/<Contract>.standard-input.json, written
 * by the deploy and by `npm run verify:export`) to Sourcify's public API, which recompiles it and
 * compares the result with the bytecode on chain.
 *
 *   node scripts/verify-sourcify.mjs            Base Sepolia (deployments/base-sepolia.json)
 *   node scripts/verify-sourcify.mjs --mainnet  Base (deployments/base-mainnet.json)
 *   node scripts/verify-sourcify.mjs --check    only ask Sourcify what it already holds
 *   node scripts/verify-sourcify.mjs --blockscout   the same inputs to Blockscout's keyless API
 *
 * Plain Node: no Hardhat, no .env, no key, no transaction. The API (docs.sourcify.dev, "API v2"):
 * POST /v2/verify/{chainId}/{address} with { stdJsonInput, compilerVersion, contractIdentifier,
 * creationTransactionHash } answers 202 with a verificationId; GET /v2/verify/{verificationId}
 * says when the job is done; GET /v2/contract/{chainId}/{address} gives the match ("exact_match"
 * when the metadata hash matches too, "match" when only the bytecode does).
 *
 * It writes deployments/verification/<network>/sourcify.json: one row per contract with the match
 * and the link, or the error Sourcify gave.
 *
 * --blockscout sends the same files to Blockscout instead (Base Sepolia:
 * base-sepolia.blockscout.com; Base: base.blockscout.com), whose API takes them without a key:
 * POST /api/v2/smart-contracts/{address}/verification/via/standard-input (multipart:
 * compiler_version, license_type, contract_name, autodetect_constructor_args, files[0]), then
 * GET /api/v2/smart-contracts/{address} until is_verified. It writes blockscout.json. Blockscout
 * also imports matches from Sourcify by itself, sooner or later; a contract it already shows as
 * verified is left alone.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SERVER = process.env.SOURCIFY_SERVER ?? "https://sourcify.dev/server";
const REPO = "https://repo.sourcify.dev";
const here = dirname(fileURLToPath(import.meta.url));
const mainnet = process.argv.includes("--mainnet");
const checkOnly = process.argv.includes("--check");
const blockscout = process.argv.includes("--blockscout");
const BLOCKSCOUT = process.env.BLOCKSCOUT_SERVER ?? (mainnet ? "https://base.blockscout.com" : "https://base-sepolia.blockscout.com");
const network = mainnet ? "base-mainnet" : "base-sepolia";
const recordPath = join(here, "..", "deployments", `${network}.json`);
const dir = join(here, "..", "deployments", "verification", network);

/** Contracts in the record that are not ours and are not verified from here. */
const NOT_OURS = new Set(["UniswapV4PoolManager"]);
/** The deploy step that created each contract, for records that carry no deploymentTransaction on the contract. */
const STEP_OF = { GrabitDemoDollar: "dollar", GrabitBasketFund: "fund" };

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function api(path, init) {
  const response = await fetch(`${SERVER}${path}`, { ...init, signal: AbortSignal.timeout(60_000) });
  const text = await response.text();
  let body;
  try { body = JSON.parse(text); } catch { body = { message: text.slice(0, 300) }; }
  return { status: response.status, body };
}

/**
 * What Sourcify holds for an address: { match, creationMatch, runtimeMatch } (null when unknown) and
 * the contract it compiled, as "path:Name". Asked with `fields`, since the bare lookup was served
 * from a cache for some minutes after a match was upgraded (seen 30 Nov 2026).
 */
async function lookup(chainId, address) {
  const { status, body } = await api(`/v2/contract/${chainId}/${address}?fields=compilation.fullyQualifiedName`);
  if (status !== 200 && status !== 404) throw new Error(`lookup ${status}: ${body.message ?? body.customCode ?? "no message"}`);
  return { match: body.match ?? null, creationMatch: body.creationMatch ?? null, runtimeMatch: body.runtimeMatch ?? null, name: body.compilation?.fullyQualifiedName ?? null, verifiedAt: body.verifiedAt ?? null };
}

function field(text, name) {
  const line = text.split("\n").find(row => row.startsWith(name));
  return line ? line.slice(name.length).trim() : null;
}

async function verify(chainId, name, contract, steps) {
  const address = contract.address;
  const row = { contract: name, address, match: null, creationMatch: null, runtimeMatch: null, name: null, url: null, error: null };
  const held = await lookup(chainId, address);
  // A "match" Sourcify already holds may be its own guess from a similar contract verified earlier
  // (it names that contract's source, not ours), so only an exact match is left alone.
  if (held.match !== "exact_match" && !checkOnly) {
    const inputPath = join(dir, `${name}.standard-input.json`);
    const notesPath = join(dir, `${name}.txt`);
    if (!existsSync(inputPath) || !existsSync(notesPath)) return { ...row, error: `no exported input in ${dir} (npm run verify:export)` };
    const notes = readFileSync(notesPath, "utf8");
    const creationTransactionHash = contract.deploymentTransaction ?? steps?.[STEP_OF[name]]?.hash;
    const request = {
      stdJsonInput: JSON.parse(readFileSync(inputPath, "utf8")),
      compilerVersion: (field(notes, "compiler") ?? "").replace(/^v/, ""),
      contractIdentifier: field(notes, "contract name"),
      ...(creationTransactionHash ? { creationTransactionHash } : {}),
    };
    const sent = await api(`/v2/verify/${chainId}/${address}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request) });
    // 409 already_verified: Sourcify holds an exact match already, whatever the lookup said a moment ago.
    const alreadyExact = sent.status === 409 && sent.body.customCode === "already_verified";
    if (sent.status !== 202 && !alreadyExact) return { ...row, error: `submit ${sent.status}: ${sent.body.customCode ?? ""} ${sent.body.message ?? ""}`.trim() };
    const id = sent.body.verificationId;
    for (let attempt = 0; !alreadyExact && attempt < 60; attempt += 1) {
      await sleep(3_000);
      const job = await api(`/v2/verify/${id}`);
      if (job.status !== 200) return { ...row, error: `job ${job.status}: ${job.body.message ?? ""}`.trim() };
      if (!job.body.isJobCompleted) continue;
      if (job.body.error) return { ...row, error: `${job.body.error.customCode ?? "failed"}: ${job.body.error.message ?? ""}`.trim() };
      break;
    }
  }
  const now = held.match === "exact_match" || checkOnly ? held : await lookup(chainId, address);
  if (!now.match) return { ...row, error: row.error ?? (checkOnly ? "not verified on Sourcify" : "the job did not finish in three minutes") };
  return { ...row, ...now, url: `${REPO}/${chainId}/${address}` };
}

/** A Blockscout request, waiting and asking again while it answers 429 (its keyless limit is a few requests a minute). */
async function blockscoutFetch(path, init) {
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(`${BLOCKSCOUT}${path}`, { ...init?.(), headers: { accept: "application/json" }, signal: AbortSignal.timeout(120_000) });
    if (response.status !== 429 || attempt >= 8) return response;
    await sleep(30_000);
  }
}

/** What Blockscout shows for an address, or null while it has no verified source for it. */
async function blockscoutLookup(address) {
  const response = await blockscoutFetch(`/api/v2/smart-contracts/${address}`);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Blockscout lookup ${response.status}`);
  const body = await response.json();
  return body.is_verified ? { name: body.name ?? null, full: body.is_fully_verified === true, verifiedAt: body.verified_at ?? null, viaSourcify: body.is_verified_via_sourcify === true } : null;
}

async function verifyOnBlockscout(name, contract) {
  const address = contract.address;
  const row = { contract: name, address, verified: false, full: false, name: null, verifiedAt: null, url: `${BLOCKSCOUT}/address/${address}?tab=contract`, error: null };
  let held = await blockscoutLookup(address);
  if (!held && !checkOnly) {
    const inputPath = join(dir, `${name}.standard-input.json`);
    const notesPath = join(dir, `${name}.txt`);
    if (!existsSync(inputPath) || !existsSync(notesPath)) return { ...row, error: `no exported input in ${dir} (npm run verify:export)` };
    const notes = readFileSync(notesPath, "utf8");
    const form = () => {
      const body = new FormData();
      body.set("compiler_version", field(notes, "compiler") ?? "");
      body.set("license_type", (field(notes, "license") ?? "none").toLowerCase());
      body.set("contract_name", name);
      body.set("autodetect_constructor_args", "true");
      body.set("files[0]", new Blob([readFileSync(inputPath)], { type: "application/json" }), `${name}.standard-input.json`);
      return { method: "POST", body };
    };
    // Blockscout learns that an address is a contract when the address is first asked for, so ask,
    // then submit, and ask again while it still answers "Address is not a smart-contract".
    let sent, text;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      await blockscoutFetch(`/api/v2/addresses/${address}`);
      await sleep(attempt ? 10_000 : 2_000);
      sent = await blockscoutFetch(`/api/v2/smart-contracts/${address}/verification/via/standard-input`, form);
      text = await sent.text();
      if (sent.status !== 404) break;
    }
    if (!sent.ok) return { ...row, error: `submit ${sent.status}: ${text.slice(0, 200)}` };
    for (let attempt = 0; !held && attempt < 30; attempt += 1) {
      await sleep(4_000);
      held = await blockscoutLookup(address);
    }
  }
  if (!held) return { ...row, error: checkOnly ? "not verified on Blockscout" : "Blockscout accepted the files but shows no verified source after two minutes" };
  return { ...row, verified: true, full: held.full, name: held.name, verifiedAt: held.verifiedAt };
}

const record = JSON.parse(readFileSync(recordPath, "utf8"));
if (blockscout) {
  const rows = [];
  for (const [name, contract] of Object.entries(record.contracts)) {
    if (NOT_OURS.has(name)) continue;
    let row;
    try { row = await verifyOnBlockscout(name, contract); } catch (error) { row = { contract: name, address: contract.address, verified: false, url: null, error: error instanceof Error ? error.message : String(error) }; }
    rows.push(row);
    console.log(`${row.verified ? (row.full ? "verified    " : "partial     ") : "FAILED      "} ${name.padEnd(26)} ${row.address}  ${row.verified ? row.url : row.error}`);
  }
  if (!checkOnly) writeFileSync(join(dir, "blockscout.json"), `${JSON.stringify({ network, chainId: record.chainId, server: BLOCKSCOUT, checkedAt: new Date().toISOString(), contracts: rows }, null, 2)}\n`);
  process.exit(rows.every(row => row.verified) ? 0 : 1);
}
const rows = [];
for (const [name, contract] of Object.entries(record.contracts)) {
  if (NOT_OURS.has(name)) continue;
  let row;
  try { row = await verify(record.chainId, name, contract, record.steps); } catch (error) { row = { contract: name, address: contract.address, match: null, url: null, error: error instanceof Error ? error.message : String(error) }; }
  rows.push(row);
  console.log(`${row.match ? row.match.padEnd(12) : "FAILED      "} ${name.padEnd(26)} ${row.address}  ${row.url ?? row.error}`);
}
const out = { network, chainId: record.chainId, server: SERVER, checkedAt: new Date().toISOString(), contracts: rows };
if (!checkOnly) writeFileSync(join(dir, "sourcify.json"), `${JSON.stringify(out, null, 2)}\n`);
process.exitCode = rows.every(row => row.match) ? 0 : 1;
