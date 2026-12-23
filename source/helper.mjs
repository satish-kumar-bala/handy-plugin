// HANDY helper (step B): runs on the person's computer. It asks Handy on the phone for bot
// tasks (directly over Wi-Fi, never our cloud), gives each one to the person's OWN AI tool with the Handy phone
// tools attached, and sends the answer back to the phone. The AI tool's subscription does the thinking.
//
//   npx handy-plugin helper [--engine claude|codex]
//
// The AI tool gets ONLY the Handy phone tools (no shell, no files): Claude Code with --tools "" and only the
// handy MCP server; Codex in a read-only sandbox with only the handy MCP server added.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { waitUntilFine, careOn, setCare } from "./health.mjs";
import * as usage from "./usage.mjs";
import { linkLog } from "./transport.mjs";
import { findModels, safeModel, isBusy } from "./models.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// The plugin's own entry file: the source index.mjs, or the one-file build (handy.mjs) when installed as a plugin.
const INDEX = /handy\.mjs$/.test(process.argv[1] || "") ? path.resolve(process.argv[1]) : path.join(HERE, "index.mjs");
export const TASK_LIMIT_MS = 30 * 60 * 1000;

/** each bot's own setting decides sending. Paying, buying and deleting are never allowed. */
export function sendRules(send) {
  if (send === "one") return [
    `- The person read this exact message and tapped Send. Open that chat, type it exactly as written, send it,`,
    `  and check it shows in the chat as sent. Send nothing else. Never pay, buy or delete anything.`];
  if (send === "approved") return [
    `- The person chose "Approve for me" for this bot: send the messages and replies this task needs, without`,
    `  asking. Never pay, buy or delete anything. In your report, list every message you sent: to whom, in which`,
    `  app, and the exact text.`];
  return [
    `- The person chose "Ask me first": never send or post anything. Never pay, buy or delete anything.`,
    `  A reply meant for SOMEONE ELSE (a person, a chat, a mail) goes to the person with phone_add_draft (app, chat`,
    `  or person, text); they read it and tap Send themselves. Your own answer to the person is NOT a draft: it goes`,
    `  in your final report.`,
  ];
}

/** What the person's AI tool is told for each bot task. */
export function taskPrompt(t) {
  return [
    `You are working for the person as their Handy bot "${t.bot}", on their Android phone, through the phone tools`,
    `(read the screen, tap, type, open apps...). Work only through those tools.`,
    ``,
    `The phone is already connected and this task came from it: never ask the person for a code or to set anything up.`,
    `The phone tools (mcp__handy__...) can take a few seconds to appear after you start. If you do not see them yet,`,
    `look for them again (tool search) until they are there; do not answer before you have used them.`,
    ``,
    `Rules:`,
    ...sendRules(t.send),
    `- Read the screen before you act, and again after, to check it worked. Element ids change after each action.`,
    `- For a long chat, mailbox or list use phone_read_everything instead of scrolling step by step.`,
    `- To look something up online (prices, times, news, facts), use web search; say where the answer came from.`,
    `- If something needs the person (a sign-in, a choice, anything risky), stop and say so.`,
    `- When you finish, reply with a short report for the person: what you did, what needs them, replies written.`,
    `  It is shown on a phone: plain short lines, no tables and no markdown.`,
    ``,
    t.instructions ? `The bot's instructions from the person:\n${t.instructions}\n` : ``,
    `The task now:\n${t.task}`,
    ``,
    `Phone tools this bot may use: ${(t.tools || []).join(", ")}. Others will be refused.`,
  ].join("\n");
}

/** The command line for each AI tool. The prompt goes in on standard input, never on the command line. */
// Skill too: the Handy plugin's set-up guide tells a NEW user how to connect; in a bot job the phone is connected,
// and loading it made two jobs answer "connect your phone" while the tools were still starting (link logs 22-Dec).
// bots may look things up online (web search, reading a web page). Everything that touches the
// computer itself (files, commands) stays refused.
export const COMPUTER_TOOLS = "Bash,PowerShell,Edit,Write,Read,Glob,Grep,NotebookEdit,Task,Agent,Skill";
export const WEB_TOOLS = "WebSearch,WebFetch";

export function engineCommand(engine, mcpFile, outFile, model = "") {
  // The bot's chosen model. Only a plain model name is passed on.
  const pick = safeModel(model) ? model : "";
  if (engine === "codex") {
    // On Windows Codex is started through cmd.exe, which strips double quotes inside an argument: the args list
    // then reached Codex as plain text and it stopped ("expected a sequence", found in the 22-Dec Codex test).
    // TOML single-quoted strings survive cmd.exe and need no backslash escaping; each setting is kept whole.
    const lit = (v) => (v.includes("'") ? JSON.stringify(v) : `'${v}'`);
    const whole = (a) => (process.platform === "win32" ? `"${a}"` : a);
    return { cmd: "codex", args: ["exec", "--skip-git-repo-check", "--ephemeral", "-s", "read-only",
      "-c", whole(`mcp_servers.handy.command=${lit(process.execPath)}`),
      "-c", whole(`mcp_servers.handy.args=[${lit(INDEX)},'serve']`),
      // Only the phone tools are trusted (as Claude Code's --allowedTools mcp__handy): with approval "never" Codex
      // otherwise refused every phone tool ("MCP tool call requires approval", 22-Dec Codex test).
      "-c", whole(`mcp_servers.handy.default_tools_approval_mode='approve'`),
      "-c", whole(`approval_policy='never'`),
      // low thinking level for every model (faster, uses less of the plan).
      "-c", whole(`model_reasoning_effort='low'`), ...(pick ? ["-m", pick] : []), "-o", whole(outFile), "-"] };
  }
  // Only the phone tools. NOT `--tools ""`: in Claude Code that also switched off the phone tools, so a bot
  // job got no phone at all (found in the 22-Dec phone test). The computer's own tools are refused one by one.
  return { cmd: "claude", args: ["-p", "--mcp-config", mcpFile, "--strict-mcp-config",
    "--allowedTools", `mcp__handy,${WEB_TOOLS}`, "--disallowedTools", COMPUTER_TOOLS,
    "--output-format", "text", "--no-session-persistence", "--effort", "low", ...(pick ? ["--model", pick] : [])] };
}

/** One tiny real request, to check the AI tool can really work (its own "signed in" can be out of date). */
export function checkAiTool(engine) {
  return new Promise((resolve) => {
    const name = engine === "codex" ? "Codex" : "Claude Code";
    const args = engine === "codex" ? ["exec", "--skip-git-repo-check", "--ephemeral", "-s", "read-only", "-"]
      : ["-p", "--tools", "", "--no-session-persistence", "--output-format", "text"];
    let all = "";
    const p = spawn(engine === "codex" ? "codex" : "claude", args, { shell: process.platform === "win32", windowsHide: true });
    const t = setTimeout(() => p.kill(), 120000);
    p.stdout.on("data", (d) => (all += d)); p.stderr.on("data", (d) => (all += d));
    p.on("error", () => { clearTimeout(t); resolve({ ok: false, text: `${name} is not installed on this computer, or its command is not available.` }); });
    p.on("close", (code) => {
      clearTimeout(t);
      if (/not logged in|please run \/login|token has been revoked|failed to authenticate|401/i.test(all)) {
        return resolve({ ok: false, text: `${name} on this computer needs signing in again. Open a terminal and run `
          + `"${engine === "codex" ? "codex login" : "claude auth login"}" once.` });
      }
      const reset = usage.limitReset(all);
      if (reset) { usage.setLimit(reset, all); return resolve({ ok: true, text: `${name} works, but its plan limit is used up until about ${usage.untilText(reset)}.` }); }
      // The reply is the proof: "OK" back means it works, whatever the exit code (on Windows Claude Code can answer OK
      // and still exit non-zero; that false alarm blocked every job for 15 minutes, 22-Dec stress test).
      const works = code === 0 || /\bOK\b/.test(all);
      linkLog("ai-tool-reply", { code, works, said: all.trim().slice(-60) });
      resolve(works ? { ok: true, text: `${name} works.` } : { ok: false, text: `${name} did not answer (${all.trim().slice(-200)}).` });
    });
    p.stdin.end("Reply with exactly: OK");
  });
}

export function runEngine(engine, prompt, model = "") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "handy-task-"));
  const mcpFile = path.join(dir, "mcp.json"), outFile = path.join(dir, "last.txt");
  fs.writeFileSync(mcpFile, JSON.stringify({ mcpServers: { handy: { command: process.execPath, args: [INDEX, "serve"] } } }));
  const { cmd, args } = engineCommand(engine, mcpFile, outFile, model);
  return new Promise((resolve) => {
    let out = "", err = "";
    const p = spawn(cmd, args, { shell: process.platform === "win32", windowsHide: true });
    const timer = setTimeout(() => p.kill(), TASK_LIMIT_MS);
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", (e) => (err += String(e.message || e)));
    p.on("close", (code) => {
      clearTimeout(timer);
      let answer = out.trim();
      try { if (engine === "codex" && fs.existsSync(outFile)) answer = fs.readFileSync(outFile, "utf8").trim(); } catch {}
      fs.rmSync(dir, { recursive: true, force: true });
      const all = `${answer}\n${err}`;
      if (/not logged in|please run \/login|token has been revoked|failed to authenticate|401/i.test(all)) {
        return resolve({ ok: false, answer: `Your ${engine === "codex" ? "Codex" : "Claude Code"} is not signed in on the computer. `
          + `On the computer run "${engine === "codex" ? "codex login" : "claude"}" once and sign in, then try again.` });
      }
      const reset = (code !== 0 || !answer) ? usage.limitReset(all) : usage.limitReset(answer.length < 400 ? answer : "");
      if (reset) {
        usage.setLimit(reset, all.trim());
        return resolve({ ok: false, limited: true, answer: `Your ${engine === "codex" ? "Codex" : "Claude Code"} plan limit is used up `
          + `until about ${usage.untilText(reset)}. Handy will not send it work until then.` });
      }
      const ok = code === 0 && !!answer;
      if (!ok && isBusy(all)) return resolve({ ok: false, busy: true, answer: all.trim().slice(-300) });
      resolve({ ok, answer: answer || `Your AI tool stopped (${code}). ${err.trim().slice(-400)}` });
    });
    p.stdin.end(prompt);
  });
}

/** Keep the computer from going to sleep while a task runs (the screen may still turn off). Returns a stop function. */
export function keepAwake() {
  let child = null;
  try {
    if (process.platform === "win32") {
      child = spawn("powershell", ["-NoProfile", "-NonInteractive", "-Command",
        "Add-Type -Name P -Namespace H -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint f);';" +
        "[H.P]::SetThreadExecutionState(0x80000001) | Out-Null; Start-Sleep -Seconds 7200"], { windowsHide: true, stdio: "ignore" });
    } else if (process.platform === "darwin") {
      child = spawn("caffeinate", ["-i", "-w", String(process.pid)], { stdio: "ignore" });
    } else {
      child = spawn("systemd-inhibit", ["--what=sleep:idle", "--why=Handy task", "sleep", "7200"], { stdio: "ignore" });
    }
    child.on("error", () => {});
  } catch {}
  return () => { try { child?.kill(); } catch {} };
}

function clock(hhmm) {
  const [h, m] = String(hhmm).split(":").map(Number);
  const d = new Date(); d.setHours(h, m || 0, 0, 0);
  if (d < new Date()) d.setDate(d.getDate() + 1);
  return d.getTime();
}

/**
 * The helper loop. Normal: runs while the person is signed in to the computer. --night: started by the computer's
 * night wake-up; works while there are tasks, ends after 10 quiet minutes or at --until (default 06:00), and the
 * computer goes back to sleep by its own settings.
 */
/**
 * The command line of a running process, or null if it cannot be read (or the process is gone).
 * Windows: from the process list (Get-CimInstance); Linux: /proc; macOS: ps.
 */
export function commandLineOf(pid) {
  pid = Number(pid);
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    if (process.platform === "win32") {
      const out = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
        `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}"; if ($p) { $p.CommandLine }`],
        { encoding: "utf8", timeout: 20000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
      return out.trim() || null;
    }
    if (process.platform === "linux") return fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").join(" ").trim() || null;
    return execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8", timeout: 10000 }).trim() || null;
  } catch { return null; }
}

/** True when this command line is a Handy helper (the all-day one or the night run): handy.mjs / index.mjs helper. */
export function isHelperCommand(cmd) {
  return /(?:^|[\\/\s"'])(?:handy|index)\.mjs["']?\s+(?:[^\n]*\s)?helper(?:\s|"|'|$)/i.test(String(cmd || ""));
}

/**
 * One helper per computer: a lock file with the running helper's process id.
 * A process id alone is not proof (23-Dec-2026: after a restart Windows gave the old helper's id, 25372, to
 * OneDrive, and the helper never started again). So the lock is only honoured when that process is alive AND its
 * command line shows a Handy helper; otherwise the lock is stale and this helper takes it over. If the command
 * line cannot be read, the lock is honoured (two helpers at once would break each other's tasks).
 */
export function takeLock(dir, { alive = pidAlive, commandLine = commandLineOf, say = () => {} } = {}) {
  const f = path.join(dir, "helper.lock");
  try {
    const raw = fs.readFileSync(f, "utf8").trim();
    let pid;
    try { pid = Number(JSON.parse(raw)?.pid ?? raw); } catch { pid = parseInt(raw, 10); }
    if (pid && pid !== process.pid && alive(pid)) {
      const cmd = commandLine(pid);
      if (cmd === null || isHelperCommand(cmd)) return false;
      say(`The old lock pointed at process ${pid}, which is not a Handy helper now; taking over.`);
    }
  } catch { /* no lock yet */ }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(f, JSON.stringify({ pid: process.pid, started: new Date().toISOString() }));
  return true;
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e?.code === "EPERM"; }
}

export async function helper(argv, { phoneRequest, loadLink, saveLink, runTask = runEngine, health = waitUntilFine,
  say = console.log, once = false, pausedFile = path.join(process.env.HANDY_DIR || path.join(os.homedir(), ".handy"), "paused") } = {}) {
  const arg = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
  // Every line with its time, so a slow step shows in helper.log (a 4-minute start could not be explained, 22-Dec).
  if (!once) { const plain = say; say = (m) => plain(`${new Date().toLocaleTimeString("en-GB")} ${m}`); }
  // One helper at a time: a night run that finds the all-day helper running does nothing (found 22-Dec).
  if (!once && !takeLock(path.dirname(pausedFile), { say })) { say("A Handy helper is already running on this computer."); return; }
  let link = loadLink();
  if (!link && argv.includes("--night")) { say("No phone connected; nothing to do tonight."); return; }
  if (!link) say("No phone connected yet. Waiting - run: npx handy-plugin connect");
  while (!link) { await new Promise((r) => setTimeout(r, 60000)); link = loadLink(); }
  const engine = arg("--engine", link.engine || "claude");
  if (!["claude", "codex"].includes(engine)) throw new Error("--engine must be claude or codex");
  if (engine !== link.engine) saveLink({ ...link, engine });
  const night = argv.includes("--night");
  const until = night ? clock(arg("--until", "06:00")) : Infinity;
  let lastWork = Date.now(), quiet = 0, checkedAt = 0, problem = "", models = null;
  // Which models this computer's AI tool has, for the phone's Light / Medium / Strongest choice.
  const lookForModels = (force = false) => findModels(engine, { force }).then((m) => { models = m; }, () => {});
  if (!once) lookForModels();
  // While resting (too hot, battery low), tell the phone why, so it does not just say "not answering".
  const tellResting = async (why) => {
    try { await phoneRequest("/task_next", { wait: 1, resting: why, pc: os.hostname(), engine }, 20000); } catch { /* phone away */ }
  };
  say(`Handy helper: ${night ? "night run" : "waiting for bot tasks from your phone"}. Your AI tool: ${engine === "codex" ? "Codex" : "Claude Code"}.`);
  for (;;) {
    if (Date.now() > until || (night && Date.now() - lastWork > 10 * 60000)) { say("Night run finished."); return; }
    const fine = careOn() ? await health({ say, onRest: tellResting }) : { ok: true };
    if (!fine.ok) { say(`Still not fine (${fine.reason}); trying again later.`); continue; }
    let next;
    try {
      // Tell the phone who is here and whether the AI tool can work, so the phone can say so in plain words.
      // The AI tool check runs ALONGSIDE: the phone hears "this computer is here" at once, never after a slow check.
      if (!checkedAt || (problem && Date.now() - checkedAt > 900000)) {
        checkedAt = Date.now();
        const t0 = Date.now();
        checkAiTool(engine).then((c) => { problem = c.ok ? "" : c.text; linkLog("ai-tool-check", { ok: c.ok, s: Math.round((Date.now() - t0) / 1000) }); },
          () => {});
      }
      // Short asks (50 s): the phone's link often reconnects during a job, and a lost ask used to leave the phone
      // thinking no computer was there for 4.5 minutes (stress test 22-Dec). The phone answers at once when a task comes.
      next = await phoneRequest("/task_next", { wait: 50, pc: os.hostname(), engine, problem,
        limitUntil: usage.limitedUntil() || 0, models }, 65000);
      if (next?.checkModels) lookForModels(true);   // the person pressed "Check again" on the phone
      quiet = 0;
      if (typeof next?.care === "boolean" && next.care !== careOn()) {
        setCare(next.care); say(`Look after my computer: ${next.care ? "on" : "off"} (set on the phone).`);
      }
    } catch (e) {
      // A reconnect gives this computer a new key: keep waiting and pick it up, never quit (found 22-Dec).
      if (/not allowed/.test(String(e.message))) {
        if (once) throw e;
        if (++quiet === 1) say("This computer is not allowed on the phone any more. Waiting for it to be connected again.");
        await new Promise((r) => setTimeout(r, 60000));
        continue;
      }
      if (/reconnected/.test(String(e.message))) { continue; }   // ask again at once, nothing to tell
      if (++quiet === 1) say(`${e.message} Retrying...`);
      await new Promise((r) => setTimeout(r, Math.min(20000, 2000 * quiet)));
      continue;
    }
    if (!next?.task) { if (once) return; continue; }
    const t = next.task;
    lastWork = Date.now();
    const limited = usage.limitedUntil();
    if (limited) {   // the AI tool's plan limit is used up: answer at once instead of trying
      say(`Task from "${t.bot}" not started: AI plan limit used up until ${usage.untilText(limited)}.`);
      try { await phoneRequest("/task_result", { id: t.id, ok: false, answer: `Your AI tool's plan limit is used up until about `
        + `${usage.untilText(limited)}. Try again after that.` }, 60000); } catch {}
      if (once) return;
      continue;
    }
    const startedAt = Date.now();
    say(`Task from "${t.bot}"${t.model ? ` on ${t.model}` : ""}: ${t.task.slice(0, 80)}`);
    const awake = keepAwake();
    let r;
    try {
      for (let round = 0; ; round++) {
        try { fs.unlinkSync(pausedFile); } catch {}
        const resume = round === 0 ? "" : "This task was paused because the computer needed to cool down. Some steps may "
          + "already be done: read the screen and check Drafts first, and do not repeat anything.\n\n";
        r = await runTask(engine, resume + taskPrompt(t), t.model || "");
        // Anthropic or OpenAI too busy (not the plan limit): wait a minute and try once more.
        if (r?.busy) {
          say("  the AI is busy right now; trying again in 1 minute");
          await new Promise((res) => setTimeout(res, once ? 10 : 60000));
          r = await runTask(engine, resume + taskPrompt(t), t.model || "");
          if (r?.busy) r = { ok: false, answer: `${engine === "codex" ? "Codex" : "Claude"} is very busy right now and did not answer, `
            + "even after waiting a minute. Nothing was done. Please try again in a few minutes." };
        }
        if (!fs.existsSync(pausedFile) || round >= 3) break;
        say(`  paused (${fs.readFileSync(pausedFile, "utf8")}); starting it again once the computer is fine`);
        for (;;) { if (!careOn()) break; const f = await health({ say, onRest: tellResting }); if (f.ok) break; }
      }
    } finally { awake(); try { fs.unlinkSync(pausedFile); } catch {} }
    try { usage.record({ engine, startedAt, ok: !!r?.ok, limited: !!r?.limited }); } catch {}
    lastWork = Date.now();
    say(r.ok ? "  done" : "  did not finish");
    try { await phoneRequest("/task_result", { id: t.id, ok: r.ok, answer: r.answer.slice(0, 20000) }, 60000); }
    catch (e) { say("  could not send the answer back: " + e.message); }
    if (once) return;
  }
}
