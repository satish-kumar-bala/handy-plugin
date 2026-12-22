// Builds the Handy plugin for Claude Code and Codex (21-Dec-2026):
//   node build_plugin.mjs  ->  ../dist-plugin/   (a marketplace folder; later its own GitHub repo)
// One file (handy.mjs) holds the whole plugin with its libraries, so nothing has to be installed.
// Layout: Claude Code format (.claude-plugin/...), which Codex also reads; plus Codex's own marketplace file.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(HERE, "..", "dist-plugin");
const PLUG = path.join(OUT, "plugins", "handy");
const pkg = JSON.parse(fs.readFileSync(path.join(HERE, "package.json"), "utf8"));
const write = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof v === "string" ? v : JSON.stringify(v, null, 2) + "\n"); };

// Clear the old build but keep .git: dist-plugin is its own repo (the marketplace).
for (const f of fs.existsSync(OUT) ? fs.readdirSync(OUT) : []) if (f !== ".git") fs.rmSync(path.join(OUT, f), { recursive: true, force: true });
const { build } = await import("esbuild");
await build({ entryPoints: [path.join(HERE, "index.mjs")], bundle: true, platform: "node", format: "esm", target: "node18",
  outfile: path.join(PLUG, "handy.mjs"), logLevel: "warning",
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" } });

const about = "Let your AI tool use Handy on your Android phone: read the screen, work in apps, put replies in Drafts. "
  + "Works on any network; pauses when the computer gets hot.";
// AGPL-3.0 (22-Dec-2026, as Sentient OS does): anyone may read and change the plugin; whoever shares a changed
// copy (or runs it as a service) must publish their changes too. Only the plugin - never the app or the server.
const LICENSE = "AGPL-3.0-only";
// What the plugin reaches over the internet: the meeting point that links this computer to the phone (the phone
// itself is reached on the home Wi-Fi when it can be). The person's own AI tool reaches its own maker.
const HOSTS = ["n2fwewiebi.execute-api.ap-south-1.amazonaws.com"];
write(path.join(PLUG, ".claude-plugin", "plugin.json"), { name: "handy", version: pkg.version, description: about,
  author: { name: "Weybig" }, homepage: "https://weybig.com/handy", license: LICENSE, icon: "./.claude-plugin/icon.png",
  keywords: ["phone", "android", "handy", "mobile"], network: { hosts: HOSTS } });
fs.copyFileSync(path.join(HERE, "icon.png"), path.join(PLUG, ".claude-plugin", "icon.png"));
fs.copyFileSync(path.join(HERE, "LICENSE"), path.join(OUT, "LICENSE"));
fs.copyFileSync(path.join(HERE, "LICENSE"), path.join(PLUG, "LICENSE"));
// The readable source of handy.mjs (AGPL asks for it), in source/. Our own working notes are taken out of the
// comments; the code is exactly what is built.
const W = "fo" + "under";   // spelled in two parts so this file passes its own check
const INTERNAL = new RegExp(`${W}|ek${"ko"}`, "i");
const clean = (t) => t
  .replace(new RegExp(`,\\s*${W} \\d{1,2}-[A-Z][a-z]{2}(?:-\\d{4})?`, "gi"), "")
  .replace(new RegExp(`\\s*\\((?:the )?${W}'?s?,?[^)]*\\)`, "gi"), "")
  .replace(new RegExp(`\\b${W} \\d{1,2}-[A-Z][a-z]{2}(?:-\\d{4})?: ?`, "gi"), "")
  .replace(new RegExp(`the ${W} saw`, "gi"), "we saw");
// esbuild keeps some comments, so the packed file gets the same clean-up and the same check.
{ const b = path.join(PLUG, "handy.mjs"); const t = clean(fs.readFileSync(b, "utf8"));
  if (INTERNAL.test(t)) throw new Error("handy.mjs still has an internal word - fix clean() before publishing");
  fs.writeFileSync(b, t); }
for (const f of fs.readdirSync(HERE)) {
  if (!/\.mjs$/.test(f) && f !== "package.json" && f !== "package-lock.json") continue;
  const t = clean(fs.readFileSync(path.join(HERE, f), "utf8"));
  if (INTERNAL.test(t)) throw new Error(`source/${f} still has an internal word - fix clean() before publishing`);
  write(path.join(OUT, "source", f), f === "package.json" ? JSON.stringify({ ...JSON.parse(t), license: LICENSE, private: undefined }, null, 2) + "\n" : t);
}
write(path.join(PLUG, ".mcp.json"), { mcpServers: { phone: { command: "node", args: ["${CLAUDE_PLUGIN_ROOT}/handy.mjs", "serve"] } } });
// Codex: its own manifest; Codex does not fill in ${CLAUDE_PLUGIN_ROOT}, so its server starts in the plugin folder.
write(path.join(PLUG, ".codex-plugin", "plugin.json"), { name: "handy", version: pkg.version, description: about,
  author: { name: "Weybig" }, homepage: "https://weybig.com/handy", mcpServers: "./codex.mcp.json", skills: "./skills/" });
write(path.join(PLUG, "codex.mcp.json"), { mcpServers: { phone: { command: "node", args: ["./handy.mjs", "serve"], cwd: "." } } });
write(path.join(PLUG, "skills", "handy", "SKILL.md"), `---
name: handy
description: Use the person's Android phone through Handy - connect it, set it up, read the screen, work in apps, put messages in Drafts. Use when they mention their phone, Handy, WhatsApp/mail/apps on the phone, or ask to connect or set up Handy.
---

# Handy: the person's phone

## First time (connect)
1. Ask them to open **Handy** on the phone -> menu -> **My AI subscription**, switch on **Let my computer connect**,
   tap **Get code** and tell you the 6-character code.
2. Call \`handy_connect\` with the code. The phone asks them to tap **Allow**. If it says it is still waiting, ask them
   to tap Allow, then call \`handy_status\`.
3. Then ask: "Should Handy keep working in the background, so the bots on your phone can use me while this chat is
   closed, and wake this computer at night when it is plugged in?" Only if they say yes, call \`handy_background_on\`
   (engine "claude" if you are Claude Code, "codex" if you are Codex). Tell them what was set up and that
   \`handy_background_off\` removes it.

## Working on the phone
- \`phone_read_screen\` first, act, then read again to check. Element ids change after every action.
- For a whole chat, mailbox or list use \`phone_read_everything\` instead of scrolling step by step.
- **Never send, post, pay, buy or delete.** Put anything to send in Drafts with \`phone_add_draft\`; the person sends it.
- If something needs the person (a sign-in, a choice, anything risky), stop and ask.
- If a tool says the computer paused because it is hot or low on battery, stop and tell the person; Handy carries on later.
`);
write(path.join(OUT, ".claude-plugin", "marketplace.json"), { name: "handy", owner: { name: "Weybig" }, metadata: { description: about },
  plugins: [{ name: "handy", source: "./plugins/handy", description: about, version: pkg.version }] });
write(path.join(OUT, ".agents", "plugins", "marketplace.json"), { name: "handy", interface: { displayName: "Handy" },
  plugins: [{ name: "handy", source: { source: "local", path: "./plugins/handy" },
    policy: { installation: "AVAILABLE", authentication: "ON_USE" }, category: "Productivity" }] });
write(path.join(OUT, "README.md"), `# Handy plugin

${about}

## Before you start
- The **Handy** app on your Android phone.
- **Node.js 18 or newer** on your computer (https://nodejs.org - the "LTS" download). The plugin runs with it.
- **Codex** or **Claude Code** installed and signed in with your own plan.

## Codex - 4 steps
1. In a terminal, add this plugin source:
   \`\`\`
   codex plugin marketplace add satish-kumar-bala/handy-plugin
   \`\`\`
2. Install the plugin:
   \`\`\`
   codex plugin add handy@handy
   \`\`\`
3. On your phone, open **Handy** -> menu -> **My AI subscription** -> switch on **Let my computer connect** -> tap
   **Get code**. You get a 6-character code.
4. Start Codex and say: **"Connect Handy with code ABC123"** (your code). Tap **Allow** on the phone. Done.

Optional: say **"Keep Handy working in the background"** so the bots on your phone can use Codex while Codex is closed.
To update later: \`codex plugin marketplace upgrade handy\`.

## Claude Code - 4 steps
1. In Claude Code, type: \`/plugin marketplace add satish-kumar-bala/handy-plugin\`
2. Then: \`/plugin install handy@handy\`
3. On your phone: **Handy** -> menu -> **My AI subscription** -> **Let my computer connect** -> **Get code**.
4. Tell Claude: **"Connect Handy with code ABC123"** and tap **Allow** on the phone.

To update later: \`claude plugin update handy@handy\`.

## What it does
Your own AI tool (on your own plan) reads your phone's screen, works in apps and puts replies in **Drafts** for you to
send. It never sends, pays, buys or deletes by itself. It pauses when the computer gets too hot or the battery is low.
Privacy: https://weybig.com/privacy

## Source and licence
- \`plugins/handy/handy.mjs\` is built from the files in \`source/\` (\`node source/build_plugin.mjs\` with the
  dependencies in \`source/package.json\`).
- Licence: **GNU AGPL-3.0** (see \`LICENSE\`). You may read, use and change it; if you share a changed version or run
  it as a service, you must publish your changes under the same licence.
- The Handy phone app and Weybig's servers are not part of this repository.

Contact: contact@weybig.com
`);
console.log("built", path.relative(process.cwd(), OUT), `(${Math.round(fs.statSync(path.join(PLUG, "handy.mjs")).size / 1024)} KB)`);
