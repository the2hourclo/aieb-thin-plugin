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
import fs from "node:fs";
import path from "node:path";
import { findBrain, privatePaths, readEvent, relativeTo, slash } from "./lib/brain.mjs";

const SHELLS = new Set(["Bash", "PowerShell"]);
const FILE_TOOLS = new Set(["Read", "Edit", "Write", "MultiEdit", "NotebookEdit"]);
// These only print or record words, so a private name in them opens nothing.
const TALKS = new Set(["echo", "printf", "write-output", "write-host", "true", "export", "git"]);

const within = (rel, priv) => rel === priv || rel.startsWith(priv + "/");
const above = (rel, priv) => rel === "" || priv.startsWith(rel + "/");

function segment(pattern) {
  const body = pattern.replace(/[.+^${}()|\\]/g, "\\$&").replace(/\[!/g, "[^").replace(/\*+/g, ".*").replace(/\?/g, ".");
  try { return new RegExp(`^${body}$`, "i"); } catch { return /$^/; }
}

// "{a,b}/c" -> ["a/c", "b/c"], capped so a long pattern can't stall the hook.
function braces(glob) {
  let list = [glob];
  while (list.length < 64 && list.some((g) => /\{[^{}]*\}/.test(g))) {
    list = list.flatMap((g) => {
      const m = g.match(/^([\s\S]*?)\{([^{}]*)\}([\s\S]*)$/);
      return m ? m[2].split(",").map((x) => m[1] + x + m[3]) : [g];
    });
  }
  return list.map((g) => g.replace(/\{[^{}]*\}/g, "*"));
}

// Can a path with wildcards match the private path or something inside it?
// "named" = the part that meets the private name has letters of its own
// (private-*), "wild" = only * or ** gets there, null = it can't.
function reach(glob, priv) {
  const want = priv.split("/");
  const go = (have, i) => {
    if (i === want.length) return null;
    if (!have.length) return null;
    const [first, ...rest] = have;
    if (first === "**") return go(rest, i) === "named" || (i + 1 < want.length && go(have, i + 1) === "named") ? "named" : "wild";
    if (!segment(first).test(want[i])) return null;
    if (i + 1 < want.length) return go(rest, i + 1);
    return /[^*?]/.test(first) ? "named" : "wild";
  };
  const found = braces(glob).map((g) => go(g.split("/").filter((x) => x && x !== "."), 0));
  return found.includes("named") ? "named" : found.includes("wild") ? "wild" : null;
}

// Shell words, with quoted and unquoted pieces joined: --glob='!x y' is one word.
function words(text) {
  const out = [];
  let word = null, quote = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) { if (ch === quote) quote = ""; else word += ch; continue; }
    if (ch === '"' || ch === "'") { quote = ch; word ??= ""; continue; }
    if (ch === "\\" && /["' ]/.test(text[i + 1] || "")) { word = (word ?? "") + text[++i]; continue; }
    if (/\s/.test(ch)) { if (word !== null) out.push(word); word = null; continue; }
    word = (word ?? "") + ch;
  }
  if (word !== null) out.push(word);
  return out;
}

// A heredoc's body is text being saved, so naming a private folder there is fine.
function withoutHeredocs(command) {
  return command.replace(/<<-?\s*(['"]?)([\w-]+)\1([^\n]*)\n[\s\S]*?\n\s*\2(?=\s|$|\))/g, "$3\n");
}

function splitCommands(command) {
  const parts = [];
  let part = "", quote = "";
  // {a,b} is part of a word; other braces group commands.
  const list = new Set();
  for (const m of command.matchAll(/\{[^\s{}]*,[^\s{}]*\}/g)) list.add(m.index).add(m.index + m[0].length - 1);
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) { if (ch === quote) quote = ""; part += ch; continue; }
    if (ch === '"' || ch === "'") { quote = ch; part += ch; continue; }
    if (/[;&|\n(){}]/.test(ch) && !list.has(i)) { parts.push(part); part = ""; continue; }
    part += ch;
  }
  return [...parts, part].map((p) => p.trim()).filter(Boolean);
}

// Options whose value is the next word, so that word is not a folder to search.
const GREP = { short: "ABCmefdD", long: "after-context before-context context max-count regexp file include exclude exclude-dir exclude-from label binary-files directories devices group-separator" };
const TAKES = {
  rg: { short: "gtTABCmefjMEdr", long: "glob iglob type type-not type-add type-clear after-context before-context context max-count regexp file threads max-columns encoding max-depth maxdepth replace sort sortr color colors engine max-filesize path-separator ignore-file pre pre-glob context-separator field-match-separator field-context-separator dfa-size-limit regex-size-limit" },
  grep: GREP, egrep: GREP, fgrep: GREP, zgrep: GREP,
  ag: { short: "ABCmGgp", long: "after before context max-count file-search-regex ignore ignore-dir depth path-to-ignore pager workers" },
  ack: { short: "ABCmg", long: "after-context before-context context max-count type ignore-dir ignore-file match output pager" },
  fd: { short: "dtEeSocj", long: "max-depth min-depth exact-depth type exclude extension size owner color threads changed-within changed-before ignore-file format max-results" },
  tree: { short: "LIPoHT", long: "filelimit charset timefmt sort" },
  du: { short: "dBt", long: "max-depth exclude exclude-from block-size threshold time-style" },
  ls: { short: "ITw", long: "ignore hide block-size color format sort time time-style width" },
  tar: { short: "", long: "exclude exclude-from" },
  zip: { short: "", long: "" }
};
const FIND_VALUES = /^-(i?name|i?path|i?wholename|i?regex|i?lname|type|xtype|(max|min)depth|[acm](time|min)|a?newer|cnewer|newer\w\w|size|user|group|uid|gid|perm|printf|fprintf|fprint|fls|fstype|links|inum|samefile|regextype)$/;
const PS_NAMES = /^(get-childitem|gci|dir|ls|select-string|sls)$/;
const PS_VALUES = /^-(filter|include|exclude|depth|attributes|erroraction|ea|pattern|context|encoding|culture)$/i;
const PATTERN_FIRST = /^([efz]?grep|rg|ag|ack|fd|select-string|sls)$/;

// Sorts a command's words into the places it works on, the globs that narrow a
// search, and what it leaves out ("dir" / "file" = only leaves out that kind).
function parse(name, args) {
  const places = [], values = [], globs = [], left = [];
  let pattern = PATTERN_FIRST.test(name);
  if (name === "find") {
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (/^-(exec|execdir|ok|okdir)$/.test(arg)) break;
      if (!FIND_VALUES.test(arg)) { if (!/^(-.*|!|\\!|,|\\)$/.test(arg)) places.push(arg); continue; }
      const value = args[++i] || "";
      const not = /^(-not|\\?!)$/.test(args[i - 2] || "");
      if (/^-i?(name|path|wholename)$/.test(arg)) {
        if (args[i + 1] === "-prune") left.push({ value });
        // -not alone still walks inside a folder, unless its path pattern ends in *
        else if (not) left.push({ value, only: /path|wholename/.test(arg) && /\*$/.test(value) ? undefined : "file" });
      }
    }
    return { places, values, globs, left };
  }
  const takes = TAKES[name];
  const longs = takes ? takes.long.split(" ") : [];
  const use = (opt, value) => {
    if (/^(e|regexp|match|pattern)$/.test(opt) && PATTERN_FIRST.test(name) && name !== "fd") pattern = false;
    else if (/^(f|file)$/.test(opt) && /grep$|^rg$/.test(name)) { pattern = false; values.push(value); }
    else if (name === "rg" && /^(g|glob|iglob)$/.test(opt)) value.startsWith("!") ? left.push({ value: value.slice(1) }) : globs.push(value);
    else if (opt === "exclude-dir" || opt === "ignore-dir") left.push({ value, only: "dir" });
    else if (opt === "exclude") left.push({ value, only: /grep$/.test(name) || PS_NAMES.test(name) ? "file" : undefined });
    else if (opt === "ignore" || (opt === "I" && /^(tree|ls)$/.test(name)) || (opt === "E" && name === "fd")) value.split("|").forEach((v) => left.push({ value: v }));
  };
  const loose = []; // words that belong to no option: the pattern first, then places
  let ended = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (ended || !/^-./.test(arg)) {
      loose.push(arg);
      continue;
    }
    if (arg === "--") { ended = true; continue; }
    if (PS_NAMES.test(name) && /^-(literal)?path$/i.test(arg)) { places.push(...(args[++i] || "").split(",")); continue; }
    if (PS_NAMES.test(name) && PS_VALUES.test(arg)) { use(arg.slice(1).toLowerCase(), args[++i] || ""); continue; }
    const long = arg.match(/^--([\w-]+)(?:=([\s\S]*))?$/);
    if (long) {
      if (long[1] === "files" && name === "rg") pattern = false;
      if (longs.includes(long[1])) use(long[1], long[2] ?? args[++i] ?? "");
      else if (long[2]) values.push(long[2]);
      continue;
    }
    const attached = arg.match(/^-[\w-]+=(.+)$/)?.[1];
    if (attached && !takes) { values.push(attached); continue; }
    for (let c = 1; takes && c < arg.length; c++) {
      if (!takes.short.includes(arg[c])) continue;
      use(arg[c], c + 1 < arg.length ? arg.slice(c + 1).replace(/^=/, "") : args[++i] ?? "");
      break;
    }
  }
  places.push(...(pattern ? loose.slice(1) : loose));
  return { places, values, globs, left };
}

// Is the WHOLE private path left out? "!private/*.pdf" still reads the rest of it.
function leftOut({ value, only }, priv, base, isFolder) {
  if (only === (isFolder ? "file" : "dir")) return false;
  if (base && !priv.startsWith(base + "/")) return false;
  const want = (base ? priv.slice(base.length + 1) : priv).split("/");
  return braces(slash(value)).some((glob) => {
    const body = glob.replace(/^\.\//, "");
    const deep = /^\*\*?\//.test(body) || !/\/./.test(body); // matches at any depth
    const have = body.replace(/^\/|^\*\*?\//, "").replace(/\/(\*\*?)?$/, "").split("/");
    if (!have[0]) return false;
    for (let at = 0; at + have.length <= want.length; at++) {
      if (have.every((h, i) => segment(h).test(want[at + i]))) return true;
      if (!deep) return false;
    }
    return false;
  });
}

function isFolder(root, priv) {
  try { return fs.statSync(path.join(root, priv)).isDirectory(); } catch { return !/\.\w{1,5}$/.test(priv); }
}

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
    const tokens = words(raw);
    while (tokens.length && (/^\w+=/.test(tokens[0]) || /^(sudo|time|command|then|do|xargs)$/.test(tokens[0]))) tokens.shift();
    if (!tokens.length) continue;
    const name = slash(tokens[0]).split("/").pop().toLowerCase().replace(/\.exe$/, "");
    const args = tokens.slice(1);
    if (name === "git") continue;
    // For commands that only talk, look just at where the words are redirected to.
    const to = TALKS.has(name) && raw.match(/>>?\s*("[^"]+"|'[^']+'|\S+)/);
    const { places, values, globs, left } = TALKS.has(name)
      ? { places: to ? words(to[1]) : [], values: [], globs: [], left: [] }
      : parse(name, args);
    if (/^(cd|pushd|set-location|sl|chdir)$/.test(name) && !places.length) continue;

    const locate = (value) => {
      const text = value.replace(/^[<>]+/, "");
      if (!text || text.length > 1000 || /^\w+:\/\//.test(text)) return null;
      const full = path.resolve(here, slash(text).replace(/^~(?=\/)/, slash(process.env.HOME || process.env.USERPROFILE || "~")));
      const rel = relativeTo(brain.root, full)?.toLowerCase();
      if (typeof rel === "string") return rel;
      return relativeTo(full, brain.root) !== null ? "" : null; // a folder above the Brain holds all of it
    };
    const base = relativeTo(brain.root, here)?.toLowerCase() ?? "";
    const wide = globs.map((g) => slash(g).toLowerCase().replace(/^\//, ""));
    const piped = PATTERN_FIRST.test(name) && new RegExp(`\\|\\s*${name}\\b`).test(command);
    const spots = places.map(locate).filter((r) => r !== null);
    for (const p of priv) {
      const hit = (rel) => within(rel, p) || (/[*?[{]/.test(rel) && reach(rel, p));
      if (spots.some(hit) || values.map(locate).some((r) => r && hit(r))) return { kind: "open", path: p };
      if (!recursive(name, args)) continue;
      const from = places.length ? spots : piped ? [] : [base];
      if (!from.some((rel) => above(rel, p))) continue;
      const reaches = wide.map((g) => (g.includes("/") ? reach(base ? `${base}/${g}` : g, p) : "wild"));
      if (reaches.includes("named")) return { kind: "open", path: p };
      if (wide.length && !reaches.some(Boolean)) continue;
      if (!left.some((x) => leftOut(x, p, base, isFolder(brain.root, p)))) sweep = { kind: "sweep", path: p };
    }
    if (/^(cd|pushd|set-location|sl|chdir)$/.test(name)) here = path.resolve(here, slash(places[0]));
  }
  return sweep;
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
    const asked = slash(tool === "Glob" ? input.pattern : input.glob || "");
    const not = asked.startsWith("!");
    const glob = (path.isAbsolute(asked) ? rel(asked) ?? "" : (from && !not ? from + "/" : "") + asked).toLowerCase();
    for (const p of priv) {
      if (not) {
        if (above(from, p) && !leftOut({ value: asked.slice(1) }, p, from, isFolder(brain.root, p))) return { kind: "sweep", path: p };
        continue;
      }
      const reaches = asked.includes("/") ? reach(glob, p) : above(from, p) ? "wild" : null;
      if (reaches === "named") return { kind: "open", path: p };
      // Finding a named file (**/INDEX.md) is fine; listing everything is not.
      const lists = asked.includes("/") && asked.split("/").pop().startsWith("*");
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
