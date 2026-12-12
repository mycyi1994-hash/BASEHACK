import { expect } from "chai";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CalendarExpiredError, nextEarlyClose, nextTradingWeeks, nextWeekdayHoliday, nyAt } from "../scripts/_calendar";
import { GENERATED_PINS_PATH, MAINNET_RECORD_PATH, SEPOLIA_RECORD_PATH, pinsFromMainnet, pinsFromSepolia, renderPins, sepoliaComplete, type MainnetRecord } from "../scripts/_pins";
import { KEEPER_CONFIG_PATH, archiveRecord, contractsChangedSince, contractsHash, writeKeeperVars } from "../scripts/_operator";
import { typedArgs } from "../scripts/_verify";
import { REHEARSAL_DIR } from "../scripts/_rehearsal";
import type { Deployment } from "../scripts/_deployment";

const unix = (iso: string) => Date.parse(iso) / 1000;
const readJson = <T>(path: string): T | null => (existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : null);

describe("Deploy tooling (scripts/_calendar.ts, _pins.ts, _operator.ts, _verify.ts)", () => {
  describe("the calendar the time-travel tests and the rehearsal pick dates from", () => {
    it("finds the next whole trading week, skipping weeks with a holiday or a clock change", () => {
      expect(nextTradingWeeks(unix("2026-11-28T12:00:00Z")).monday).to.equal("2026-11-30");
      // 21–25 Dec has Christmas, 28 Dec – 1 Jan New Year's Day: the next whole week starts 4 Jan 2027.
      expect(nextTradingWeeks(unix("2026-12-19T12:00:00Z")).monday).to.equal("2027-01-04");
      // 1–5 Nov 2027 ends in the clock change of Sunday 7 November.
      expect(nextTradingWeeks(unix("2027-10-30T12:00:00Z")).monday).to.equal("2027-11-08");
      const week = nextTradingWeeks(unix("2026-11-28T12:00:00Z"));
      expect(week.iso(4, "19:55")).to.equal("2026-12-05T00:55:00.000Z");
      expect(week.at(7, "04:00")).to.equal(unix("2026-12-07T09:00:00Z"));
      expect(nextTradingWeeks(unix("2026-11-28T12:00:00Z"), 2).monday).to.equal("2026-11-30");
    });

    it("finds the next weekday holiday with a trading eve, and a Friday one on request", () => {
      // Christmas 2026 follows an early close (24 Dec ends at 17:00), so the next holiday with a full eve is New Year's Day.
      expect(nextWeekdayHoliday(unix("2026-11-28T12:00:00Z"))).to.deep.include({ date: "2027-01-01", eve: "2026-12-31", nextOpenAt: "2027-01-04T09:00:00.000Z" });
      expect(nextWeekdayHoliday(unix("2026-11-28T12:00:00Z"), { friday: true }).date).to.equal("2027-01-01");
      expect(nextWeekdayHoliday(unix("2028-01-02T12:00:00Z")).date).to.equal("2028-04-14", "Good Friday 2028");
      expect(nextWeekdayHoliday(unix("2027-01-02T12:00:00Z")).date).to.equal("2027-03-26", "MLK Day and Presidents' Day fall on Mondays, after a weekend");
      expect(nextWeekdayHoliday(unix("2027-03-27T12:00:00Z"), { friday: true }).date).to.equal("2027-06-18");
      expect(nyAt("2027-07-01", "04:00")).to.equal(unix("2027-07-01T08:00:00Z"));
    });

    it("finds the next NYSE early close, and no whole week contains one", () => {
      expect(nextEarlyClose(unix("2026-11-28T12:00:00Z"))).to.deep.equal({ date: "2026-12-24", name: "Christmas Eve", nextOpenAt: "2026-12-28T09:00:00.000Z" });
      expect(nextEarlyClose(unix("2026-12-25T12:00:00Z")).date).to.equal("2027-11-26");
      expect(nextEarlyClose(unix("2027-11-27T12:00:00Z"))).to.deep.include({ date: "2028-07-03", nextOpenAt: "2028-07-05T08:00:00.000Z" });
      expect(() => nextEarlyClose(unix("2028-11-25T12:00:00Z"))).to.throw(CalendarExpiredError, /NYSE early close/);
      // The year boundary is inside the calendar now: 27–31 Dec 2027 is whole, and so is the Monday after it, 3 Jan 2028.
      expect(nextTradingWeeks(unix("2027-12-14T12:00:00Z")).monday).to.equal("2027-12-27");
    });

    it("fails with a plain message once the 2026–2028 calendar has nothing left", () => {
      expect(() => nextTradingWeeks(unix("2028-12-12T12:00:00Z"))).to.throw(CalendarExpiredError, /2026–2028 only/);
      expect(() => nextTradingWeeks(unix("2028-12-03T12:00:00Z"), 2)).to.throw(CalendarExpiredError, /run of 2 whole trading weeks/);
      expect(() => nextWeekdayHoliday(unix("2028-12-24T12:00:00Z"))).to.throw(CalendarExpiredError);
    });
  });

  describe("the app's pins, generated from the deployment records", () => {
    it("lib/deployment-generated.ts is exactly what the records on disk generate (never a hand edit)", () => {
      const sepolia = readJson<Deployment>(SEPOLIA_RECORD_PATH);
      const mainnet = readJson<MainnetRecord>(MAINNET_RECORD_PATH);
      const expected = renderPins(sepolia && sepoliaComplete(sepolia) ? pinsFromSepolia(sepolia) : null, mainnet?.completedAt ? pinsFromMainnet(mainnet) : null);
      expect(readFileSync(GENERATED_PINS_PATH, "utf8")).to.equal(expected, "run `npm run pins` in onchain/ after a deployment record changes");
    });

    it("turns the rehearsal's complete record into every pin the app reads", () => {
      const record = readJson<Deployment>(join(REHEARSAL_DIR, "base-sepolia.local.json"));
      if (!record) return; // no rehearsal on this checkout yet
      const pins = pinsFromSepolia(record);
      expect(pins).to.deep.equal(readJson(join(REHEARSAL_DIR, "pins.json")));
      const { blocks, v4Pool, rangePool, poolLaunchedAt, ...addresses } = pins;
      for (const [name, address] of Object.entries(addresses)) expect(address, name).to.match(/^0x[0-9a-f]{40}$/);
      expect(Object.values(blocks).every(Number.isInteger)).to.equal(true);
      expect(v4Pool!.assetIsCurrency0).to.equal(BigInt(pins.fund!) < BigInt(pins.dollar!));
      expect(rangePool!.router).to.equal(v4Pool!.router);
      expect(Date.parse(poolLaunchedAt!)).to.be.greaterThan(0);
      // An unfinished record pins nothing.
      expect(sepoliaComplete({ ...record, completedAt: undefined })).to.equal(false);
      expect(() => pinsFromSepolia({ ...record, completedAt: undefined })).to.throw(/not complete/);
    });

    it("writes the keeper's addresses into its wrangler config and keeps the comments", () => {
      const copy = join(mkdtempSync(join(tmpdir(), "keeper-")), "wrangler.keeper.jsonc");
      copyFileSync(KEEPER_CONFIG_PATH, copy);
      const before = readFileSync(copy, "utf8");
      const address = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
      writeKeeperVars({ ARBITRAGE_ADDRESS: address(1), DOLLAR_ADDRESS: address(2), V4_HOOK_ADDRESS: address(3), RANGE_ARBITRAGE_ADDRESS: address(4) }, copy);
      const after = readFileSync(copy, "utf8");
      expect(after).to.contain(`"V4_HOOK_ADDRESS": "${address(3)}"`);
      expect(after.split("\n").filter(line => line.trim().startsWith("//"))).to.deep.equal(before.split("\n").filter(line => line.trim().startsWith("//")));
    });
  });

  describe("a fresh deploy and a resumed one (deploy:sepolia --fresh)", () => {
    it("archives the existing record beside the deployments, keeping every byte, and never overwrites an archive", () => {
      const directory = mkdtempSync(join(tmpdir(), "grabit-archive-"));
      const path = join(directory, "base-sepolia.json");
      const first = JSON.stringify({ chainId: 84532, contracts: { GrabitSessionGuard: { address: "0x073148BB1b79CE641E2601ef055A09A5A63BC475" } } });
      writeFileSync(path, first);
      const at = new Date("2026-11-30T14:05:09.123Z");
      const archived = archiveRecord(path, at);
      expect(archived).to.equal(join(directory, "archive", "base-sepolia-2026-11-30T14-05-09Z.json"));
      expect(existsSync(path)).to.equal(false, "the way is clear for a new record");
      expect(readFileSync(archived, "utf8")).to.equal(first);
      // The same second again (a second --fresh): a second file, the first untouched.
      writeFileSync(path, "{}");
      expect(archiveRecord(path, at)).to.equal(join(directory, "archive", "base-sepolia-2026-11-30T14-05-09Z-2.json"));
      expect(readFileSync(archived, "utf8")).to.equal(first);
    });

    it("tells a record started from these contract sources from one started from others", () => {
      const now = contractsHash();
      expect(now).to.match(/^0x[0-9a-f]{64}$/);
      expect(contractsChangedSince({ commit: "0".repeat(40), contracts: now })).to.equal(false, "the record's own hash decides");
      expect(contractsChangedSince({ commit: "0".repeat(40), contracts: `0x${"1".repeat(64)}` })).to.equal(true);
      // A record without a hash (one from before this check): git decides; an unknown commit counts as changed.
      expect(contractsChangedSince({ commit: "0".repeat(40) })).to.equal(true);
      expect(contractsChangedSince({ commit: "unknown" })).to.equal(true);
      expect(contractsChangedSince(undefined)).to.equal(true);
      // The hash covers every source: one changed byte in a copy changes it.
      const copy = mkdtempSync(join(tmpdir(), "grabit-contracts-"));
      writeFileSync(join(copy, "A.sol"), "contract A {}");
      const before = contractsHash(copy);
      writeFileSync(join(copy, "A.sol"), "contract A { }");
      expect(contractsHash(copy)).to.not.equal(before);
    });

    it("the first stage recorded on 29 Nov 2026 is from older sources, so resuming it is refused in favour of --fresh", () => {
      const record = readJson<Deployment>(SEPOLIA_RECORD_PATH);
      if (!record || record.completedAt || record.source?.contracts) return; // superseded by a fresh, complete deploy
      expect(contractsChangedSince(record.source)).to.equal(true);
    });
  });

  it("encodes recorded constructor arguments in the types the ABI encoder takes", () => {
    const inputs = [{ type: "address[]", name: "feeds" }, { type: "uint256[]", name: "units" }, { type: "string", name: "description" }, { type: "uint256", name: "maxAge" }] as const;
    expect(typedArgs(inputs, [["0x01"], ["5", "6"], "MAG7", "87300"])).to.deep.equal([["0x01"], [5n, 6n], "MAG7", 87_300n]);
  });

  it("encodes the adapters' recorded strict flag, kept as text, as a boolean", () => {
    const inputs = [{ type: "address", name: "guard" }, { type: "uint8", name: "decimals" }, { type: "bool", name: "strict" }] as const;
    expect(typedArgs(inputs, ["0x01", "8", "false"])).to.deep.equal(["0x01", 8n, false]);
    expect(typedArgs(inputs, ["0x01", 8, true])).to.deep.equal(["0x01", 8n, true]);
    expect(typedArgs(inputs, ["0x01", "8", "true"])[2]).to.equal(true);
  });
});
