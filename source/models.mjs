// HANDY - which models the person's own AI tool really has.
//
// People have different versions of Claude Code and Codex, so Handy never assumes a model list: it asks the tool on
// THIS computer and tells the phone. The phone lets the person pick which model is Light, Medium and Strongest, and
// each bot picks Default, Light, Medium or Strongest.
//
//   Claude Code has no "list models" command. Its short names (haiku, sonnet, opus) always mean the newest model of
//   that family that this version supports, so we try each once with a tiny request and keep the model that answered.
//   Checked again only when the Claude Code version changes (or after 7 days).
//   Codex lists its own models: `codex debug models`, with OpenAI's own descriptions.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { linkLog } from "./transport.mjs";

const DIR = () => process.env.HANDY_DIR || path.join(os.homedir(), ".handy");
const CACHE = () => path.join(DIR(), "models.json");
const WEEK = 7 * 24 * 3600 * 1000;

/** A model name we pass on the command line. Anything else is refused (the command runs through a shell on Windows). */
export const safeModel = (m) => typeof m === "string" && /^[A-Za-z0-9][A-Za-z0-9._:\-]{0,79}$/.test(m);

/** Our own words for the three Claude families: what a person can expect, never a promise about quality. */
const CLAUDE_FAMILIES = [
  { alias: "haiku", level: "light", note: "Quickest. Uses the least of your plan." },
  { alias: "sonnet", level: "medium", note: "Good for most jobs." },
  { alias: "opus", level: "strongest", note: "Best for hard jobs. Slower, and uses the most of your plan." },
];
/** Older or other Claude models a person may want. Each is tried
 * once per Claude Code version; only the ones that really answer on this computer are listed. The short names above
 * still cover any newer model this list does not know yet. */
const CLAUDE_MORE = ["claude-opus-5-6", "claude-opus-5-5", "claude-opus-4-8", "claude-opus-4-7", "claude-sonnet-5-6",
  "claude-sonnet-5", "claude-sonnet-4-6", "claude-haiku-5-5", "claude-haiku-4-5", "claude-fable-5-2"];
const familyNote = (id) => CLAUDE_FAMILIES.find((f) => id.includes(`-${f.alias}-`))?.note
  || (id.includes("-fable-") ? "Anthropic's most capable model. Uses the most of your plan." : "");

/** Codex: the first of these that this computer's Codex lists is suggested for each level; the person can change it. */
const CODEX_SUGGEST = {
  light: ["gpt-6-luna", "gpt-5.6-luna"],
  medium: ["gpt-6.2-sol", "gpt-6.1-sol", "gpt-6-sol"],
  strongest: ["gpt-6.3-astra", "gpt-6.2-astra", "gpt-6-astra"],
};

/** "claude-opus-5-6" -> "Opus 5.6". */
export function claudeLabel(id) {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d+))?/.exec(id || "");
  if (!m) return id;
  return `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? "." + m[3] : ""}`;
}

function run(cmd, args, input, ms = 120000) {
  return new Promise((resolve) => {
    let out = "", err = "";
    let p;
    try { p = spawn(cmd, args, { shell: process.platform === "win32", windowsHide: true }); }
    catch (e) { return resolve({ code: -1, out: "", err: String(e) }); }
    const t = setTimeout(() => p.kill(), ms);
    p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (err += d));
    p.on("error", (e) => { clearTimeout(t); resolve({ code: -1, out, err: err + String(e.message || e) }); });
    p.on("close", (code) => { clearTimeout(t); resolve({ code, out, err }); });
    p.stdin.end(input ?? "");
  });
}

export async function toolVersion(engine) {
  const r = await run(engine === "codex" ? "codex" : "claude", ["--version"], "", 30000);
  return (r.out.trim().split(/\s+/).find((w) => /^\d+\.\d+/.test(w)) || "").trim();
}

/** Which model answers a Claude Code request with this --model (null = the default). "" when it does not work. */
async function claudeAnswers(alias) {
  const args = ["-p", "--tools", "", "--no-session-persistence", "--output-format", "json"];
  if (alias) args.push("--model", alias);
  const r = await run("claude", args, "Reply with exactly: OK");
  try {
    const j = JSON.parse(r.out);
    if (j.is_error) return { id: "", why: String(j.result || "").slice(0, 160) };
    return { id: Object.keys(j.modelUsage || {})[0] || "" };
  } catch { return { id: "", why: (r.err || r.out).trim().slice(-160) }; }
}

async function findClaude() {
  const [def, ...fams] = await Promise.all([claudeAnswers(null), ...CLAUDE_FAMILIES.map((f) => claudeAnswers(f.alias))]);
  const more = await Promise.all(CLAUDE_MORE.map((id) => claudeAnswers(id).then((r) => ({ want: id, ...r }))));
  const models = [], suggest = {};
  CLAUDE_FAMILIES.forEach((f, i) => {
    const id = fams[i].id;
    if (!id) { linkLog("models-missing", { alias: f.alias, why: fams[i].why || "" }); return; }
    if (!models.some((m) => m.id === id)) models.push({ id, name: claudeLabel(id), note: f.note });
    suggest[f.level] = id;
  });
  for (const r of more) {
    if (!r.id) { linkLog("models-missing", { id: r.want, why: r.why || "" }); continue; }
    if (!models.some((m) => m.id === r.id)) models.push({ id: r.id, name: claudeLabel(r.id), note: familyNote(r.id) });
  }
  // Newest first within each family: Opus, Sonnet, Haiku, then the rest.
  const rank = (id) => ["opus", "sonnet", "haiku"].findIndex((f) => id.includes(`-${f}-`));
  models.sort((a, b) => (rank(a.id) < 0 ? 9 : rank(a.id)) - (rank(b.id) < 0 ? 9 : rank(b.id)) || b.id.localeCompare(a.id));
  return { models, suggest, def: def.id ? claudeLabel(def.id) : "" };
}

async function findCodex() {
  const r = await run("codex", ["debug", "models"], "", 60000);
  let list = [];
  try { list = JSON.parse(r.out).models || []; } catch { linkLog("models-missing", { engine: "codex", why: r.err.slice(-160) }); }
  const models = list.filter((m) => m.visibility === "list" && safeModel(m.slug))
    .map((m) => ({ id: m.slug, name: m.display_name || m.slug, note: m.description || "" }));
  const suggest = {};
  for (const [level, wanted] of Object.entries(CODEX_SUGGEST)) {
    const hit = wanted.find((w) => models.some((m) => m.id === w));
    if (hit) suggest[level] = hit;
  }
  let def = "";
  try {
    const cfg = fs.readFileSync(path.join(os.homedir(), ".codex", "config.toml"), "utf8");
    const id = /^\s*model\s*=\s*"([^"]+)"/m.exec(cfg)?.[1];
    def = models.find((m) => m.id === id)?.name || id || "";
  } catch {}
  if (!def && models[0]) def = models[0].name;
  return { models, suggest, def };
}

/** The models this computer's AI tool has. Cached per tool version; `force` checks again. */
export async function findModels(engine, { force = false } = {}) {
  const version = await toolVersion(engine);
  try {
    const c = JSON.parse(fs.readFileSync(CACHE(), "utf8"));
    if (!force && c.engine === engine && c.version === version && Date.now() - c.at < WEEK && c.models?.length) return c;
  } catch {}
  const found = engine === "codex" ? await findCodex() : await findClaude();
  const result = { engine, version, at: Date.now(), ...found };
  if (found.models.length) {
    try { fs.mkdirSync(DIR(), { recursive: true }); fs.writeFileSync(CACHE(), JSON.stringify(result, null, 1)); } catch {}
  }
  linkLog("models-found", { engine, version, n: found.models.length, def: found.def });
  return result;
}

/** Anthropic or OpenAI was too busy to answer (not the person's plan limit). */
export const isBusy = (text) => /overloaded|\b529\b|server(s)? (is |are )?(busy|at capacity)|temporarily unavailable/i.test(text || "");
