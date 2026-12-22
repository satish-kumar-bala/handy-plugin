# Handy plugin

Let your AI tool use Handy on your Android phone: read the screen, work in apps, put replies in Drafts. Works on any network; pauses when the computer gets hot.

## Install
- **Claude Code:** `/plugin marketplace add satish-kumar-bala/handy-plugin`, then `/plugin install handy@handy`.
- **Codex:** `codex plugin marketplace add satish-kumar-bala/handy-plugin`, then `/plugins` in Codex.

You also need the **Handy** app on your Android phone. In Handy: menu -> **My AI subscription** -> **Get code**, then ask
your AI tool to connect Handy with that code.

## What it does
Your own AI tool (on your own plan) reads your phone's screen, works in apps and puts replies in **Drafts** for you to
send. It never sends, pays, buys or deletes by itself. It pauses when the computer gets too hot or the battery is low.

## Source and licence
- `plugins/handy/handy.mjs` is built from the files in `source/` (`node source/build_plugin.mjs` with the
  dependencies in `source/package.json`).
- Licence: **GNU AGPL-3.0** (see `LICENSE`). You may read, use and change it; if you share a changed version or run
  it as a service, you must publish your changes under the same licence.
- The Handy phone app and Weybig's servers are not part of this repository.

Contact: contact@weybig.com
