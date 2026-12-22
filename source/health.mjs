// HANDY computer care: the same idea as on the phone. Before each task, and between every
// phone step the AI takes, check the computer. Too hot -> pause and let it cool; carry on once it is cool again.
// On battery and low -> wait for the charger. No admin rights needed on Windows, Mac or Linux.
import fs from "node:fs";
import os from "node:os";
import { execFile } from "node:child_process";

import path from "node:path";

export const LIMITS = {
  hotC: 95,           // pause at or above this (CPU / thermal zone, Celsius). 90 was too low: laptops read 80-96 in normal work
  coolC: 90,          // carry on once at or below this. 85 was too low: a PC that idles at 88-89
                      // never carried on, so every job waited for ever
  lowBattery: 30,     // on battery and at or below this: wait for the charger
  okBattery: 40,      // ...or carry on once back to this
  macSpeedHot: 80,    // Mac: the system has slowed the CPU to this % or less because of heat
  checkEveryMs: 60000,
  longestPauseMs: 45 * 60000,
};

const run = (cmd, args, ms = 8000) => new Promise((res) => {
  execFile(cmd, args, { timeout: ms, windowsHide: true }, (e, out) => res(e ? "" : String(out)));
});

/** One reading: {tempC|null, onBattery|null, batteryPct|null, macSpeed|null}. Missing readings are null, never guessed. */
export async function readHealth() {
  const h = { tempC: null, onBattery: null, batteryPct: null, macSpeed: null };
  if (process.platform === "win32") {
    const out = await run("powershell", ["-NoProfile", "-NonInteractive", "-Command",
      "$t=$null; try { $t=((Get-Counter '\\Thermal Zone Information(*)\\Temperature' -EA Stop).CounterSamples | Measure-Object CookedValue -Maximum).Maximum } catch {};" +
      "$b=Get-CimInstance Win32_Battery -EA SilentlyContinue | Select-Object -First 1;" +
      "\"$t|$($b.BatteryStatus)|$($b.EstimatedChargeRemaining)\""]);
    const [t, st, pct] = out.trim().split("|");
    if (t && Number(t) > 200) h.tempC = Math.round(Number(t) - 273.15);           // the counter is in Kelvin
    if (st) { h.onBattery = Number(st) === 1; h.batteryPct = pct ? Number(pct) : null; }
  } else if (process.platform === "darwin") {
    const batt = await run("pmset", ["-g", "batt"]);
    if (batt) {
      h.onBattery = /Battery Power/.test(batt);
      const m = batt.match(/(\d+)%/); if (m) h.batteryPct = Number(m[1]);
    }
    const therm = await run("pmset", ["-g", "therm"]);
    const sp = therm.match(/CPU_Speed_Limit\s*=\s*(\d+)/); if (sp) h.macSpeed = Number(sp[1]);
  } else {
    try {
      let max = null;
      for (const z of fs.readdirSync("/sys/class/thermal")) {
        if (!z.startsWith("thermal_zone")) continue;
        const v = Number(fs.readFileSync(`/sys/class/thermal/${z}/temp`, "utf8")) / 1000;
        if (v > 0 && v < 150) max = Math.max(max ?? 0, v);
      }
      if (max !== null) h.tempC = Math.round(max);
    } catch {}
    try {
      for (const p of fs.readdirSync("/sys/class/power_supply")) {
        const type = fs.readFileSync(`/sys/class/power_supply/${p}/type`, "utf8").trim();
        if (type === "Battery") {
          h.batteryPct = Number(fs.readFileSync(`/sys/class/power_supply/${p}/capacity`, "utf8"));
          h.onBattery = fs.readFileSync(`/sys/class/power_supply/${p}/status`, "utf8").trim() === "Discharging";
        }
      }
    } catch {}
  }
  return h;
}

/** Why the computer should rest now, or null. `resting` = it is already resting (needs the lower "cool" level to carry on). */
export function restReason(h, resting = false, L = LIMITS) {
  if (h.tempC !== null && h.tempC >= (resting ? L.coolC + 1 : L.hotC)) return `the computer is hot (${h.tempC}°C)`;
  if (h.macSpeed !== null && h.macSpeed <= (resting ? 99 : L.macSpeedHot)) return `the computer is slowing itself down because of heat`;
  if (h.onBattery && h.batteryPct !== null && h.batteryPct <= (resting ? L.okBattery - 1 : L.lowBattery)) {
    return `the computer is on battery at ${h.batteryPct}%`;
  }
  return null;
}

/**
 * Wait until the computer is fine. Returns {ok:true, waitedMs} or {ok:false, reason} if it did not recover within
 * longestPauseMs. `say` gets one line when a pause starts and when it ends.
 */
/** "Look after my computer" (a switch on the phone). Off = no heat / battery checks at all.
 *  The phone sends it with every job hand-over; it is kept in ~/.handy/care.json. On unless switched off. */
const CARE_FILE = () => path.join(process.env.HANDY_DIR || path.join(os.homedir(), ".handy"), "care.json");
export function careOn() {
  try { return JSON.parse(fs.readFileSync(CARE_FILE(), "utf8")).on !== false; } catch { return true; }
}
export function setCare(on) {
  try { fs.mkdirSync(path.dirname(CARE_FILE()), { recursive: true }); fs.writeFileSync(CARE_FILE(), JSON.stringify({ on: !!on })); } catch {}
}

export async function waitUntilFine({ say = () => {}, read = readHealth, L = LIMITS, sleep, onRest = () => {} } = {}) {
  sleep ||= (ms) => new Promise((r) => setTimeout(r, ms));
  const start = Date.now();
  let why = restReason(await read(), false, L);
  if (!why) return { ok: true, waitedMs: 0 };
  say(`Pausing: ${why}. Handy carries on when it is fine again.`);
  await onRest(why);
  while (Date.now() - start < L.longestPauseMs) {
    await sleep(L.checkEveryMs);
    why = restReason(await read(), true, L);
    if (why) await onRest(why);
    if (!why) {
      say(`Carrying on (paused ${Math.round((Date.now() - start) / 60000)} min).`);
      return { ok: true, waitedMs: Date.now() - start };
    }
  }
  return { ok: false, reason: why };
}

export function describe(h) {
  const parts = [];
  if (h.tempC !== null) parts.push(`${h.tempC}°C`);
  if (h.macSpeed !== null) parts.push(`CPU speed limit ${h.macSpeed}%`);
  if (h.onBattery !== null) parts.push(h.onBattery ? `on battery ${h.batteryPct ?? "?"}%` : `plugged in${h.batteryPct !== null ? ` (${h.batteryPct}%)` : ""}`);
  return parts.join(", ") || `no heat or battery reading on this ${os.platform()} computer`;
}
