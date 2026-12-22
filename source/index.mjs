#!/usr/bin/env node
// HANDY plugin: lets the person's OWN AI tool use Handy on their phone.
// Works with any tool that takes MCP plugins: Claude Code, Codex, MiniMax Code and others. Nothing here is tied
// to one tool or one AI company. On the same Wi-Fi it talks straight to the phone; on any other network (mobile data,
// office) it goes through the Handy meeting point, which only passes messages. No account, nothing charged.
// The person's own AI subscription does the thinking.
//
//   handy-plugin connect [--phone <ip>]   find Handy on the Wi-Fi, the phone asks "Allow this PC?", key saved
//   handy-plugin connect --code ABC123    join from any network with the code shown in Handy
//   handy-plugin status                    is the phone reachable? how is this computer (heat, battery)?
//   handy-plugin install [--engine claude|codex] [--night 03:00] [--dry-run]   set everything up once
//   handy-plugin uninstall                 undo install
//   handy-plugin serve                     the MCP server your AI tool starts (stdio)
//   handy-plugin helper [--engine claude|codex]  let your phone's free bots hand tasks to your AI tool
//   handy-plugin forget                    remove the saved phone
//
// Add to your AI tool (examples - any MCP tool works the same way):
//   Claude Code:  claude mcp add handy -- npx -y handy-plugin serve
//   Codex:        in ~/.codex/config.toml:  [mcp_servers.handy]  command = "npx"  args = ["-y", "handy-plugin", "serve"]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MeetingPoint } from "./transport.mjs";
import { waitUntilFine, readHealth, describe, LIMITS, careOn } from "./health.mjs";

export const PORT = 47811;
export const SERVICE = "handy";            // announced by the phone as _handy._tcp
const DIR = process.env.HANDY_DIR || path.join(os.homedir(), ".handy");
const LINK = path.join(DIR, "link.json");
export const PAUSED = path.join(DIR, "paused");   // written when a task stopped to protect the computer

// Same list as the phone (lib/phone_link.dart). There is no "send" tool on purpose: messages go to Drafts.
export const TOOLS = {
  read_screen: { title: "Read the phone screen", text: "What is on the phone's screen now: the app in front and every element as one line '[id] kind \"label\" {actions}'. Use the ids with tap / type / scroll.", args: {} },
  read_everything: { title: "Read a whole list or chat", text: "The phone scrolls a list, chat or mailbox by itself and returns ALL its text in one go (no AI per scroll). Use for 'read the whole group chat'. Optional: id of the list to scroll, direction 'up' for older chat messages, max_scrolls (default 40).", args: { id: "number?", direction: "string?", max_scrolls: "number?" } },
  list_apps: { title: "List the phone's apps", text: "Apps installed on the phone, with the package name open_app needs.", args: {} },
  open_app: { title: "Open an app", text: "Open an app by its package name (from list_apps).", args: { package: "string" } },
  tap: { title: "Tap an element", text: "Tap the element with this id (ids come from the latest read_screen).", args: { id: "number" } },
  type: { title: "Type into a field", text: "Type text into the editable element with this id.", args: { id: "number", text: "string" } },
  enter: { title: "Press Enter", text: "Press the keyboard's Enter / Done on this editable element.", args: { id: "number" } },
  scroll: { title: "Scroll", text: "Scroll the scrollable element with this id. forward=false scrolls back/up.", args: { id: "number", forward: "boolean?" } },
  action: { title: "Element action", text: "Run one of the actions Android lists for an element (shown in braces in read_screen).", args: { id: "number", name: "string", value: "number?" } },
  back: { title: "Back", text: "Press the phone's Back.", args: {} },
  home: { title: "Home", text: "Go to the phone's home screen.", args: {} },
  screenshot: { title: "Screenshot", text: "A picture of the phone screen (base64 PNG), for apps whose screen cannot be read as text.", args: {} },
  wait: { title: "Wait", text: "Wait 1-10 seconds for the phone screen to load.", args: { seconds: "number?" } },
  add_draft: { title: "Add a draft", text: "Put a reply or message in Handy's Drafts queue on the phone. Handy never sends by itself: the person reviews and taps Send. ALWAYS use this instead of pressing Send in an app.", args: { app: "string", to: "string", text: "string" } },
};

export function loadLink() {
  try { return JSON.parse(fs.readFileSync(LINK, "utf8")); } catch { return null; }
}
export function saveLink(l) {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(LINK, JSON.stringify(l, null, 2), { mode: 0o600 });
}

export async function post(host, p, body, key, ms = 30000) {
  const r = await fetch(`http://${host}:${PORT}${p}`, {
    method: "POST", headers: { "content-type": "application/json", ...(key ? { "x-handy-key": key } : {}) },
    body: JSON.stringify(body), signal: AbortSignal.timeout(ms),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `phone answered ${r.status}`);
  return j;
}

/** Find Handy phones on this Wi-Fi (network discovery). */
export async function discover(ms = 6000) {
  const { Bonjour } = await import("bonjour-service");
  const b = new Bonjour();
  const found = new Map();
  b.find({ type: SERVICE }, (s) => {
    for (const a of s.addresses || []) if (/^\d+\.\d+\.\d+\.\d+$/.test(a)) found.set(a, s.name);
  });
  await new Promise((r) => setTimeout(r, ms));
  b.destroy();
  return [...found.entries()].map(([host, name]) => ({ host, name }));
}

let meeting = null, directOkUntil = 0;
const isRefusal = (e) => /not allowed|did not allow|Unknown phone tool|No such task/.test(String(e?.message));

/**
 * One request to the phone, by the best way there is: straight over the Wi-Fi when the phone answers there,
 * otherwise through the meeting point. Same answer either way.
 */
export async function phoneRequest(p, body = {}, ms = 120000) {
  const link = loadLink();
  if (!link) throw new Error("Not connected to a phone yet. On your computer run: npx handy-plugin connect");
  if (link.host && process.env.HANDY_NO_DIRECT !== "1") {
    try {
      if (Date.now() > directOkUntil) {
        // Any answer from the phone (even "not found" from an older Handy) means it is reachable on this Wi-Fi.
        try { await post(link.host, "/status", {}, link.key, 2500); }
        catch (e) { if (["TypeError", "TimeoutError", "AbortError"].includes(e?.name)) throw e; if (isRefusal(e)) throw e; }
        directOkUntil = Date.now() + 60000;
      }
      return await post(link.host, p, body, link.key, ms);
    } catch (e) {
      if (isRefusal(e)) throw e;
      directOkUntil = 0;
    }
  }
  if (link.link) {
    meeting ||= new MeetingPoint({ link: link.link });
    try { return await meeting.request(p, body, link.key, ms); }
    catch (e) { if (/Lost the line/.test(String(e.message))) { meeting = null; } throw e; }
  }
  if (link.host) {   // an older link with no meeting point yet: look for the phone on this Wi-Fi again
    for (const f of await discover(4000)) {
      try { const out = await post(f.host, p, body, link.key, ms); saveLink({ ...link, host: f.host }); return out; } catch {}
    }
  }
  throw new Error("Can't reach Handy on the phone. Open Handy and switch on 'My AI subscription'.");
}

/** Calls one phone tool. */
export async function callPhone(tool, args = {}) {
  return (await phoneRequest("/call", { tool, args })).result;
}

async function connect(argv, say = console.log) {
  const c = argv.indexOf("--code");
  if (c >= 0) {
    const code = String(argv[c + 1] || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    const mp = new MeetingPoint({ code });
    say("Joining your phone... look at your phone and tap Allow.");
    try {
      const j = await mp.request("/hello", { pc: os.hostname() }, null, 130000);
      saveLink({ link: j.link, key: j.key, pc: os.hostname(), at: new Date().toISOString() });
    } finally { mp.close(); }
    say("Connected from any network. Next: npx handy-plugin install");
    return;
  }
  const i = argv.indexOf("--phone");
  let phones = i >= 0 ? [{ host: argv[i + 1], name: "Handy" }] : [];
  if (!phones.length) {
    say("Looking for Handy on this Wi-Fi...");
    phones = await discover();
  }
  if (!phones.length) {
    throw new Error("No phone found on this Wi-Fi. In Handy, switch on 'My AI subscription', or use the code from "
      + "'Connect from another network': npx handy-plugin connect --code ABC123");
  }
  const phone = phones[0];
  say(`Found Handy at ${phone.host}. Look at your phone and tap Allow...`);
  const j = await post(phone.host, "/hello", { pc: os.hostname() }, null, 130000);
  saveLink({ host: phone.host, link: j.link, key: j.key, pc: os.hostname(), at: new Date().toISOString() });
  say("Connected (it also works away from this Wi-Fi). Next: npx handy-plugin install");
}

async function serve() {
  const { McpServer } = await import("@modelcontextprotocol/sdk/server/mcp.js");
  const { StdioServerTransport } = await import("@modelcontextprotocol/sdk/server/stdio.js");
  const { z } = await import("zod");
  const server = new McpServer({ name: "handy", version: "0.1.0" });
  const zt = (t) => {
    const opt = t.endsWith("?"), base = t.replace("?", "");
    const s = base === "number" ? z.number() : base === "boolean" ? z.boolean() : z.string();
    return opt ? s.optional() : s;
  };
  for (const [name, d] of Object.entries(TOOLS)) {
    const shape = Object.fromEntries(Object.entries(d.args).map(([k, t]) => [k, zt(t)]));
    server.registerTool(`phone_${name}`, { title: d.title, description: d.text, inputSchema: shape }, async (args) => {
      try {
        // Computer care between every step: too hot or low battery -> wait here until it is fine again.
        // AI tools stop waiting for a tool after about a minute, so hold a step at most 50 s; still not fine ->
        // tell the AI to stop and mark the task paused; the helper waits for the computer and starts it again.
        const fine = process.env.HANDY_NO_HEALTH === "1" || !careOn() ? { ok: true } : await waitUntilFine({ say: (m) => console.error(m),
          L: { ...LIMITS, checkEveryMs: 10000, longestPauseMs: 50000 } });
        if (!fine.ok) {
          try { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(PAUSED, fine.reason); } catch {}
          return { isError: true, content: [{ type: "text", text: `Paused: ${fine.reason}. Stop now and report that the task `
            + "paused to protect the computer; Handy will try it again later." }] };
        }
        const out = await callPhone(name, args || {});
        if (name === "screenshot" && out?.png_base64) {
          return { content: [{ type: "image", data: out.png_base64, mimeType: "image/png" }] };
        }
        return { content: [{ type: "text", text: typeof out === "string" ? out : JSON.stringify(out, null, 1) }] };
      } catch (e) {
        return { isError: true, content: [{ type: "text", text: String(e.message || e) }] };
      }
    });
  }
  // ---- Setup by chat: the person says "connect my phone" and the AI uses these. ----
  const text = (t) => ({ content: [{ type: "text", text: t }] });
  let joining = null;   // a connect that is still waiting for Allow on the phone
  server.registerTool("handy_connect", { title: "Connect the phone",
    description: "Connect this computer to Handy on the person's phone. Ask them to open Handy on the phone -> menu -> "
      + "My AI subscription, switch on 'Let my computer connect', tap 'Get code' and tell you the "
      + "6-character code. Then call this with the code. The phone asks them to tap Allow. Without a code it looks for "
      + "the phone on this Wi-Fi instead.", inputSchema: { code: z.string().optional() } }, async ({ code }) => {
    if (!joining) {
      joining = connect(code ? ["--code", code] : [], (m) => console.error(m)).then(() => "connected", (e) => `failed: ${e.message || e}`);
      joining.finally(() => setTimeout(() => { joining = null; }, 1000));
    }
    const r = await Promise.race([joining, new Promise((res) => setTimeout(() => res("waiting"), 45000))]);
    if (r === "waiting") return text("Waiting for the person to tap Allow on the phone. Ask them to tap it, then call handy_status.");
    return text(r === "connected" ? "Connected. Next, offer handy_background_on so the phone's bots can use this AI tool "
      + "while this chat is closed." : `Could not connect: ${r.slice(8)}`);
  });
  server.registerTool("handy_status", { title: "Handy status",
    description: "Is the phone connected and reachable, how is this computer (heat, battery), is the background helper set up.",
    inputSchema: {} }, async () => {
    const lines = [`This computer: ${describe(await readHealth())}.`];
    if (joining) lines.push("Still waiting for Allow on the phone.");
    if (!loadLink()) lines.push("Phone: not connected yet (use handy_connect).");
    else { try { await phoneRequest("/status", {}, 20000); lines.push("Phone: connected and reachable."); } catch (e) { lines.push(`Phone: ${e.message}`); } }
    try { lines.push((await import("./usage.mjs")).summary()); } catch {}
    lines.push(`Background helper: ${fs.existsSync(path.join(DIR, "handy.mjs")) || fs.existsSync(path.join(DIR, "helper-task.xml")) ? "set up" : "not set up"}.`);
    return text(lines.join("\n"));
  });
  server.registerTool("handy_background_on", { title: "Keep Handy working in the background",
    description: "ONLY after the person says yes. Sets up, for this user only: a helper that starts when they sign in to "
      + "the computer, so the bots on their phone can hand tasks to this AI tool even when this chat is closed; and, if "
      + "night is true, a daily wake-up (plugged in only) to do waiting tasks. engine = 'claude' if you are Claude Code, "
      + "'codex' if you are Codex. Tell the person what was set up and that handy_background_off undoes it.",
    inputSchema: { engine: z.enum(["claude", "codex"]), night: z.boolean().optional(), night_time: z.string().optional() } },
  async ({ engine, night = true, night_time = "03:00" }) => {
    const said = [];
    try {
      const { install } = await import("./setup.mjs");
      await install(["--engine", engine, "--no-ai-tool", "--night", night_time, ...(night ? [] : ["--no-night"])], { say: (m) => said.push(m) });
      // The background helper runs the terminal version of the AI tool: check it can really work.
      const check = await (await import("./helper.mjs")).checkAiTool(engine);
      said.push(check.ok ? `Checked: ${check.text}` : `IMPORTANT - tell the person: ${check.text} Until then the phone's bots cannot use it.`);
      return text(said.join("\n"));
    } catch (e) { return { isError: true, content: [{ type: "text", text: `Setup failed: ${e.message || e}\n${said.join("\n")}` }] }; }
  });
  server.registerTool("handy_background_off", { title: "Stop Handy in the background",
    description: "Remove the background helper and the night wake-up from this computer. The phone link stays.",
    inputSchema: {} }, async () => {
    const said = [];
    const { uninstall } = await import("./setup.mjs");
    await uninstall(["--keep-ai-tool"], { say: (m) => said.push(m) });
    return text(said.join("\n"));
  });

  await server.connect(new StdioServerTransport());
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
if (isMain) {
  const [cmd, ...rest] = process.argv.slice(2);
  const run = { connect: () => connect(rest), serve,
    helper: async () => (await import("./helper.mjs")).helper(rest, { phoneRequest, loadLink, saveLink }),
    install: async () => (await import("./setup.mjs")).install(rest),
    uninstall: async () => (await import("./setup.mjs")).uninstall(rest),
    status: async () => {
      console.log("This computer:", describe(await readHealth()));
      console.log((await import("./usage.mjs")).summary());
      const l = loadLink();
      if (!l) return console.log("Not connected. Run: npx handy-plugin connect");
      try { await phoneRequest("/status", {}, 20000); console.log("Phone: connected."); }
      catch (e) { console.log("Phone:", e.message); }
      process.exit(0);
    }, forget: async () => { try { fs.unlinkSync(LINK); } catch {} console.log("Phone forgotten."); } }[cmd];
  if (!run) {
    console.log("handy-plugin connect | status | install | uninstall | serve | helper | forget");
    process.exit(cmd ? 1 : 0);
  }
  run().catch((e) => { console.error(e.message || e); process.exit(1); });
}
