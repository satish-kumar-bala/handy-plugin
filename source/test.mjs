// End-to-end test of the plugin with a stand-in phone (no real phone needed):
// discovery on the network, "Allow this PC?" (auto-yes here), the key, every tool over MCP, a wrong key refused.
import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { spawn } from "node:child_process";

process.env.HANDY_NO_HEALTH = "1";   // this test is about the tools; computer care has its own test
process.env.HOME = process.env.USERPROFILE = fs.mkdtempSync(path.join(os.tmpdir(), "handy-plugin-test-"));
const { TOOLS, PORT } = await import("./index.mjs");

// --- stand-in phone ---
const KEY = "test-key-123";
const calls = [];
const phone = http.createServer((req, res) => {
  let b = "";
  req.on("data", (c) => (b += c));
  req.on("end", () => {
    const j = b ? JSON.parse(b) : {};
    const send = (code, o) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
    if (req.url === "/hello") return send(200, { key: KEY, tools: Object.keys(TOOLS) });
    if (req.url === "/call") {
      if (req.headers["x-handy-key"] !== KEY) return send(401, { error: "This computer is not allowed." });
      calls.push(j);
      if (j.tool === "read_screen") return send(200, { ok: true, result: { app: "com.example.mail", screen: '[1] Button "Inbox" {click}' } });
      if (j.tool === "add_draft") return send(200, { ok: true, result: { draft: "1", note: "Saved in Handy's Drafts." } });
      return send(200, { ok: true, result: { done: true, tool: j.tool, args: j.args } });
    }
    send(404, { error: "Not found" });
  });
});
await new Promise((r) => phone.listen(PORT, "0.0.0.0", r));
const { Bonjour } = await import("bonjour-service");
const bj = new Bonjour();
bj.publish({ name: "Handy test", type: "handy", port: PORT });

const run = (args, input) => new Promise((resolve) => {
  const p = spawn(process.execPath, ["index.mjs", ...args], { env: process.env, cwd: path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")) });
  let out = "";
  p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (out += d));
  p.on("close", (code) => resolve({ code, out }));
});

try {
  // 1. connect: found on the network by itself, allowed, key saved
  const c = await run(["connect", "--phone", "127.0.0.1"])   // never look for real phones on the Wi-Fi;
  assert.equal(c.code, 0, c.out);
  assert.match(c.out, /Connected/);
  const link = JSON.parse(fs.readFileSync(path.join(process.env.HOME, ".handy", "link.json"), "utf8"));
  assert.equal(link.key, KEY);
  console.log("ok   connect: found the phone on the network and saved the key");

  // 2. MCP: list tools and call them like an AI tool would
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ["index.mjs", "serve"], env: process.env }));
  const tl = (await client.listTools()).tools.map((t) => t.name).sort();
  assert.deepEqual(tl, [...Object.keys(TOOLS).map((n) => `phone_${n}`), "handy_background_off", "handy_background_on", "handy_connect", "handy_status"].sort());
  assert.ok(!tl.some((n) => /send/.test(n)), "no send tool");
  console.log(`ok   MCP lists ${tl.length} phone tools, none of them sends`);

  const r1 = await client.callTool({ name: "phone_read_screen", arguments: {} });
  assert.match(r1.content[0].text, /Inbox/);
  const r2 = await client.callTool({ name: "phone_tap", arguments: { id: 1 } });
  assert.match(r2.content[0].text, /"tool": "tap"/);
  const r3 = await client.callTool({ name: "phone_add_draft", arguments: { app: "Mail", to: "Priya", text: "Monday works" } });
  assert.match(r3.content[0].text, /Drafts/);
  assert.deepEqual(calls.map((x) => x.tool), ["read_screen", "tap", "add_draft"]);
  console.log("ok   tools reach the phone with the right arguments");

  // 3. a wrong key is refused, and the AI tool gets a clear error, not a crash
  fs.writeFileSync(path.join(process.env.HOME, ".handy", "link.json"), JSON.stringify({ ...link, key: "wrong" }));
  const r4 = await client.callTool({ name: "phone_read_screen", arguments: {} });
  assert.equal(r4.isError, true);
  assert.match(r4.content[0].text, /not allowed/);
  console.log("ok   a computer without the allowed key is refused");
  await client.close();
  // the bot's own Ask me first / Approve for me setting decides sending; paying, buying, deleting never.
  const { taskPrompt } = await import("./helper.mjs");
  const ask = taskPrompt({ bot: "Chat replies", task: "x", tools: [] });
  const appr = taskPrompt({ bot: "Chat replies", task: "x", tools: [], send: "approved" });
  const one = taskPrompt({ bot: "Chat replies", task: "x", tools: [], send: "one" });
  assert.ok(/never send/.test(ask) && /phone_add_draft/.test(ask), "Ask me first never sends");
  assert.ok(/send the messages/.test(appr) && /list every message you sent/.test(appr), "Approve for me sends and reports");
  assert.ok(/Send nothing else/.test(one), "one Send sends only that message");
  assert.ok(/NOT a draft/.test(ask), "the answer to the person is never put in Drafts (22-Dec gold price job)");
  for (const p of [ask, appr, one]) assert.ok(/[Nn]ever pay, buy or delete/.test(p), "never pay, buy or delete");
  console.log("ok   send rules follow the bot's Ask / Approve setting");
  // online look-ups allowed; the computer's own files and commands stay refused.
  const { engineCommand } = await import("./helper.mjs");
  const cc = engineCommand("claude", "m.json", "o.txt").args;
  const allowed = cc[cc.indexOf("--allowedTools") + 1].split(","), refused = cc[cc.indexOf("--disallowedTools") + 1].split(",");
  assert.ok(allowed.includes("WebSearch") && allowed.includes("WebFetch") && allowed.includes("mcp__handy"), "web + phone allowed");
  for (const t of ["Bash", "PowerShell", "Read", "Write", "Edit", "Glob", "Grep", "Task", "Agent", "Skill"]) assert.ok(refused.includes(t), `${t} refused`);
  assert.ok(!refused.includes("WebSearch"), "web search not refused");
  console.log("ok   bots may search the web; files and commands on the computer stay refused");
  // the bot's model choice is passed on; anything that is not a plain model name is refused.
  {
    const { engineCommand } = await import("./helper.mjs");
    const { safeModel, isBusy, claudeLabel } = await import("./models.mjs");
    const c = engineCommand("claude", "m.json", "o.txt", "claude-opus-5-5").args;
    assert.deepEqual(c.slice(-2), ["--model", "claude-opus-5-5"], "claude gets --model");
    assert.ok(engineCommand("codex", "m.json", "o.txt", "gpt-6.2-sol").args.join(" ").includes("-m gpt-6.2-sol"), "codex gets -m");
    for (const bad of ["x; del *", "a b", "$(boom)", "&calc", ""]) {
      assert.ok(!engineCommand("claude", "m", "o", bad).args.includes("--model"), `refused: ${bad}`);
      assert.ok(!safeModel(bad), `unsafe: ${bad}`);
    }
    assert.ok(!engineCommand("claude", "m", "o").args.includes("--model"), "Default sends no model");
    // 22-Dec Codex test: cmd.exe stripped the double quotes, so the args list reached Codex as plain text; and with
    // approval "never" Codex refused every phone tool. Settings now use single quotes and trust only the phone tools.
    const cx = engineCommand("codex", "m", "o").args.join(" ");
    assert.ok(/mcp_servers\.handy\.args=\['[^']+','serve'\]/.test(cx), "codex args list survives cmd.exe");
    assert.ok(!/mcp_servers\.handy\.args=\[[^\]]*"/.test(cx), "no double quotes inside the args list");
    assert.ok(cx.includes("mcp_servers.handy.default_tools_approval_mode='approve'"), "codex trusts only the phone tools");
    // low thinking level for every model, on both AI tools.
    assert.ok(cx.includes("model_reasoning_effort='low'"), "codex on low");
    assert.ok(engineCommand("claude", "m", "o", "claude-opus-5-5").args.join(" ").includes("--effort low"), "claude on low");
    assert.ok(isBusy('API Error: 529 {"type":"overloaded_error"}') && !isBusy("You've hit your limit"), "busy is not the plan limit");
    assert.equal(claudeLabel("claude-opus-5-6"), "Opus 5.6");
    console.log("ok   model choice passed on; unsafe names refused; busy told apart from the plan limit");
  }
  console.log("ALL PASSED");
} finally {
  bj.destroy();
  phone.close();
}
process.exit(0);
