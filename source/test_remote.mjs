// Any-network test through the LIVE meeting point: a stand-in phone that speaks the app's protocol
// (lib/phone_link.dart: role=phone, parts both ways) and the real plugin with the direct Wi-Fi route switched off.
// Covers: join by code + Allow, a tool call, a big screenshot back (parts), a big draft out (parts),
// a refused tool, one helper task end to end, phone gone -> clear message. Plus the computer-care rules.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.HANDY_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "handy-remote-test-"));
process.env.HANDY_NO_DIRECT = "1";
const { LINK_URL, toParts, joinParts } = await import("./transport.mjs");
const { restReason, waitUntilFine } = await import("./health.mjs");
const ok = (m) => console.log("ok  ", m);

// ---- computer care rules (no network) ----
assert.equal(restReason({ tempC: 84, onBattery: false, batteryPct: 100, macSpeed: null }), null);
assert.match(restReason({ tempC: 96, onBattery: false, batteryPct: 100, macSpeed: null }), /hot \(96/);
assert.match(restReason({ tempC: 91, onBattery: false, batteryPct: 100, macSpeed: null }, true), /hot/, "while resting, 91 is still too warm");
assert.equal(restReason({ tempC: 85, onBattery: false, batteryPct: 100, macSpeed: null }, true), null, "cooled to 85 -> carry on");
assert.equal(restReason({ tempC: 89, onBattery: false, batteryPct: 100, macSpeed: null }, true), null, "a PC that idles at 89 carries on");
assert.match(restReason({ tempC: null, onBattery: true, batteryPct: 25, macSpeed: null }), /battery at 25/);
assert.equal(restReason({ tempC: null, onBattery: false, batteryPct: 10, macSpeed: null }), null, "plugged in: battery level does not matter");
assert.match(restReason({ tempC: null, onBattery: null, batteryPct: null, macSpeed: 70 }), /slowing/);
const temps = [97, 93, 89, 84];
const said = [];
const w = await waitUntilFine({ read: async () => ({ tempC: temps.shift(), onBattery: false, batteryPct: 100, macSpeed: null }),
  sleep: async () => {}, say: (m) => said.push(m) });
assert.equal(w.ok, true); assert.match(said[0], /Pausing/); assert.match(said[1], /Carrying on/);
const never = await waitUntilFine({ read: async () => ({ tempC: 99, onBattery: false, batteryPct: 100, macSpeed: null }),
  sleep: async () => {}, L: { hotC: 95, coolC: 85, lowBattery: 30, okBattery: 40, macSpeedHot: 80, checkEveryMs: 1, longestPauseMs: 5 } });
assert.equal(never.ok, false);
ok("computer care: pauses when hot / low battery, carries on only once cool (85°C), gives up after the longest pause");

const store = new Map(), big = { id: "x", data: "é\"".repeat(30000) };
const parts = toParts("x", big);
assert.ok(parts.length > 1 && parts.every((p) => JSON.stringify(p).length < 32000));
let whole = null; for (const p of parts) whole = joinParts(store, "k", p) || whole;
assert.deepEqual(whole, big);
ok(`parts: a ${JSON.stringify(big).length}-character message in ${parts.length} parts, each under 32 KB, joined back`);

// ---- AI plan limit ----
const U = await import("./usage.mjs");
const base = new Date(2026, 11, 22, 10, 0, 0).getTime();
assert.equal(U.limitReset("All done, 3 drafts made.", base), 0);
assert.equal(U.limitReset("Claude AI usage limit reached|1797900000", base), 1797900000000);
assert.equal(U.limitReset("You've hit your usage limit. Try again in 2 hours 10 minutes.", base), base + 130 * 60000);
assert.equal(new Date(U.limitReset("You've hit your limit · resets 5pm (Asia/Calcutta)", base)).getHours(), 17);
assert.equal(new Date(U.limitReset("You've hit your limit · resets 9am", base)).getDate(), 23, "9am already passed -> tomorrow");
assert.equal(U.limitReset("Rate limit reached", base), base + 60 * 60000);
ok("AI plan limit: Claude Code and Codex 'limit reached' answers understood, with their reset time");

// ---- stand-in phone on the live meeting point ----
const rnd = (n) => crypto.randomBytes(n).toString("base64url");
const LINK = rnd(18), SECRET = rnd(32), KEY = "k-" + rnd(16);
const allowed = new Set(["read_screen", "screenshot", "add_draft"]);
const seen = { calls: [], draft: null };
let taskGiven = false, taskResult = null;
const phone = await new Promise((res, rej) => {
  const w = new WebSocket(`${LINK_URL}?role=phone&link=${LINK}&s=${SECRET}`);
  w.onopen = () => res(w); w.onerror = () => rej(new Error("phone could not connect"));
});
const inParts = new Map();
function phoneSend(to, msg) {
  const text = JSON.stringify(msg);
  if (text.length <= 12000) return phone.send(JSON.stringify({ to, msg }));
  const n = Math.ceil(text.length / 12000);
  for (let i = 0; i < n; i++) phone.send(JSON.stringify({ to, msg: { id: msg.id, part: i, of: n, data: text.slice(i * 12000, (i + 1) * 12000) } }));
}
async function route(p, b, key) {
  if (p === "/hello") return [200, { key: KEY, link: LINK }];
  if (key !== KEY) return [401, { error: "This computer is not allowed." }];
  if (p === "/status") return [200, { ok: true }];
  if (p === "/call") {
    seen.calls.push(b.tool);
    if (!allowed.has(b.tool)) return [403, { error: `This bot is not allowed to use ${b.tool}.` }];
    if (b.tool === "read_screen") return [200, { ok: true, result: { app: "com.example.mail", screen: '[1] Text "Priya: contract by 5 pm?"' } }];
    if (b.tool === "screenshot") return [200, { ok: true, result: { png_base64: Buffer.alloc(300000, 7).toString("base64") } }];
    if (b.tool === "add_draft") { seen.draft = b.args.text; return [200, { ok: true, result: { draft: "1" } }]; }
  }
  if (p === "/task_next") {
    if (taskGiven) { await new Promise((r) => setTimeout(r, 1000)); return [200, { none: true }]; }
    taskGiven = true;
    return [200, { task: { id: "t1", bot: "Mail helper", instructions: "", task: "Reply to Priya.", model: "claude-sonnet-5-6", tools: [...allowed] } }];
  }
  if (p === "/task_result") { taskResult = b; return [200, { ok: true }]; }
  return [404, { error: "Not found" }];
}
phone.onmessage = async (e) => {
  const m = JSON.parse(e.data);
  if (m.codeOk || m.pong || !m.msg) return;
  const req = joinParts(inParts, `${m.from}:${m.msg.id}`, m.msg);
  if (!req) return;
  const [status, json] = await route(req.path, req.body || {}, req.key || "");
  phoneSend(m.from, { id: req.id, status, json });
};
const code = Array.from(crypto.randomBytes(6), (b) => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[b % 32]).join("");
phone.send(JSON.stringify({ code }));
await new Promise((r) => setTimeout(r, 1500));

const { execFile } = await import("node:child_process");   // not the blocking one: the stand-in phone lives in this process
const out = await new Promise((res, rej) => execFile(process.execPath, ["index.mjs", "connect", "--code", code], { env: process.env },
  (e, so, se) => (e ? rej(new Error(se || e.message)) : res(so))));
assert.match(out, /Connected from any network/);
const saved = JSON.parse(fs.readFileSync(path.join(process.env.HANDY_DIR, "link.json"), "utf8"));
assert.equal(saved.link, LINK); assert.equal(saved.key, KEY); assert.equal(saved.host, undefined);
ok("connect --code: joined through the meeting point, key + link saved, no Wi-Fi address needed");

const { phoneRequest, callPhone } = await import("./index.mjs");
assert.equal((await callPhone("read_screen")).app, "com.example.mail");
ok("tool call over the meeting point");
const shot = await callPhone("screenshot");
assert.equal(shot.png_base64.length, 400000);
ok(`big answer back in parts (screenshot ${Math.round(shot.png_base64.length / 1000)} KB of text)`);
const long = "Hi Priya, ".repeat(3000);
await callPhone("add_draft", { app: "Gmail", to: "Priya", text: long });
assert.equal(seen.draft, long);
ok(`big message out in parts (draft of ${long.length} characters)`);
await assert.rejects(callPhone("tap", { id: 1 }), /not allowed to use tap/);
ok("a tool outside the bot's abilities is refused by the phone");

const { helper } = await import("./helper.mjs");
const { loadLink, saveLink } = await import("./index.mjs");
await helper(["--engine", "claude"], { phoneRequest, loadLink, saveLink, once: true, say: () => {},
  health: async () => ({ ok: true }),
  runTask: async (engine, prompt) => { assert.match(prompt, /Reply to Priya/); assert.match(prompt, /never send/i); return { ok: true, answer: "Drafted a reply to Priya." }; } });
assert.equal(taskResult?.answer, "Drafted a reply to Priya.");
ok("helper: task from the phone -> AI tool -> answer back, all over the meeting point");

taskGiven = false; taskResult = null;
const pausedFile = path.join(process.env.HANDY_DIR, "paused");
const prompts = [];
await helper(["--engine", "claude"], { phoneRequest, loadLink, saveLink, once: true, say: () => {}, pausedFile,
  health: async () => ({ ok: true }),
  runTask: async (engine, prompt) => {
    prompts.push(prompt);
    if (prompts.length === 1) { fs.writeFileSync(pausedFile, "the computer is hot (91°C)"); return { ok: false, answer: "Paused." }; }
    return { ok: true, answer: "Finished after the pause." };
  } });
assert.equal(prompts.length, 2);
assert.match(prompts[1], /paused because the computer needed to cool down/);
assert.equal(taskResult?.answer, "Finished after the pause.");
assert.equal(fs.existsSync(pausedFile), false);
ok("a task paused for heat is started again once the computer is fine, told to check what is already done");

// limit used up: the helper answers the phone at once and does not start the AI tool
taskGiven = false; taskResult = null;
U.setLimit(Date.now() + 90 * 60000, "test");
let started = false;
await helper(["--engine", "claude"], { phoneRequest, loadLink, saveLink, once: true, say: () => {}, pausedFile,
  health: async () => ({ ok: true }), runTask: async () => { started = true; return { ok: true, answer: "x" }; } });
assert.equal(started, false); assert.equal(taskResult.ok, false); assert.match(taskResult.answer, /limit is used up until about/);
U.setLimit(0, "");
assert.match(U.summary(), /today 2 tasks/);
ok("limit used up: phone told at once, AI tool not started; usage counted (" + U.summary().split("\n")[0] + ")");

// the bot's model reaches the AI tool; a busy AI is tried once more, then told in plain words
taskGiven = false; taskResult = null;
const runs = [];
await helper(["--engine", "claude"], { phoneRequest, loadLink, saveLink, once: true, say: () => {}, pausedFile,
  health: async () => ({ ok: true }),
  runTask: async (engine, prompt, model) => { runs.push(model); return runs.length === 1 ? { ok: false, busy: true, answer: "529 overloaded" } : { ok: true, answer: "Done on the 2nd try." }; } });
assert.deepEqual(runs, ["claude-sonnet-5-6", "claude-sonnet-5-6"]);
assert.equal(taskResult.answer, "Done on the 2nd try.");
taskGiven = false; taskResult = null;
await helper(["--engine", "claude"], { phoneRequest, loadLink, saveLink, once: true, say: () => {}, pausedFile,
  health: async () => ({ ok: true }), runTask: async () => ({ ok: false, busy: true, answer: "529 overloaded" }) });
assert.equal(taskResult.ok, false);
assert.match(taskResult.answer, /very busy right now/);
assert.doesNotMatch(taskResult.answer, /529|overloaded/);
ok("bot's model passed to the AI tool; busy AI tried once more, then a plain message");

phone.close();
await new Promise((r) => setTimeout(r, 2000));
await assert.rejects(phoneRequest("/status", {}, 15000), /not online/);
ok("phone closed -> the computer gets 'Your phone is not online'");
console.log("REMOTE TEST PASSED");
process.exit(0);
