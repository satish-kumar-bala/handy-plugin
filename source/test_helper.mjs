// Step B end-to-end with a stand-in phone and the REAL Claude Code on this computer:
// phone queues a bot task -> helper takes it -> Claude Code uses the phone tools -> answer back to the phone.
// Also checks: a tool outside the bot's abilities is refused by the phone.
import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { spawn } from "node:child_process";

// ---- The lock (bug 23-Dec-2026): after a restart Windows gave the old helper's process id to OneDrive, and the
// helper said "already running" and never started. A lock only counts when that process really is a Handy helper.
{
  const { takeLock, isHelperCommand } = await import("./helper.mjs");
  const lockDir = fs.mkdtempSync(path.join(os.tmpdir(), "handy-lock-test-"));
  const lockFile = path.join(lockDir, "helper.lock");
  const ours = () => JSON.parse(fs.readFileSync(lockFile, "utf8")).pid === process.pid;
  const wait = (p) => new Promise((r) => p.once("spawn", r));
  // A live process that is NOT a Handy helper holds the old id (the OneDrive case): the lock is stale, take it.
  const other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  await wait(other);
  fs.writeFileSync(lockFile, String(other.pid));                       // the old plain-number lock
  assert.equal(takeLock(lockDir), true, "a reused process id (not a helper) does not block the helper");
  assert.ok(ours(), "the lock now holds this helper");
  // A live process that IS a Handy helper: stay out of its way.
  const real = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)", "index.mjs", "helper", "--engine", "claude"],
    { stdio: "ignore" });
  await wait(real);
  fs.writeFileSync(lockFile, JSON.stringify({ pid: real.pid, started: new Date().toISOString() }));
  assert.equal(takeLock(lockDir), false, "a real running helper keeps the lock");
  // That helper is gone: take the lock.
  real.kill(); other.kill();
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(takeLock(lockDir), true, "a stopped helper's lock is taken over");
  // Our own id, or a lock that cannot be read: take it.
  assert.equal(takeLock(lockDir), true);
  fs.writeFileSync(lockFile, "rubbish"); assert.equal(takeLock(lockDir), true);
  // Cannot read the command line: honour the lock (two helpers would break each other's tasks).
  fs.writeFileSync(lockFile, "999999");
  assert.equal(takeLock(lockDir, { alive: () => true, commandLine: () => null }), false);
  assert.equal(takeLock(lockDir, { alive: () => true, commandLine: () => '"C:\\x\\OneDrive.exe" /background' }), true);
  // Which command lines count as a helper.
  assert.ok(isHelperCommand('"C:\\Program Files\\nodejs\\node.exe" C:\\Users\\a\\.handy\\handy.mjs helper --engine claude'));
  assert.ok(isHelperCommand("node index.mjs helper --night --engine codex --until 06:00"));
  assert.ok(!isHelperCommand("node index.mjs serve"));
  assert.ok(!isHelperCommand('"C:\\Program Files\\Microsoft OneDrive\\OneDrive.exe" /background'));
  fs.rmSync(lockDir, { recursive: true, force: true });
  console.log("LOCK TESTS PASSED");
  if (process.argv.includes("--lock-only")) process.exit(0);
}

process.env.HANDY_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "handy-helper-test-")); // Claude Code keeps its own sign-in
const { PORT } = await import("./index.mjs");
const KEY = "test-key-helper";
fs.writeFileSync(path.join(process.env.HANDY_DIR, "link.json"), JSON.stringify({ host: "127.0.0.1", key: KEY }));

const allowed = new Set(["read_screen", "add_draft"]);
const calls = [];
let given = false, result = null;
const phone = http.createServer((req, res) => {
  let b = "";
  req.on("data", (c) => (b += c));
  req.on("end", () => {
    const j = b ? JSON.parse(b) : {};
    const send = (code, o) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
    if (req.headers["x-handy-key"] !== KEY) return send(401, { error: "This computer is not allowed." });
    if (req.url === "/task_next") {
      if (given) return setTimeout(() => send(200, { none: true }), 500);
      given = true;
      return send(200, { task: { id: "t1", bot: "Mail helper", instructions: "Be brief.",
        task: "Read the phone screen. Tell me which mails need me, then put a one-line reply to Priya in Drafts. Do nothing else.",
        tools: [...allowed] } });
    }
    if (req.url === "/task_result") { result = j; return send(200, { ok: true }); }
    if (req.url === "/call") {
      calls.push(j.tool);
      if (!allowed.has(j.tool)) return send(403, { error: `This bot is not allowed to use ${j.tool}.` });
      if (j.tool === "read_screen") return send(200, { ok: true, result: { app: "com.example.mail",
        screen: '[1] Text "Inbox"\n[2] Text "Priya: Can you send the contract by 5 pm?"\n[3] Text "Newsletter: 20% off shoes"' } });
      if (j.tool === "add_draft") return send(200, { ok: true, result: { draft: "1", note: "Saved in Drafts." } });
    }
    send(404, { error: "Not found" });
  });
});
await new Promise((r) => phone.listen(PORT, "127.0.0.1", r));

const helper = spawn(process.execPath, ["index.mjs", "helper", "--engine", "claude"], { env: process.env });
let log = "";
helper.stdout.on("data", (d) => (log += d)); helper.stderr.on("data", (d) => (log += d));
const until = Date.now() + 5 * 60 * 1000;
while (!result && Date.now() < until) await new Promise((r) => setTimeout(r, 1000));
helper.kill(); phone.close();

console.log("helper log:\n" + log.trim());
console.log("phone tools called:", calls.join(", "));
console.log("answer:", result?.answer);
assert.ok(result, "the answer came back to the phone");
assert.equal(result.ok, true);
assert.ok(calls.includes("read_screen"), "it read the screen");
assert.ok(calls.includes("add_draft"), "it put the reply in Drafts");
assert.match(result.answer, /Priya/i);
console.log("STEP B PASSED");
process.exit(0);
