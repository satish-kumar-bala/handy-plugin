# Handy plugin

Let your AI tool use Handy on your Android phone: read the screen, work in apps, put replies in Drafts. Works on any network; pauses when the computer gets hot.

## Before you start
- The **Handy** app on your Android phone.
- **Node.js 18 or newer** on your computer (https://nodejs.org - the "LTS" download). The plugin runs with it.
- **Codex** or **Claude Code** installed and signed in with your own plan.

## Codex - 4 steps
1. In a terminal, add this plugin source:
   ```
   codex plugin marketplace add satish-kumar-bala/handy-plugin
   ```
2. Install the plugin:
   ```
   codex plugin add handy@handy
   ```
3. On your phone, open **Handy** -> menu -> **My AI subscription** -> switch on **Let my computer connect** -> tap
   **Get code**. You get a 6-character code.
4. Start Codex and say: **"Connect Handy with code ABC123"** (your code). Tap **Allow** on the phone. Done.

Optional: say **"Keep Handy working in the background"** so the bots on your phone can use Codex while Codex is closed.
To update later: `codex plugin marketplace upgrade handy`.

## Claude Code - 4 steps
1. In Claude Code, type: `/plugin marketplace add satish-kumar-bala/handy-plugin`
2. Then: `/plugin install handy@handy`
3. On your phone: **Handy** -> menu -> **My AI subscription** -> **Let my computer connect** -> **Get code**.
4. Tell Claude: **"Connect Handy with code ABC123"** and tap **Allow** on the phone.

To update later: `claude plugin update handy@handy`.

## What it does
Your own AI tool (on your own plan) reads your phone's screen, works in apps and puts replies in **Drafts** for you to
send. It never sends, pays, buys or deletes by itself. It pauses when the computer gets too hot or the battery is low.
Privacy: https://weybig.com/privacy

## Source and licence
- `plugins/handy/handy.mjs` is built from the files in `source/` (`node source/build_plugin.mjs` with the
  dependencies in `source/package.json`).
- Licence: **GNU AGPL-3.0** (see `LICENSE`). You may read, use and change it; if you share a changed version or run
  it as a service, you must publish your changes under the same licence.
- The Handy phone app and Weybig's servers are not part of this repository.

Contact: contact@weybig.com
