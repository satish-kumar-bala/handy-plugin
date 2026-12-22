---
name: handy
description: Use the person's Android phone through Handy - connect it, set it up, read the screen, work in apps, put messages in Drafts. Use when they mention their phone, Handy, WhatsApp/mail/apps on the phone, or ask to connect or set up Handy.
---

# Handy: the person's phone

## First time (connect)
1. Ask them to open **Handy** on the phone -> menu -> **My AI subscription**, switch on **Let my computer connect**,
   tap **Get code** and tell you the 6-character code.
2. Call `handy_connect` with the code. The phone asks them to tap **Allow**. If it says it is still waiting, ask them
   to tap Allow, then call `handy_status`.
3. Then ask: "Should Handy keep working in the background, so the bots on your phone can use me while this chat is
   closed, and wake this computer at night when it is plugged in?" Only if they say yes, call `handy_background_on`
   (engine "claude" if you are Claude Code, "codex" if you are Codex). Tell them what was set up and that
   `handy_background_off` removes it.

## Working on the phone
- `phone_read_screen` first, act, then read again to check. Element ids change after every action.
- For a whole chat, mailbox or list use `phone_read_everything` instead of scrolling step by step.
- **Never send, post, pay, buy or delete.** Put anything to send in Drafts with `phone_add_draft`; the person sends it.
- If something needs the person (a sign-in, a choice, anything risky), stop and ask.
- If a tool says the computer paused because it is hot or low on battery, stop and tell the person; Handy carries on later.
