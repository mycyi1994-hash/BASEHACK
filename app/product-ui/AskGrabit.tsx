"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { gapsOf, signedGap, type PoolGap } from "@/lib/stocks/pool-gaps";
import { Icon } from "./Icons";
import { usePools } from "./PoolGaps";
import { fetchWhenDeployed, navApiDeployed } from "./deployedFetch";

// Ask Basegate: an AI guide at the top of every product screen, with what is happening now and the next
// questions and steps for that screen, and a chat in the bottom-right corner, opened from its button
// there or from a question in the guide, that offers the same questions. Answers come from
// POST /api/assistant, which reads the chain through the same read-only tools as the MCP server; each
// answer names the tools it read. The guide's line of figures is read from the public API, not the model.

type Turn = { role: "user" | "assistant"; content: string; tools?: string[] };

const TOOL_LABELS: Record<string, string> = {
  get_mag7_nav: "published NAV",
  verify_mag7_nav: "price verification",
  get_mag7_holdings: "holdings",
  quote_mag7_order: "fund and pool quotes",
  get_mag7_pools: "pools",
  get_mag7_market_activity: "market activity",
  get_mag7_calls: "covered calls",
  get_mag7_puts: "cash-secured puts",
  get_index: "user-created indexes",
  get_session_status: "US session",
};

type AskApi = { ask: (question: string) => void };
const AskContext = createContext<AskApi | null>(null);

/** Asks Ask Basegate a question from anywhere on a product screen, opening the conversation; null outside the shell. */
export function useAsk(): AskApi | null { return useContext(AskContext); }

/** Holds the conversation for the whole page, so the guide on any screen can start or continue it; `launcher` puts its button in the corner. */
export function AskProvider({ children, launcher = true }: { children: ReactNode; launcher?: boolean }) {
  const screen = useGuideScreen();
  const [open, setOpen] = useState(false);
  const launcherRef = useRef<HTMLButtonElement>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState<string | null>(null);
  const log = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const state = useRef({ turns, busy });
  state.current = { turns, busy };

  useEffect(() => { if (open) input.current?.focus(); }, [open]);
  // Escape closes the panel wherever focus is, even after a button inside it has gone away.
  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") { setOpen(false); window.setTimeout(() => launcherRef.current?.focus(), 0); } };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [open]);
  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight, behavior: "smooth" }); }, [turns, busy]);

  const ask = useCallback(async (question: string) => {
    const text = question.trim();
    setOpen(true);
    const { turns: before, busy: running } = state.current;
    if (!text || running) return;
    const next: Turn[] = [...before, { role: "user", content: text }];
    setTurns(next);
    setDraft("");
    setError(null);
    setBusy(true);
    let answer = "";
    const read: string[] = [];
    try {
      const response = await fetch("/api/assistant", {
        method: "POST", headers: { "Content-Type": "application/json", Accept: "application/x-ndjson" },
        body: JSON.stringify({ messages: next.slice(-12).map(({ role, content }) => ({ role, content })) }),
      });
      if (!response.ok || !response.body) {
        const body = await response.json().catch(() => ({})) as { error?: string; code?: string };
        const customerMessage = response.status === 429 || body.code === "too_long";
        throw new Error(customerMessage && body.error ? body.error : "Ask Basegate is unavailable right now. Please try again.");
      }
      // One event per line: a tool being read, a piece of the answer, the end or an error.
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      let finished = false;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        let end: number;
        while ((end = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, end).trim();
          buffer = buffer.slice(end + 1);
          if (!line) continue;
          const event = JSON.parse(line) as { type: string; name?: string; text?: string; answer?: string; toolsUsed?: string[]; message?: string };
          if (event.type === "tool" && event.name) {
            if (!read.includes(event.name)) read.push(event.name);
            setReading(TOOL_LABELS[event.name] ?? "market data");
          } else if (event.type === "delta" && event.text) {
            answer += event.text;
            setReading(null);
            setTurns([...next, { role: "assistant", content: answer, tools: read }]);
          } else if (event.type === "done") {
            finished = true;
            setTurns([...next, { role: "assistant", content: event.answer ?? answer, tools: event.toolsUsed ?? read }]);
          } else if (event.type === "error") {
            throw new Error(event.message || "The assistant is unavailable right now.");
          }
        }
      }
      if (!finished) throw new Error("The answer was cut off. Try again.");
    } catch (failure) {
      setError(failure instanceof Error && !(failure instanceof TypeError) ? failure.message : "Ask Basegate could not connect. Please try again.");
      if (!answer) { setTurns(before); setDraft(text); }
    } finally {
      setReading(null);
      setBusy(false);
    }
  }, []);

  return <AskContext.Provider value={{ ask: question => void ask(question) }}>
    {children}
    {open && <section className="grb-ask" role="dialog" aria-label="Ask Basegate">
      <header><div><strong><Icon name="spark" size={17} />Ask Basegate</strong><span>Prices, holdings and your next step</span></div>
        <div>{turns.length > 0 && <button type="button" className="grb-ask-reset" onClick={() => { setTurns([]); setError(null); input.current?.focus(); }}>New chat</button>}<button type="button" aria-label="Close Ask Basegate" onClick={() => { setOpen(false); window.setTimeout(() => launcherRef.current?.focus(), 0); }}><Icon name="close" size={18} /></button></div>
      </header>
      <div className="grb-ask-log" ref={log} aria-live="polite">
        {turns.length === 0 && <div className="grb-ask-intro"><p>Ask about MAG7&rsquo;s NAV, what a share holds, quotes at the fund and the pools, or how the record is checked.</p>
          <ul aria-label="Suggested questions">{GUIDE[screen].questions.map(question => <li key={question}><button type="button" onClick={() => void ask(question)}>{question}</button></li>)}</ul></div>}
        {turns.map((turn, index) => <div key={index} className={`grb-ask-turn is-${turn.role}`}>
          <p>{turn.content}</p>
          {turn.role === "assistant" && turn.tools && turn.tools.length > 0 && <small><Icon name="check" size={13} />Read from {turn.tools.map(tool => TOOL_LABELS[tool] ?? "market data").join(", ")}</small>}
        </div>)}
        {busy && turns[turns.length - 1]?.role !== "assistant" && <div className="grb-ask-turn is-assistant is-busy"><p>{reading ? `Reading the ${reading}…` : "Reading Base Sepolia…"}</p></div>}
        {error && <p className="grb-ask-error" role="alert">{error}</p>}
      </div>
      <form onSubmit={event => { event.preventDefault(); void ask(draft); }}>
        <label className="grb-sr-only" htmlFor="grb-ask-input">Your question</label>
        <textarea id="grb-ask-input" ref={input} rows={2} maxLength={1000} value={draft} placeholder="Ask about MAG7…" onChange={event => setDraft(event.target.value)}
          onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void ask(draft); } }} />
        <button type="submit" disabled={busy || !draft.trim()} aria-label="Send"><Icon name="send" size={18} /></button>
      </form>
      <p className="grb-ask-note">Demo dollars and MAG7 have no value. Answers are not investment advice and can be wrong; check figures on <Link prefetch={false} href="/products/mag7/transparency">Transparency</Link>.</p>
    </section>}
    {launcher && !open && <button ref={launcherRef} type="button" className="grb-ask-launcher" aria-haspopup="dialog" aria-label="Ask Basegate, AI chat" onClick={() => setOpen(true)}><Icon name="spark" size={18} /><span>Ask Basegate</span><small>AI</small></button>}
  </AskContext.Provider>;
}

type Screen = "markets" | "product" | "pools" | "borrow" | "portfolio" | "verify" | "other";

function screenOf(path: string): Screen {
  if (path === "/") return "markets";
  if (path === "/pools") return "pools";
  if (path === "/borrow") return "borrow";
  if (path === "/portfolio") return "portfolio";
  if (path === "/products/mag7/transparency") return "verify";
  if (path === "/products/mag7") return "product";
  return "other";
}

/** The screen the guide and the chat are on, from the path. */
function useGuideScreen(): Screen {
  return screenOf(usePathname() ?? "/");
}

/** For each screen: the questions the guide offers, and the one step it points to. */
const GUIDE: Record<Screen, { questions: string[]; action?: { label: string; href: string } }> = {
  markets: {
    questions: ["Which holdings move MAG7's NAV the most?", "What does one MAG7 share hold?", "Where would $500 buy the most MAG7 right now?"],
    action: { label: "Invest from your wallet", href: "/products/mag7#investment" },
  },
  product: {
    questions: ["Where would $500 buy the most MAG7 right now?", "Is the latest NAV verified?", "How much could I borrow against 10 MAG7?"],
    action: { label: "Provide liquidity in a pool", href: "/pools" },
  },
  pools: {
    questions: ["How do pool fees reach providers?", "What happens to a $1,000 deposit if the NAV moves 10%?", "How have the two pools done for providers?"],
    action: { label: "Add liquidity in one step", href: "/pools#provide" },
  },
  borrow: {
    questions: ["How much could I borrow against 10 MAG7?", "What happens to a loan if the NAV falls 20%?", "What interest do lenders receive here?"],
    action: { label: "Get MAG7 to post", href: "/products/mag7#investment" },
  },
  portfolio: {
    questions: ["What is inside one MAG7 share?", "How is my MAG7 valued?", "How do I get demo dollars for my wallet?"],
    action: { label: "Buy MAG7 from your wallet", href: "/products/mag7#investment" },
  },
  verify: {
    questions: ["How does my browser check the NAV?", "Is the latest NAV verified?", "What would a tampered record look like?"],
    action: { label: "See the developer checks", href: "/developers" },
  },
  other: {
    questions: ["What is MAG7?", "What is MAG7's NAV right now?", "How is the NAV checked?"],
    action: { label: "Go to the overview", href: "/" },
  },
};

type Facts = { navUsd: number | null; recordedAt: string | null; gaps: PoolGap[]; feesPercent: string | null; poolValue: number | null; v4Value: number | null };
type PoolsBody = { pools?: { id: string; valueMicros?: string; feeApr?: { growthWad?: string } | null }[] };

/**
 * The latest NAV record from the public API, every minute while the page is visible, and the pools
 * from the page's shared read of them, so the gaps here are the ones the gauge and the Markets card show.
 */
function useFacts(): Facts | null {
  const [record, setRecord] = useState<{ navUsd: number | null; recordedAt: string | null } | null>(null);
  const pools = usePools();
  useEffect(() => {
    let cancelled = false;
    const load = () => fetchWhenDeployed(navApiDeployed(), "/api/v1/mag7")
      .then(response => response.ok ? response.json() as Promise<{ nav?: { perShareUsd?: string; recordedAt?: string } }> : null)
      .then(nav => { if (!cancelled && nav) setRecord({ navUsd: nav.nav?.perShareUsd ? Number(nav.nav.perShareUsd) : null, recordedAt: nav.nav?.recordedAt ?? null }); })
      .catch(() => { /* The guide then shows its questions without the NAV. */ });
    void load();
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, 60_000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, []);
  if (!record && !pools) return null;
  const body = pools?.body as PoolsBody | null | undefined;
  const value = (id: string) => { const micros = body?.pools?.find(item => item.id === id)?.valueMicros; return micros ? Number(micros) / 1e6 : null; };
  return {
    navUsd: record?.navUsd ?? null, recordedAt: record?.recordedAt ?? null,
    gaps: pools ? gapsOf(pools.reads) : [],
    feesPercent: (() => { const wad = body?.pools?.find(item => item.id === "mag7-dusd")?.feeApr?.growthWad; return wad && /^[0-9]+$/.test(wad) ? (Number(wad) / 1e16).toFixed(2) : null; })(),
    poolValue: value("mag7-dusd"), v4Value: value("mag7-dusd-v4"),
  };
}

const POOL_WORDS: Record<PoolGap["id"], string> = { "mag7-dusd": "classic pool", "mag7-dusd-v4": "v4 pool", "mag7-dusd-range": "range pool" };

const dollars = (value: number, digits = 2) => `$${value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
function ago(iso: string, now: number) {
  const minutes = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (minutes < 60) return minutes === 0 ? "just now" : minutes === 1 ? "1 minute ago" : `${minutes} minutes ago`;
  return `${Math.floor(minutes / 60)}\u00a0h ${minutes % 60}\u00a0min ago`;
}
/** Past the hour the fund accepts a record, orders wait for the next one. */
const delayed = (iso: string | null | undefined, now: number) => Boolean(iso && now - Date.parse(iso) > 3_600_000);

/** What is happening now, in one line of figures for the screen. */
function insight(screen: Screen, facts: Facts | null, now: number): string {
  // Cut to four decimals, as the price is shown everywhere else.
  const late = delayed(facts?.recordedAt, now);
  const nav = facts?.navUsd != null ? `MAG7 NAV ${dollars(Math.floor(facts.navUsd * 10_000) / 10_000, 4)}${facts.recordedAt ? `, recorded ${ago(facts.recordedAt, now)} on Base Sepolia` : ""}${late ? ": delayed, so orders at the fund wait for the next record" : ""}.` : null;
  const pools = facts?.gaps.length ? `Against the NAV: ${facts.gaps.map(gap => `${POOL_WORDS[gap.id]} ${signedGap(gap.premiumPpm)}`).join(", ")}.` : null;
  switch (screen) {
    case "pools": return [
      facts?.feesPercent ? `Over the last 7 days the classic pool's fees added ${facts.feesPercent}% to each LP token (a past figure in demo dollars, not a forecast)${facts.poolValue !== null ? `, on ${dollars(facts.poolValue, 0)} in the pool` : ""}.` : null,
      facts?.v4Value != null ? `The v4 pool holds ${dollars(facts.v4Value, 0)} and is held at the NAV.` : null,
      "Add liquidity from demo dollars alone, in one step.",
    ].filter(Boolean).join(" ");
    case "borrow": return [nav, "Borrow up to half your MAG7's value in demo dollars, priced at the NAV recorded on Base Sepolia; past 65% a loan can be liquidated."].filter(Boolean).join(" ");
    case "portfolio": return "Everything here is on chain: connect your wallet to see the MAG7 in it on Base Sepolia, with any you posted as collateral or put in a pool.";
    case "verify": return [nav, "Every check below runs again in your browser, against Base Sepolia."].filter(Boolean).join(" ");
    default: return [nav, pools].filter(Boolean).join(" ") || "Ask about MAG7's NAV, what a share holds and where an order fills best.";
  }
}

/** The AI guide at the top of a product screen: the figures now, three questions to ask, and a next step. A question of one's own goes to the chat in the corner. */
export function AskGuide() {
  const context = useContext(AskContext);
  const screen = useGuideScreen();
  const facts = useFacts();
  const [now, setNow] = useState(0);
  useEffect(() => {
    const first = window.setTimeout(() => setNow(Date.now()), 0);
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => { window.clearTimeout(first); window.clearInterval(timer); };
  }, []);
  // On a phone the line is cut to three lines; "More" shows the rest when it is cut.
  const intro = useRef<HTMLParagraphElement>(null);
  const [cut, setCut] = useState(false);
  const [full, setFull] = useState(false);
  const text = now ? insight(screen, facts, now) : "Reading the latest record…";
  useEffect(() => {
    const measure = () => { const line = intro.current; if (line) setCut(line.scrollHeight > line.clientHeight + 1); };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [text, full]);
  if (!context) return null;
  const guide = GUIDE[screen];
  return <section className="grb-ask-guide" aria-labelledby="grb-ask-guide-title">
    <div className="grb-ask-guide-head">
      <span className="grb-ask-guide-mark" aria-hidden="true"><Icon name="spark" size={18} /></span>
      <div><h2 id="grb-ask-guide-title">Ask Basegate <small>AI</small></h2><p ref={intro} className={full ? "is-open" : undefined} aria-live="polite">{text}</p>
        {(cut || full) && <button type="button" className="grb-text-button grb-ask-guide-more" aria-expanded={full} onClick={() => setFull(value => !value)}>{full ? "Less" : "More"}</button>}</div>
    </div>
    <div className="grb-ask-guide-actions">
      {guide.questions.map(question => <button type="button" key={question} onClick={() => context.ask(question)}>{question}</button>)}
      {guide.action && <Link prefetch={false} className="grb-ask-guide-step" href={guide.action.href}>{guide.action.label}<Icon name="arrow" size={15} /></Link>}
    </div>
  </section>;
}
