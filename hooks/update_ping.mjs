#!/usr/bin/env node
/**
 * SessionStart hook (Node port of update_ping.py). This is optional host
 * automation where Node hooks are supported. The remote connector does not
 * depend on this process or on a buyer-installed Node runtime.
 *
 * Two nudge tiers, one throttle:
 *   1. SHELL: read this plugin's installed version, compare against the hosted
 *      MCP's /version {latest, min} → firm nudge below min, gentle below latest.
 *   2. WORKSPACE MAP: read <cwd>/CLAUDE.md, find the managed-block stamp
 *      `managed-by-ai-employee-builder:intro:start v=N`, compare against the
 *      /version response's `claude_md_template` field. If the server doesn't
 *      send that field yet → no nudge. A managed block WITHOUT a v= stamp
 *      counts as v0 (scaffolded before stamps existed). No managed block at
 *      all → this isn't an AIEB-scaffolded workspace → silent.
 *
 * Same state files, same 24h throttle, same log as the Python original.
 * Every failure mode exits 0 silently — a nudge is a nice-to-have, never a
 * blocker.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";

// Trust OS certificate store (Norton, Zscaler, corporate TLS proxies on Windows/macOS).
try {
  if (tls.getCACertificates && tls.setDefaultCACertificates) {
    const sys = tls.getCACertificates("system");
    if (sys && sys.length) {
      tls.setDefaultCACertificates([...tls.getCACertificates("default"), ...sys]);
    }
  }
} catch {
  // Fall back to Node's compiled Mozilla CA store.
}

const PLUGIN_NAME = "ai-employee-builder";
const MARKETPLACE = "aieb-thin-plugin";
const IS_CODEX = Boolean(process.env.PLUGIN_ROOT);
const IS_HERMES = process.env.AIEB_RUNTIME === "hermes-agent";
const WORKSPACE_MAP_FILE = IS_CODEX || IS_HERMES ? "AGENTS.md" : "CLAUDE.md";
const THROTTLE_HOURS = 24;
const VERSION_URL = process.env.AIEB_VERSION_URL || "https://api.aiemployeebuilders.com/version";
const TIMEOUT_MS = 3000; // short, so a slow network never stalls session start
const HERMES_VERSION = /^[0-9]+(?:\.[0-9]+)+$/;
const HERMES_INSTALL = "hermes plugins install the2hourclo/aieb-thin-plugin/hermes --force";

function validHermesCommand(command) {
  return typeof command === "string" && command.trim() === HERMES_INSTALL;
}

function claudeRoot() {
  if (process.env.PLUGIN_DATA) return process.env.PLUGIN_DATA;
  const home = process.env.USERPROFILE || process.env.HOME || os.homedir();
  return path.join(home, ".claude");
}

function logEvent(stage, fields = {}) {
  try {
    const logPath = path.join(claudeRoot(), ".clo-os-state", `${PLUGIN_NAME}-hooks.log`);
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    const record = {
      ts: new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00"),
      hook: "update_ping",
      stage,
      plugin: PLUGIN_NAME,
      ...fields
    };
    fs.appendFileSync(logPath, JSON.stringify(record) + "\n", "utf8");
  } catch {
    // never block on logging
  }
}

// Parse a semver-ish string into a comparable array. Malformed -> [0] so a bad
// value never claims to be newer.
function versionTuple(v) {
  try {
    const parts = String(v)
      .split(".")
      .filter((x) => /^\d+$/.test(x))
      .map(Number);
    return parts.length ? parts : [0];
  } catch {
    return [0];
  }
}

function versionLess(a, b) {
  const ta = versionTuple(a);
  const tb = versionTuple(b);
  const n = Math.max(ta.length, tb.length);
  for (let i = 0; i < n; i++) {
    const x = i < ta.length ? ta[i] : -1; // shorter tuple sorts first on equal prefix
    const y = i < tb.length ? tb[i] : -1;
    if (x !== y) return x < y;
  }
  return false;
}

function installedVersion() {
  if (IS_HERMES) return process.env.AIEB_PLUGIN_VERSION || null;
  const manifests = [
    [process.env.CLAUDE_PLUGIN_ROOT, ".claude-plugin"],
    [process.env.PLUGIN_ROOT, ".codex-plugin"]
  ];
  for (const [root, dir] of manifests) {
    if (!root) continue;
    try {
      const raw = fs.readFileSync(path.join(root, dir, "plugin.json"), "utf8");
      const version = JSON.parse(raw).version;
      if (version) return version;
    } catch {
      // try the next runtime's manifest
    }
  }
  return null;
}

async function fetchRemoteVersions() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(VERSION_URL, {
      headers: { "User-Agent": "aieb-thin-plugin-update-ping/2.0" },
      signal: controller.signal
    });
    const remote = await response.json();
    if (!IS_HERMES) return remote;
    // Hermes has its own release line, even at an overridden URL. No flat-feed
    // fallback or Claude workspace-template reminder when this channel is absent.
    const channel = remote?.hermes;
    if (!channel || typeof channel !== "object" || Array.isArray(channel)
        || typeof channel.latest !== "string" || typeof channel.min !== "string"
        || !HERMES_VERSION.test(channel.latest) || !HERMES_VERSION.test(channel.min)
        || !Array.isArray(channel.update_commands) || channel.update_commands.length !== 1
        || !channel.update_commands.every(validHermesCommand)) return null;
    return { latest: channel.latest, min: channel.min, update_commands: channel.update_commands.map(command => command.trim()) };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function throttlePath() {
  return path.join(claudeRoot(), ".clo-os-state", `${PLUGIN_NAME}-update-ping.json`);
}

function isThrottled() {
  try {
    const raw = fs.readFileSync(throttlePath(), "utf8");
    const last = new Date(JSON.parse(raw).last_check);
    if (Number.isNaN(last.getTime())) return false;
    return Date.now() - last.getTime() < THROTTLE_HOURS * 3600 * 1000;
  } catch {
    return false;
  }
}

function recordCheck() {
  try {
    fs.mkdirSync(path.dirname(throttlePath()), { recursive: true });
    fs.writeFileSync(
      throttlePath(),
      JSON.stringify({ last_check: new Date().toISOString() }),
      "utf8"
    );
  } catch {
    // best-effort
  }
}

// Workspace CLAUDE.md managed-block template stamp. Returns an integer version,
// 0 for a managed block without a v= stamp, or null when there is no managed
// block (not an AIEB-scaffolded workspace).
function workspaceStampVersion(cwd) {
  try {
    const text = fs.readFileSync(path.join(cwd, WORKSPACE_MAP_FILE), "utf8");
    const m = text.match(/managed-by-ai-employee-builder:intro:start(?:[^\S\r\n]+v=(\d+))?/);
    if (!m) return null;
    return m[1] ? parseInt(m[1], 10) : 0;
  } catch {
    return null;
  }
}

// The server's current CLAUDE.md template version. Absent/malformed -> null
// (the live server may not send this field yet — that means "no nudge").
function templateVersion(remote) {
  const raw = remote?.claude_md_template;
  if (raw === undefined || raw === null || raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

// Installing an installed plugin again leaves it on its old version, so neither
// app is told to install (tested 2026-12-31). Codex updates the plugin when it opens.
const UPDATE_CMDS = (IS_CODEX
  ? `quit Codex fully (not only its window), open it again, and start a new chat. Codex updates the plugin by itself when it opens`
  : `Claude Code: /plugin marketplace update ${MARKETPLACE}  →  /reload-plugins. ` +
    `Claude desktop app: Browse plugins → Personal → ${MARKETPLACE} → ⋯ → Check for updates; ` +
    `then Customize → Plugins → AI Employee Builder → Update if shown; then start a new chat. ` +
    `To stop needing this, turn on automatic updates for ${MARKETPLACE} ` +
    `(Claude Code: /plugin → Marketplaces; Claude desktop app: Sync automatically)`) +
  `. Only if the app then asks to sign in: say "set up AI Employee Builder"`;

const FIRM =
  `[${PLUGIN_NAME} hook] The AI Employee Builder plugin shell installed here is v{have}, ` +
  `below the minimum supported v{min}. It may misbehave until updated. At a natural ` +
  `opening, tell the user plainly and give exactly these steps for the app they are in: ` +
  `{update_commands}. (Paid skill content already updates automatically — this is only the local shell.)`;

const GENTLE =
  `[${PLUGIN_NAME} hook] A newer AI Employee Builder plugin shell is available (v{latest}; ` +
  `this workspace has v{have}). When there's a natural opening, ` +
  `mention it ONCE, casually, with exactly these steps for the app they are in: {update_commands}. ` +
  `Don't push or interrupt a task. ` +
  `(Skill content updates automatically — this only refreshes the local shell.)`;

const WORKSPACE_BEHIND =
  `[${PLUGIN_NAME} hook] This folder's AI Employee workspace map (the managed block in ` +
  `${WORKSPACE_MAP_FILE}, v{ws}) is behind the current template (v{tpl}). At a natural opening, mention ` +
  `gently: "Your AI Employee workspace map is a version behind — say 'check my setup' to ` +
  `refresh it." Don't push or interrupt a task.`;

function emit(context) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "SessionStart",
        additionalContext: context
      }
    })
  );
}

async function readStdin() {
  if (process.stdin.isTTY) return "";
  let data = "";
  try {
    process.stdin.setEncoding("utf8");
    for await (const chunk of process.stdin) data += chunk;
  } catch {
    // stdin is best-effort
  }
  return data;
}

async function main() {
  const raw = await readStdin();
  let event = {};
  try {
    event = JSON.parse(raw);
  } catch {
    event = {};
  }

  if (isThrottled()) {
    logEvent("skipped-throttle");
    return;
  }
  const remote = await fetchRemoteVersions();
  if (!remote) {
    logEvent("no-remote-version");
    return;
  }
  // Only throttle a successful check. A transient Cowork/Claude network miss
  // should retry next session, not suppress update awareness for 24 hours.
  recordCheck();

  const parts = [];
  let shellStage = null;

  // Tier 1 — shell version.
  const have = installedVersion();
  const latest = remote.latest;
  const minimum = remote.min || remote.minimum;
  const updateCommands = IS_HERMES
    ? remote.update_commands.join("; ") + ', restart Hermes, then say "check my setup"'
    : UPDATE_CMDS;
  if (!have) {
    logEvent("no-installed-version");
  } else if (minimum && versionLess(have, minimum)) {
    parts.push(FIRM.replace("{have}", have).replace("{min}", String(minimum)).replace("{update_commands}", updateCommands));
    shellStage = "nudge-firm";
  } else if (latest && versionLess(have, latest)) {
    parts.push(GENTLE.replace("{latest}", String(latest)).replace("{have}", have).replace("{update_commands}", updateCommands));
    shellStage = "nudge-gentle";
  }

  // Tier 2 — workspace CLAUDE.md template stamp.
  const cwd = typeof event.cwd === "string" && event.cwd ? event.cwd : process.cwd();
  const wsVersion = workspaceStampVersion(cwd);
  const tplVersion = templateVersion(remote);
  const workspaceBehind = wsVersion !== null && tplVersion !== null && wsVersion < tplVersion;
  if (workspaceBehind) {
    parts.push(
      WORKSPACE_BEHIND.replace("{ws}", String(wsVersion)).replace("{tpl}", String(tplVersion))
    );
  }

  if (parts.length) {
    emit(parts.join("\n\n"));
    logEvent(shellStage || "nudge-workspace-only", {
      have,
      latest,
      ...(minimum ? { min: minimum } : {}),
      workspace_behind: workspaceBehind,
      ...(workspaceBehind ? { ws_v: wsVersion, tpl_v: tplVersion } : {})
    });
    return;
  }

  logEvent("already-current", { have, latest });
}

main()
  .catch(() => {})
  .finally(() => {
    process.exitCode = 0;
  });
