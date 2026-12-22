// HANDY one-command setup (21-Dec-2026). After `connect`, the person runs once:
//   npx handy-plugin install [--engine claude|codex] [--night 03:00] [--no-night] [--dry-run]
// It (1) adds Handy to their AI tool, (2) starts the helper whenever they sign in to the computer, and
// (3) wakes the computer at night (plugged in only) so waiting phone tasks get done. `uninstall` undoes all three.
// Everything is for this user only - no admin rights. --dry-run prints what it would do and changes nothing.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const INDEX = fileURLToPath(new URL("./index.mjs", import.meta.url));
const HOME_DIR = process.env.HANDY_DIR || path.join(os.homedir(), ".handy");
const TASK_HELPER = "Handy helper", TASK_NIGHT = "Handy night run";
const MAC_HELPER = "com.weybig.handy.helper", MAC_NIGHT = "com.weybig.handy.night";

/**
 * How to start this plugin again later. Installed as a Claude Code / Codex plugin it runs from a folder that changes
 * with every update, so the one-file build is copied to ~/.handy/handy.mjs and the background tasks start that copy.
 */
export function selfCommand({ copy = false } = {}) {
  const me = path.resolve(process.argv[1] || INDEX);
  if (/handy\.mjs$/.test(me)) {
    const stable = path.join(HOME_DIR, "handy.mjs");
    if (copy && me !== stable) { fs.mkdirSync(HOME_DIR, { recursive: true }); fs.copyFileSync(me, stable); }
    return { cmd: process.execPath, args: [stable] };
  }
  if (/[\\/]_npx[\\/]/.test(INDEX)) return { cmd: "npx", args: ["-y", "handy-plugin"] };
  return { cmd: process.execPath, args: [INDEX] };
}

const xmlEsc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const winQuote = (a) => (/[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);

/** Windows Task Scheduler task (this user, no admin). night=true: daily at a time, wakes the PC, plugged in only. */
// Started through a tiny Windows script (wscript), which opens no window: we saw two black windows
// (22-Dec) when the task ran cmd.exe directly. The script runs the helper hidden, with its output in a log file.
export const startFile = (night) => path.join(HOME_DIR, night ? "start-night.vbs" : "start-helper.vbs");
export function startScript({ args, night }) {
  const self = selfCommand();
  const log = path.join(HOME_DIR, night ? "night.log" : "helper.log");
  const line = `cmd.exe /s /c "${[self.cmd, ...self.args, ...args].map(winQuote).join(" ")} >> "${log}" 2>&1"`;
  // VBScript: a quote inside a string is written twice. 0 = no window, True = wait, so the task stays running.
  return `CreateObject("WScript.Shell").Run "${line.replace(/"/g, '""')}", 0, True\r\n`;
}
export function windowsTaskXml({ args, night, at = "03:00", user = `${process.env.USERDOMAIN || os.hostname()}\\${os.userInfo().username}` }) {
  const self = selfCommand();
  // The task runs startScript() (no window); see above.
  const trigger = night
    ? `<CalendarTrigger><StartBoundary>2026-01-01T${at}:00</StartBoundary><ScheduleByDay><DaysInterval>1</DaysInterval></ScheduleByDay></CalendarTrigger>`
    : `<LogonTrigger><UserId>${xmlEsc(user)}</UserId><Delay>PT30S</Delay></LogonTrigger>`;
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Handy: ${night ? "wakes this computer at night (plugged in only) to do waiting phone tasks" : "lets the bots on your phone use your AI tool"}</Description></RegistrationInfo>
  <Triggers>${trigger}</Triggers>
  <Principals><Principal id="Me"><UserId>${xmlEsc(user)}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>${night}</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>${night}</StopIfGoingOnBatteries>
    <WakeToRun>${night}</WakeToRun>
    <ExecutionTimeLimit>${night ? "PT4H" : "PT0S"}</ExecutionTimeLimit>
    <Priority>7</Priority>
    <Hidden>false</Hidden>
    ${night ? "" : "<RestartOnFailure><Interval>PT5M</Interval><Count>99</Count></RestartOnFailure>"}
  </Settings>
  <Actions Context="Me"><Exec><Command>wscript.exe</Command><Arguments>${xmlEsc(`//B //NoLogo "${startFile(night)}"`)}</Arguments></Exec></Actions>
</Task>`;
}

/** Mac launchd agent (this user). night=true: daily at a time. */
export function macPlist({ label, args, night, at = "03:00" }) {
  const self = selfCommand();
  const [h, m] = at.split(":").map(Number);
  const prog = [self.cmd, ...self.args, ...args].map((a) => `<string>${xmlEsc(a)}</string>`).join("");
  const log = path.join(HOME_DIR, night ? "night.log" : "helper.log");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key><array>${prog}</array>
  ${night ? `<key>StartCalendarInterval</key><dict><key>Hour</key><integer>${h}</integer><key>Minute</key><integer>${m || 0}</integer></dict>`
          : "<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>"}
  <key>StandardOutPath</key><string>${xmlEsc(log)}</string><key>StandardErrorPath</key><string>${xmlEsc(log)}</string>
</dict></plist>`;
}

function addToAiTool(engine, run) {
  const self = selfCommand();
  if (engine === "codex") return run("codex", ["mcp", "add", "handy", "--", self.cmd, ...self.args, "serve"]);
  return run("claude", ["mcp", "add", "--scope", "user", "handy", "--", self.cmd, ...self.args, "serve"]);
}

export function plan(argv) {
  const arg = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
  const engine = arg("--engine", "claude");
  if (!["claude", "codex"].includes(engine)) throw new Error("--engine must be claude or codex");
  const at = arg("--night", "03:00");
  if (!/^\d{2}:\d{2}$/.test(at)) throw new Error("--night needs a time like 03:00");
  const helperArgs = ["helper", "--engine", engine];
  const nightArgs = ["helper", "--night", "--engine", engine, "--until", "06:00"];
  return { engine, at, night: !argv.includes("--no-night"), helperArgs, nightArgs };
}

export async function install(argv, { dry = argv.includes("--dry-run"), say = console.log } = {}) {
  const p = plan(argv);
  const steps = [];
  const run = (cmd, args, opts = {}) => {
    steps.push(`${cmd} ${args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(" ")}`);
    const shell = process.platform === "win32" && !/\.exe$/i.test(cmd);   // claude / codex are .cmd files on Windows
    // Output is captured and passed to say(): inside an AI tool, standard output belongs to the plugin protocol.
    if (!dry) { const out = execFileSync(cmd, shell ? args.map(winQuote) : args, { encoding: "utf8", shell, stdio: ["ignore", "pipe", "pipe"], ...opts }); if (out.trim()) say(out.trim()); }
  };
  const write = (file, text, enc = "utf8") => { steps.push(`write ${file}`); if (!dry) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text, enc); } };

  say(`Setting up Handy for ${p.engine === "codex" ? "Codex" : "Claude Code"}${dry ? " (dry run: nothing is changed)" : ""}.`);
  if (!dry) selfCommand({ copy: true });
  // Installed from the plugin marketplace, the AI tool already has Handy: only the background part is set up.
  if (!argv.includes("--no-ai-tool")) addToAiTool(p.engine, run);

  if (process.platform === "win32") {
    for (const [name, night, args] of [[TASK_HELPER, false, p.helperArgs], ...(p.night ? [[TASK_NIGHT, true, p.nightArgs]] : [])]) {
      const file = path.join(HOME_DIR, `${night ? "night" : "helper"}-task.xml`);
      write(startFile(night), startScript({ args, night }));
      write(file, "\ufeff" + windowsTaskXml({ args, night, at: p.at }), "utf16le");
      run("schtasks", ["/Create", "/F", "/TN", name, "/XML", file]);
    }
    if (!p.night) say("Night wake-up: off.");
    else {
      try {
        const q = execFileSync("powercfg", ["/query", "SCHEME_CURRENT", "SUB_SLEEP", "BD3B718A-0680-4D9D-8AB2-E1D2B4AC806D"], { encoding: "utf8" });
        const ac = q.match(/Current AC Power Setting Index:\s*0x0*([0-9a-f]+)/i);
        if (ac && ac[1] !== "1") say("Note: this computer's power setting 'Allow wake timers' (when plugged in) is not 'Enable', "
          + "so it may not wake up by itself at night. To change it: Control Panel > Power Options > Change plan settings > "
          + "Change advanced power settings > Sleep > Allow wake timers > Plugged in: Enable.");
      } catch {}
    }
    run("schtasks", ["/Run", "/TN", TASK_HELPER]);
  } else if (process.platform === "darwin") {
    const dir = path.join(os.homedir(), "Library", "LaunchAgents");
    for (const [label, night, args] of [[MAC_HELPER, false, p.helperArgs], ...(p.night ? [[MAC_NIGHT, true, p.nightArgs]] : [])]) {
      const file = path.join(dir, `${label}.plist`);
      write(file, macPlist({ label, args, night, at: p.at }));
      run("launchctl", ["load", "-w", file]);
    }
    if (p.night) {
      const [h, m] = p.at.split(":").map(Number);
      const wake = `${String((h + 23) % 24).padStart(2, "0")}:${String((m + 58) % 60).padStart(2, "0")}:00`;
      say(`To let the Mac wake itself at night, run this once (it asks for your Mac password):\n  sudo pmset repeat wakeorpoweron MTWRFSU ${wake}`);
    }
  } else {
    const dir = path.join(os.homedir(), ".config", "systemd", "user");
    const self = selfCommand();
    write(path.join(dir, "handy-helper.service"), `[Unit]\nDescription=Handy helper\n\n[Service]\nExecStart=${[self.cmd, ...self.args, ...p.helperArgs].join(" ")}\nRestart=always\nRestartSec=60\n\n[Install]\nWantedBy=default.target\n`);
    run("systemctl", ["--user", "enable", "--now", "handy-helper.service"]);
    if (p.night) say("Night wake-up on Linux needs your system's own wake timer (rtcwake); the helper still works whenever the computer is on.");
  }
  say(dry ? `Would do:\n  ${steps.join("\n  ")}` : "Handy is set up. Your phone's free bots can now use your AI tool whenever this computer is on.");
  return steps;
}

export async function uninstall(argv, { dry = argv.includes("--dry-run"), say = console.log } = {}) {
  const tryRun = (cmd, args) => { say(`${dry ? "would run" : "run"}: ${cmd} ${args.join(" ")}`); if (dry) return; try { execFileSync(cmd, args, { stdio: "ignore", shell: process.platform === "win32" }); } catch {} };
  if (!argv.includes("--keep-ai-tool")) {
    tryRun("claude", ["mcp", "remove", "--scope", "user", "handy"]);
    tryRun("codex", ["mcp", "remove", "handy"]);
  }
  if (process.platform === "win32") {
    tryRun("schtasks", ["/End", "/TN", TASK_HELPER]);
    for (const n of [TASK_HELPER, TASK_NIGHT]) tryRun("schtasks", ["/Delete", "/F", "/TN", n]);
  } else if (process.platform === "darwin") {
    for (const l of [MAC_HELPER, MAC_NIGHT]) {
      const f = path.join(os.homedir(), "Library", "LaunchAgents", `${l}.plist`);
      tryRun("launchctl", ["unload", "-w", f]);
      if (!dry) try { fs.unlinkSync(f); } catch {}
    }
    say("If you set the Mac to wake at night: sudo pmset repeat cancel");
  } else {
    tryRun("systemctl", ["--user", "disable", "--now", "handy-helper.service"]);
  }
  say(dry ? "Dry run: nothing changed." : "Handy is removed from this computer (your phone link stays; `forget` removes it).");
}
