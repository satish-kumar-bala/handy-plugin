// HANDY usage of the person's own AI subscription: their Claude Code / Codex plan has a limit
// (Pro: a limit that resets every few hours). Handy's bots use the same limit, so Handy
//  - records every task it gives the AI tool (when, how long, finished or not),
//  - notices the AI tool's "limit reached" answer, remembers until when, and sends no work until then,
//  - shows the numbers in handy_status / `handy-plugin status`.
// Kept on this computer only (~/.handy/usage.json), last 30 days.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const FILE = () => path.join(process.env.HANDY_DIR || path.join(os.homedir(), ".handy"), "usage.json");
const DAY = 86400000;

export function load() {
  try { return JSON.parse(fs.readFileSync(FILE(), "utf8")); } catch { return { tasks: [], limitUntil: 0, limitText: "" }; }
}
function save(u) {
  u.tasks = u.tasks.filter((t) => t.at > Date.now() - 30 * DAY);
  fs.mkdirSync(path.dirname(FILE()), { recursive: true });
  fs.writeFileSync(FILE(), JSON.stringify(u));
}

export function record({ engine, startedAt, ok, limited = false }) {
  const u = load();
  u.tasks.push({ at: startedAt, ms: Date.now() - startedAt, engine, ok, ...(limited ? { limited: true } : {}) });
  save(u);
}

/**
 * Is this the AI tool saying its plan limit is used up? Returns the time it resets (ms), or 0 if not a limit message.
 * Claude Code says e.g. "Claude AI usage limit reached|1734567890" or "You've hit your limit · resets 5pm";
 * Codex says e.g. "You've hit your usage limit ... try again in 2 hours 10 minutes" / "at 3:05 PM".
 */
export function limitReset(text, now = Date.now()) {
  if (!/usage limit|limit reached|hit your (usage )?limit|rate limit|out of (usage|credits)|too many requests|\b429\b/i.test(text)) return 0;
  const epoch = text.match(/limit reached\|(\d{10,13})/i);
  if (epoch) { const n = Number(epoch[1]); return n < 1e12 ? n * 1000 : n; }
  const inMatch = text.match(/\bin\s+(?:(\d+)\s*(?:h|hrs?|hours?)\b)?\s*(?:(\d+)\s*(?:m|mins?|minutes?)\b)?/i);
  if (inMatch && (inMatch[1] || inMatch[2])) return now + ((Number(inMatch[1] || 0) * 60) + Number(inMatch[2] || 0)) * 60000;
  const at = text.match(/(?:resets?|at|after)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
  if (at) {
    let h = Number(at[1]);
    const ap = (at[3] || "").toLowerCase();
    if (ap === "pm" && h < 12) h += 12;
    if (ap === "am" && h === 12) h = 0;
    const d = new Date(now); d.setHours(h, Number(at[2] || 0), 0, 0);
    if (d.getTime() <= now) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  return now + 60 * 60000;   // a limit with no time given: try again in an hour
}

export function setLimit(until, text) { const u = load(); u.limitUntil = until; u.limitText = String(text).slice(0, 300); save(u); }
export function limitedUntil(now = Date.now()) { const u = load(); return u.limitUntil > now ? u.limitUntil : 0; }

const hhmm = (ms) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
export function untilText(ms) { return hhmm(ms); }

export function summary(now = Date.now()) {
  const u = load();
  const pick = (from) => u.tasks.filter((t) => t.at >= from);
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  const fmt = (ts) => `${ts.length} task${ts.length === 1 ? "" : "s"}, ${Math.round(ts.reduce((a, t) => a + t.ms, 0) / 60000)} min`;
  const lines = [`Handy's use of your AI tool: today ${fmt(pick(start.getTime()))}; last 7 days ${fmt(pick(now - 7 * DAY))}.`];
  if (u.limitUntil > now) lines.push(`Your AI tool's plan limit is used up until about ${hhmm(u.limitUntil)}; Handy sends it no work until then.`);
  return lines.join("\n");
}
