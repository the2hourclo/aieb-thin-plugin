#!/usr/bin/env node
/**
 * PreToolUse hook: keep an agent out of the folders a Business Brain owner
 * marked private.
 *
 * Why a hook: the rule is already written in AGENTS.md, CLAUDE.md and the map,
 * and in the 2026-12-22 stress test a tidy run still opened a payroll folder.
 *
 * - A tool call aimed at a private path: Claude hosts ask the owner, because the
 *   owner may have asked for that file in this chat. Codex can't ask, so it refuses.
 * - A search or recursive listing from a folder ABOVE a private one: refused with
 *   the fix (search one folder at a time), because it would read private files.
 *
 * It reads shell commands by their words. A script that opens a file by itself is
 * not seen, so this is a safety net for mistakes, not a security boundary.
 * Outside a Business Brain, or with nothing marked private, it does nothing.
 * Every error exits 0 silently.
 */
import path from "node:path";
import { findBrain, privatePaths, readEvent, relativeTo, slash } from "./lib/brain.mjs";

const SHELLS = new Set(["Bash", "PowerShell"]);
const FILE_TOOLS = new Set(["Read", "Edit", "Write", "MultiEdit", "NotebookEdit"]);
// These only print or record words, so a private name in them opens nothing.
const TALKS = new Set(["echo", "printf", "write-output", "write-host", "true", "export", "git"]);

const within = (rel, priv) => rel === priv || rel.startsWith(priv + "/");
const above = (rel, priv) => rel === "" || priv.startsWith(rel + "/");

function segment(pattern) {
  const body = pattern.replace(/[.+^${}()|\\]/g, "\\$&").replace(/\*+/g, ".*").replace(/\?/g, ".");
  try { return new RegExp(`^${body}$`, "i"); } catch { return /$^/; }
}

// Does a path with wildcards reach into the private path?
function globReaches(rel, priv) {
  const want = priv.split("/");
  const have = rel.split("/");
  for (let i = 0; i < want.length; i++) {
    if (have[i] === "**") return true;
    if (have[i] === undefined || !segment(have[i]).test(want[i])) return false;
  }
  return true;
}

function words(text) {
  return [...text.matchAll(/"([^"]*)"|'([^']*)'|((?:\\.|[^\s"'\\]|\\(?=\S))+)/g)]
    .map((m) => m[1] ?? m[2] ?? m[3].replace(/\\ /g, " "));
}

// A heredoc's body is text being saved, so naming a private folder there is fine.
function withoutHeredocs(command) {
  return command.replace(/<<-?\s*(['"]?)([\w-]+)\1([^\n]*)\n[\s\S]*?\n\s*\2(?=\s|$|\))/g, "$3\n");
}

function splitCommands(command) {
  const parts = [];
  let part = "", quote = "";
  for (const ch of command) {
    if (quote) { if (ch === quote) quote = ""; part += ch; continue; }
    if (ch === '"' || ch === "'") { quote = ch; part += ch; continue; }
    if (/[;&|\n(){}]/.test(ch)) { parts.push(part); part = ""; continue; }
    part += ch;
  }
  return [...parts, part].map((p) => p.trim()).filter(Boolean);
}

const EXCLUDES = /(?:--exclude(?:-dir)?[= ]|--ignore[= ]|(?:-g|--glob)[= ]?['"]?!|-not\s+-(?:i?path|i?name)\s+|!\s+-(?:i?path|i?name)\s+|-I\s+|-Exclude\s+)(?:"[^"]*"|'[^']*'|\S+)|-(?:i?path|i?name)\s+(?:"[^"]*"|'[^']*'|\S+)\s+-prune/gi;

function recursive(name, args) {
  if (["rg", "ag", "ack", "find", "tree", "fd"].includes(name)) return true;
  if (/^[efz]?grep$/.test(name)) return args.some((a) => /^-[a-z]*r[a-z]*$/i.test(a) || /^--(dereference-)?recursive$/.test(a));
  if (name === "ls") return args.some((a) => /^-[a-zA-Z]*R/.test(a) || a === "--recursive");
  if (/^(get-childitem|gci|dir|ls)$/.test(name)) return args.some((a) => /^-r(ecurse)?$/i.test(a) || /^\/s$/i.test(a));
  if (/^(cp|zip|tar|du)$/.test(name)) return name !== "cp" || args.some((a) => /^-[a-z]*[ra]/i.test(a));
  return false;
}

// "open" = aimed at a private path, "sweep" = would read through one from above.
function checkShell(command, cwd, brain, priv) {
  let here = cwd;
  let sweep = null;
  for (const raw of splitCommands(withoutHeredocs(command))) {
    const excluded = (raw.match(EXCLUDES) || []).join(" ").toLowerCase();
    const tokens = words(raw.replace(EXCLUDES, " "));
    while (tokens.length && (/^\w+=/.test(tokens[0]) || /^(sudo|time|command|then|do|xargs)$/.test(tokens[0]))) tokens.shift();
    if (!tokens.length) continue;
    const name = slash(tokens[0]).split("/").pop().toLowerCase().replace(/\.exe$/, "");
    const args = tokens.slice(1);
    if (TALKS.has(name) && !/^git$/.test(name)) {
      // still look at where the words are redirected to
      const to = raw.match(/>>?\s*("[^"]+"|'[^']+'|\S+)/);
      args.splice(0, args.length, ...(to ? words(to[1]) : []));
    } else if (name === "git") continue;
    const places = [];
    const isSearch = /^([efz]?grep|rg|ag|ack|select-string|sls)$/.test(name);
    let skipPattern = isSearch && !args.some((a) => /^(-e|-f|--regexp|--file|--files)/.test(a));
    for (const arg of args) {
      if (/^-/.test(arg)) {
        const value = arg.match(/^--?[\w-]+=(.+)$/)?.[1];
        if (value) places.push({ value });
        continue;
      }
      if (skipPattern) { skipPattern = false; continue; }
      places.push({ value: arg.replace(/^[<>]+/, "") });
    }
    let any = false;
    for (const { value } of places) {
      if (!value || value.length > 1000 || /^\w+:\/\//.test(value)) continue;
      const clean = slash(value).replace(/^~(?=\/)/, slash(process.env.HOME || process.env.USERPROFILE || "~"));
      const rel = relativeTo(brain.root, path.resolve(here, clean))?.toLowerCase();
      if (rel === undefined || rel === null) continue;
      any = true;
      for (const p of priv) {
        if (within(rel, p) || (/[*?]/.test(rel) && globReaches(rel, p))) return { kind: "open", path: p };
        if (recursive(name, args) && above(rel, p) && !excludes(excluded, p)) sweep = { kind: "sweep", path: p };
      }
    }
    if (/^(cd|pushd|set-location|sl)$/.test(name)) {
      if (places[0]) here = path.resolve(here, slash(places[0].value));
      continue;
    }
    if (!any && recursive(name, args)) {
      const rel = relativeTo(brain.root, here)?.toLowerCase();
      const piped = /^([efz]?grep|rg|ag|ack)$/.test(name) && new RegExp(`\\|\\s*${name}\\b`).test(command);
      if (rel !== undefined && rel !== null && !piped) {
        for (const p of priv) if (above(rel, p) && !excludes(excluded, p)) sweep = { kind: "sweep", path: p };
      }
    }
  }
  return sweep;
}

function excludes(text, priv) {
  const last = priv.split("/").pop();
  return text.includes(last);
}

export function check(event) {
  const tool = String(event?.tool_name || "");
  const input = event?.tool_input || {};
  const cwd = typeof event?.cwd === "string" && event.cwd ? event.cwd : process.cwd();
  const brain = findBrain(cwd);
  if (!brain) return null;
  const priv = privatePaths(brain);
  if (!priv.length) return null;
  const rel = (p) => relativeTo(brain.root, path.resolve(cwd, slash(p)))?.toLowerCase();
  const opens = (p) => {
    const r = rel(p);
    return typeof r === "string" ? priv.find((x) => within(r, x)) : undefined;
  };

  if (FILE_TOOLS.has(tool)) {
    const hit = opens(input.file_path || input.notebook_path || "");
    return hit ? { kind: "open", path: hit } : null;
  }
  if (tool === "apply_patch") {
    for (const m of String(input.command || "").matchAll(/^\*\*\*\s+(?:(?:Add|Update|Delete) File|Move to):\s*(.+?)\s*$/gim)) {
      const hit = opens(m[1]);
      if (hit) return { kind: "open", path: hit };
    }
    return null;
  }
  if (tool === "Grep" || tool === "Glob") {
    const base = input.path || ".";
    const hit = opens(base);
    if (hit) return { kind: "open", path: hit };
    const from = rel(base);
    if (typeof from !== "string") return null;
    const glob = slash(tool === "Glob" ? input.pattern : input.glob || "").toLowerCase();
    const full = path.isAbsolute(glob) ? rel(glob) : (from ? from + "/" : "") + glob;
    for (const p of priv) {
      if (glob && typeof full === "string" && within(full, p)) return { kind: "open", path: p };
      if (!above(from, p) || (glob.startsWith("!") && excludes(glob, p))) continue;
      const reaches = !glob.includes("/") || globReaches(full, p);
      // Finding a named file (**/INDEX.md) is fine; listing everything is not.
      const lists = glob.includes("/") && glob.split("/").pop().startsWith("*");
      if (reaches && (tool === "Grep" || lists)) return { kind: "sweep", path: p };
    }
    return null;
  }
  if (SHELLS.has(tool)) return checkShell(String(input.command || ""), cwd, brain, priv);
  return null;
}

export function answer(hit, codex) {
  const ask = hit.kind === "open" && !codex;
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: ask ? "ask" : "deny",
      permissionDecisionReason: hit.kind === "open"
        ? ask
          ? `\`${hit.path}\` is marked private in your Business Brain. Allow this only if you asked for it.`
          : `\`${hit.path}\` is marked private in this Business Brain, so it stays closed. Finish the job without it and tell the owner. If they want it used, they can change the "Don't open" list in BUSINESS-MAP.md.`
        : `This would also read \`${hit.path}\`, which the owner marked private. Use BUSINESS-MAP.md to pick the right folder, then search that one folder only.`
    }
  };
}

if (!process.env.AIEB_BRAIN_NO_MAIN) {
  readEvent()
    .then((event) => {
      const hit = check(event);
      if (hit) process.stdout.write(JSON.stringify(answer(hit, Boolean(process.env.PLUGIN_ROOT))));
    })
    .catch(() => {})
    .finally(() => { process.exitCode = 0; });
}
