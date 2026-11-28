/**
 * Draws the Farcaster mini app images from public/favicon.svg (the Grabit mark) with a headless
 * browser: public/miniapp/icon.png (1024 × 1024, opaque), splash.png (200 × 200) and embed.png
 * (1200 × 800, the 3:2 card a shared link shows). Run: node scripts/miniapp-images.mjs (needs Playwright).
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
let playwright;
try { playwright = require("playwright"); } catch { playwright = require(`${process.env.PLAYWRIGHT_PATH ?? "/node-tools/node_modules/playwright"}`); }
const mark = readFileSync(new URL("../public/favicon.svg", import.meta.url), "utf8").replace("<svg ", '<svg width="100%" height="100%" ');
const page = (width, height, body) => `<!doctype html><html><body style="margin:0;width:${width}px;height:${height}px;background:#f7f8fa;font-family:Inter,Arial,sans-serif;color:#20262f;overflow:hidden">${body}</body></html>`;
const square = (size) => page(size, size, `<div style="width:${size}px;height:${size}px">${mark}</div>`);
const card = page(1200, 800, `<div style="display:flex;flex-direction:column;justify-content:center;height:800px;padding:0 96px;box-sizing:border-box">
  <div style="width:140px;height:140px">${mark}</div>
  <div style="font-size:84px;font-weight:700;margin-top:40px;letter-spacing:-2px">Grabit</div>
  <div style="font-size:44px;margin-top:16px;line-height:1.25">MAG7: seven Coinbase tokenized stocks on Base, priced from their NAV feeds and checked in your browser.</div>
  <div style="font-size:30px;margin-top:36px;color:#5b6470">Demo on Base Sepolia · demo dollars, no real money</div></div>`);
const browser = await playwright.chromium.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome" });
for (const [name, width, height, html] of [["icon.png", 1024, 1024, square(1024)], ["splash.png", 200, 200, square(200)], ["embed.png", 1200, 800, card]]) {
  const tab = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  await tab.setContent(html);
  await tab.screenshot({ path: new URL(`../public/miniapp/${name}`, import.meta.url).pathname, omitBackground: false });
  await tab.close();
}
await browser.close();
