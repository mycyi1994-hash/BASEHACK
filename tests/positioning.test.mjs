// One sentence everywhere (lib/positioning.ts): the home page, the page title and description, /start,
// the README's first lines, llms.txt, the mini app manifest, the submission form and the demo script
// all introduce the project with the same line and the same explanation.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { MINIAPP_COPY } from "../lib/miniapp.ts";
import { plain, POSITIONING } from "../lib/positioning.ts";

const file = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const flat = (text) => text.replace(/\s+/g, " ");
const LINE = POSITIONING.line;
const EXPLANATION = POSITIONING.explanation.map(plain);
/** A Markdown section's body, without HTML comments. */
const section = (text, title) => { const start = text.indexOf(title); assert.ok(start >= 0, title); const end = text.indexOf("\n## ", start + title.length); return text.slice(start + title.length, end < 0 ? undefined : end).replace(/<!--[\s\S]*?-->/g, ""); };
const words = (text) => text.split(/\s+/).filter(word => /[\p{L}\p{N}]/u.test(word)).length;

test("the line is one sentence, and the title and description are built from it", () => {
  assert.equal(LINE, "Programmable stock markets on Base, built to stay correct when the oracle sleeps.");
  assert.equal(POSITIONING.explanation.length, 3);
  for (const sentence of POSITIONING.explanation) assert.match(sentence, /^[A-Z][^.]*\.$/, "one sentence each");
  assert.ok(POSITIONING.description.startsWith(LINE));
  assert.match(POSITIONING.description, /Demo funds have no value\.$/);
  assert.match(POSITIONING.title, /^Basegate — Programmable stock markets on Base$/);
  // What the explanation must say: the gap, the four primitives, and that the products demonstrate them.
  assert.match(POSITIONING.explanation[0], /update only during US market hours and hold their last value[^.]*pools trade around the clock/);
  assert.match(POSITIONING.explanation[1], /the US session computed on chain, a basket NAV feed with no owner, Uniswap v4 pools[^.]*, and options that settle on the first in-session price after expiry/);
  assert.match(POSITIONING.explanation[2], /^MAG7, lending, the options desks and the index builder are demonstrations of those primitives, on Base Sepolia with demo funds that have no value\.$/);
});

test("the README opens with the line and the explanation, before anything else", () => {
  const readme = file("README.md");
  assert.match(readme, /^# Basegate: programmable stock markets on Base\n/);
  const top = flat(readme.slice(0, readme.indexOf("## Why it matters on Base")));
  assert.ok(top.includes(`**${LINE}**`), "the line, in bold");
  assert.ok(top.includes(EXPLANATION.join(" ")), "the three sentences, in order");
  // The primitives come before the demonstrations, in a table that names both.
  const why = section(readme, "## Why it matters on Base");
  assert.match(why, /\| Primitive \| What it does while the feeds are frozen \| Demonstrated by \|/);
  for (const name of ["Session Guard (`GrabitSessionGuard`)", "Basket NAV feed (`GrabitFeedNav`)", "Weekend-aware pools", "Session-settled options", "Publisher gates", "Index factory (`GrabitIndexFactory`)"]) assert.ok(why.includes(`| ${name}`), name);
  assert.ok(readme.indexOf("## Why it matters on Base") < readme.indexOf("## Where this code comes from"));
});

test("llms.txt opens with the line and the explanation", () => {
  const llms = file("public/llms.txt");
  assert.match(llms, /^# Basegate — programmable stock markets on Base\n\n> /);
  const quote = llms.split("\n")[2];
  assert.equal(quote, `> ${LINE} ${EXPLANATION.join(" ")}`);
  for (const href of ["/weekend", "/primitives", "/start"]) assert.ok(llms.includes(`](${href})`), href);
});

test("the mini app manifest says the same in its limits, and still says what a listing must", () => {
  assert.ok(MINIAPP_COPY.description.length <= 170, `${MINIAPP_COPY.description.length} characters`);
  assert.ok(MINIAPP_COPY.description.startsWith("Programmable stock markets on Base, built for when the NAV feeds freeze."));
  assert.match(MINIAPP_COPY.description, /holds none\. Demo funds, no value\. Not for U\.S\. persons\.$/);
  assert.equal(MINIAPP_COPY.subtitle, "Programmable stock markets");
  assert.ok(LINE.toLowerCase().includes(MINIAPP_COPY.tagline.toLowerCase().replace(/^correct/, "stay correct")), "the tagline is the line's end");
  assert.ok(MINIAPP_COPY.tagline.length <= 30 && MINIAPP_COPY.subtitle.length <= 30 && MINIAPP_COPY.ogTitle.length <= 30 && MINIAPP_COPY.ogDescription.length <= 100);
});

test("the submission form's one-liner and both descriptions start with the line and keep their word limits", () => {
  const form = file("docs/submission/FORM.md");
  const stem = LINE.replace(/\.$/, "");
  assert.ok(flat(section(form, "## One-liner")).trim().startsWith(`${stem}:`), "the one-liner is the line, then what it is made of");
  const short = section(form, "## Description (≤ 150 words)");
  const long = section(form, "## Description (≤ 300 words)");
  for (const [name, body, limit] of [["150", short, 150], ["300", long, 300]]) {
    assert.ok(flat(body).trim().startsWith(LINE), `${name}: starts with the line`);
    assert.ok(words(body) <= limit, `${name}: ${words(body)} words`);
    assert.match(flat(body), /demonstrat(e|ions of) those primitives/, `${name}: the products are demonstrations`);
    assert.match(flat(body), /demo funds that have no value/, name);
    assert.match(flat(body), /(No|Closed to) US users/, name);
  }
  assert.ok(flat(short).includes(EXPLANATION[0]), "the short description states the gap in the same words");
});

test("the demo script opens on the home page with the line, in the film and in the 60-second cut", () => {
  const script = file("docs/submission/DEMO_SCRIPT.md");
  assert.ok(flat(script).includes(`**"${LINE}"**`), "the opening ten seconds quote the line");
  const rows = script.split("\n").filter(row => row.startsWith("| 0:00"));
  assert.equal(rows.length, 2);
  const spoken = LINE.replace(/^Programmable/, "programmable").replace(/\.$/, "");
  assert.match(rows[0], /^\| 0:00–0:10 \| Home, `\/`/);
  assert.ok(rows[0].includes(`Basegate is ${spoken}.`), "the long film says the line");
  assert.match(rows[1], /^\| 0:00–0:08 \| Home, `\/`/);
  assert.match(rows[1], /Basegate is programmable stock markets built to stay correct when the oracle sleeps\./);
});

// The figures themselves are tied to their fixture files in tests/weekend-record.test.mjs.
test("the README and the submission documents quote the same recorded figures as the story page", () => {
  const readme = flat(file("README.md"));
  assert.match(readme, /between 15:17 and 19:27 UTC; on Saturday morning NVDAc's deepest pool traded 0\.90% below its feed, and by Sunday afternoon 1\.30% above it, a 2\.22% move the feed never showed/);
  const form = flat(file("docs/submission/FORM.md"));
  assert.match(form, /NVDAc's pool 0\.90% below its frozen feed on Saturday and 1\.30% above it on Sunday/);
  const script = file("docs/submission/DEMO_SCRIPT.md");
  assert.match(script, /Saturday, NVDAc's pool is 0\.90% below its feed\. Sunday, 1\.30% above\./);
});
