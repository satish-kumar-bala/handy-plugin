// HANDY transport (21-Dec-2026): how the computer reaches the phone.
//  1. Same Wi-Fi: straight to the phone (http://<phone>:47811) - nothing goes through any server.
//  2. Any other network (mobile data, office, another Wi-Fi): through the Handy meeting point, a small WebSocket
//     relay that only passes the messages between the two. The phone still checks this computer's key every time.
// Messages bigger than one WebSocket frame are sent in parts both ways (the meeting point takes 32 KB a frame).
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Link log (22-Dec): one timestamped line per link event, kept small (last ~2 MB). No content and no keys:
// the request path, a short id, the answer status and how long it took. ~/.handy/link.log
const LOG = path.join(process.env.HANDY_DIR || path.join(os.homedir(), ".handy"), "link.log");
export function linkLog(ev, f = {}) {
  try {
    if (process.env.HANDY_NO_LINK_LOG === "1") return;
    try { if (fs.statSync(LOG).size > 2e6) fs.renameSync(LOG, LOG + ".old"); } catch {}
    fs.appendFileSync(LOG, `${new Date().toISOString()} ${ev} ${JSON.stringify(f)}\n`);
  } catch {}
}

export const LINK_URL = process.env.HANDY_LINK_URL || "wss://n2fwewiebi.execute-api.ap-south-1.amazonaws.com/prod";
export const PART = 12000;   // characters of JSON text per part (escaping can double it; stays under 32 KB)

/** Split one message into the frames to send. */
export function toParts(id, msg) {
  const text = JSON.stringify(msg);
  if (text.length <= PART) return [msg];
  const n = Math.ceil(text.length / PART);
  return Array.from({ length: n }, (_, i) => ({ id, part: i, of: n, data: text.slice(i * PART, (i + 1) * PART) }));
}

/** Put parts back together. Returns the whole message once every part is in, else null. */
export function joinParts(store, key, m) {
  if (m.part === undefined) return m;
  const got = store.get(key) || { of: m.of, parts: [], at: Date.now() };
  got.parts[m.part] = m.data;
  store.set(key, got);
  if (got.parts.filter((x) => x !== undefined).length < got.of) return null;
  store.delete(key);
  return JSON.parse(got.parts.join(""));
}

/** One open line to the meeting point (kept open while the helper or plugin runs). */
export class MeetingPoint {
  constructor({ link, code, url = LINK_URL }) {
    this.url = `${url}?role=pc&${code ? `code=${code}` : `link=${link}`}`;
    this.pending = new Map();
    this.parts = new Map();
    this.ws = null;
  }

  async open() {
    if (this.ws && this.ws.readyState === 1) return;
    this.ws = await new Promise((res, rej) => {
      const w = new WebSocket(this.url);
      const t = setTimeout(() => { try { w.close(); } catch {} rej(new Error("The Handy meeting point did not answer.")); }, 15000);
      w.onopen = () => { clearTimeout(t); linkLog("line-open"); res(w); };
      w.onerror = () => { clearTimeout(t); linkLog("line-fail"); rej(new Error("This computer could not join your phone (wrong or old code, or the phone was never connected).")); };
    });
    this.ws.onmessage = (e) => this.onMessage(e.data);
    this.ws.onclose = (e) => {
      linkLog("line-closed", { code: e?.code, waiting: [...this.pending.keys()].map((k) => k.slice(0, 8)) });
      this.ws = null;
      for (const [, p] of this.pending) p.reject(new Error("Lost the line to your phone."));
      this.pending.clear();
    };
    this.ping = setInterval(() => { try { this.ws?.send(JSON.stringify({ ping: 1 })); } catch {} }, 5 * 60000);
    this.ping.unref?.();
  }

  onMessage(data) {
    let m;
    try { m = JSON.parse(String(data)); } catch { return; }
    if (m.offline) {
      const p = this.pending.get(m.id);
      linkLog("phone-offline", { id: String(m.id || "").slice(0, 8) });
      if (p) { this.pending.delete(m.id); p.reject(new Error("Your phone is not online. Open Handy on the phone and switch on 'My AI subscription'.")); }
      return;
    }
    if (!m.msg) return;
    if (m.msg.phoneBack) {   // the phone got a new line: questions held on its old line will never be answered
      const lost = [...this.pending.entries()].filter(([, p]) => p.path === "/task_next");
      linkLog("phone-back", { asking: lost.map(([k]) => k.slice(0, 8)) });
      for (const [k, p] of lost) { this.pending.delete(k); p.reject(new Error("Your phone reconnected.")); }
      return;
    }
    const whole = joinParts(this.parts, `r${m.msg.id}`, m.msg);
    if (!whole) return;
    const p = this.pending.get(whole.id);
    if (!p) { linkLog("late-answer", { id: String(whole.id).slice(0, 8), status: whole.status }); return; }
    this.pending.delete(whole.id);
    p.resolve(whole);
  }

  /** Same shape as a direct call: resolves to the phone's JSON answer, rejects with the phone's error. */
  async request(path, body, key, ms = 60000) {
    await this.open();
    const id = crypto.randomUUID(), sid = id.slice(0, 8), t0 = Date.now();
    linkLog("ask", { id: sid, path, wait: body?.wait });
    const answer = new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.pending.delete(id); linkLog("no-answer", { id: sid, path, after: Date.now() - t0 }); reject(new Error("Your phone did not answer in time.")); }, ms);
      this.pending.set(id, { path, resolve: (v) => { clearTimeout(t); linkLog("answer", { id: sid, path, status: v?.status, ms: Date.now() - t0, task: !!v?.json?.task }); resolve(v); },
        reject: (e) => { clearTimeout(t); linkLog("failed", { id: sid, path, why: String(e?.message || e).slice(0, 80), ms: Date.now() - t0 }); reject(e); } });
    });
    for (const part of toParts(id, { id, path, body, key })) this.ws.send(JSON.stringify({ to: "phone", msg: part }));
    const r = await answer;
    if (r.status >= 400) throw new Error(r.json?.error || `phone answered ${r.status}`);
    return r.json;
  }

  close() { clearInterval(this.ping); try { this.ws?.close(); } catch {} this.ws = null; }
}
