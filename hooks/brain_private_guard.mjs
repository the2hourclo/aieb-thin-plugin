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
 * Two rules, in this order:
 * 1. NAMED: a command, path or pattern that names a private folder as a path is
 *    "open", whatever the command is.
 * 2. SWEEP: a search, recursive listing or copy that starts above a private
 *    folder and doesn't leave that whole folder out.
 *
 * Covered:
 * - Read, Edit, Write, apply_patch, Grep, Glob, Bash and PowerShell
 * - relative, absolute, ./ and ../ paths, ~ and $HOME, Git Bash /c/ paths on
 *   Windows, wildcards (private-*), {a,b} lists, a path behind a variable or
 *   after "cd $VAR", HEAD:path, and paths inside python -c, node -e or bash -c
 * - searches started from a folder above the Brain
 * - sweeps by rg, grep -r, git grep, ag, ack, fd, find, tree, ls -R, du, tar, zip,
 *   cp -r, rsync, and Get-ChildItem or Copy-Item with -Recurse
 * Let through on purpose:
 * - the name as plain words: a search pattern, echo text, a commit message,
 *   a comment, heredoc text
 * - leaving the whole folder out (--glob '!private/**', --exclude-dir=private)
 * - a different folder with the same name (marketing/payroll when payroll is private)
 * Not covered:
 * - a script, or code in a heredoc, that opens the file by itself
 * - a name put together from pieces, links and Windows short names (PAYROL~1)
 * - git diff, show or log over the whole repository
 * So it is a safety net for mistakes, not a security boundary.
 * Outside a Business Brain, or with nothing marked private, it does nothing.
 * Every error exits 0 silently.
 */
import fs from "node:fs";
import path from "node:path";
import { findBrain, privatePaths, readEvent, relativeTo, resolveFrom, slash } from "./lib/brain.mjs";

const SHELLS = new Set(["Bash", "PowerShell"]);
const FILE_TOOLS = new Set(["Read", "Edit", "Write", "MultiEdit", "NotebookEdit"]);
// These only print or record words, so a private name in them opens nothing.
const TALKS = new Set(["echo", "printf", "write-output", "write-host", "true"]);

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
  const want = priv.split("/").filter(Boolean);
  const seen = new Map();
  const go = (have, i) => {
    const key = have.length * 100 + i;
    if (!seen.has(key)) seen.set(key, step(have, i));
    return seen.get(key);
  };
  const step = (have, i) => {
    if (i === want.length) return null;
    if (!have.length) return null;
    const [first, ...rest] = have;
    if (first === "**") return go(rest, i) === "named" || (i + 1 < want.length && go(have, i + 1) === "named") ? "named" : "wild";
    if (!segment(first).test(want[i])) return null;
    if (i + 1 < want.length) return go(rest, i + 1);
    return /[^*?]/.test(first) ? "named" : "wild";
  };
  const found = braces(glob).map((g) => (seen.clear(), go)(g.split("/").filter((x) => x && x !== "."), 0));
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
  const cut = () => { parts.push(part); part = ""; };
  // {a,b} is part of a word; other braces group commands.
  const list = new Set();
  for (const m of command.matchAll(/\{[^\s{}]*,[^\s{}]*\}/g)) list.add(m.index).add(m.index + m[0].length - 1);
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) { if (ch === quote) quote = ""; part += ch; continue; }
    if (ch === '"' || ch === "'") { quote = ch; part += ch; continue; }
    if (/[;&|\n(){}]/.test(ch) && !list.has(i)) { cut(); continue; }
    // a comment runs to the end of its line
    if (ch === "#" && (!part || /\s$/.test(part))) {
      while (i + 1 < command.length && command[i + 1] !== "\n") i++;
      continue;
    }
    part += ch;
  }
  return [...parts, part].map((p) => p.trim()).filter(Boolean);
}

// Options whose value is the next word, so that word is not a folder to search.
const GREP = { short: "ABCmefdD", long: "after-context before-context context max-count regexp file include exclude exclude-dir exclude-from label binary-files directories devices group-separator" };
const TAKES = {
  rg: { short: "gtTABCmefjMEdr", long: "glob iglob type type-not type-add type-clear after-context before-context context max-count regexp file threads max-columns encoding max-depth maxdepth replace sort sortr color colors engine max-filesize path-separator ignore-file pre pre-glob context-separator field-match-separator field-context-separator dfa-size-limit regex-size-limit" },
  "git grep": GREP, grep: GREP, egrep: GREP, fgrep: GREP, zgrep: GREP,
  ag: { short: "ABCmGgp", long: "after before context max-count file-search-regex ignore ignore-dir depth path-to-ignore pager workers" },
  ack: { short: "ABCmg", long: "after-context before-context context max-count type ignore-dir ignore-file match output pager" },
  fd: { short: "dtEeSocj", long: "max-depth min-depth exact-depth type exclude extension size owner color threads changed-within changed-before ignore-file format max-results" },
  tree: { short: "LIPoHT", long: "filelimit charset timefmt sort" },
  du: { short: "dBt", long: "max-depth exclude exclude-from block-size threshold time-style" },
  ls: { short: "ITw", long: "ignore hide block-size color format sort time time-style width" },
  tar: { short: "", long: "exclude exclude-from" },
  rsync: { short: "ef", long: "exclude exclude-from include include-from filter rsh files-from" },
  zip: { short: "", long: "" }
};
const FIND_VALUES = /^-(i?name|i?path|i?wholename|i?regex|i?lname|type|xtype|(max|min)depth|[acm](time|min)|a?newer|cnewer|newer\w\w|size|user|group|uid|gid|perm|printf|fprintf|fprint|fls|fstype|links|inum|samefile|regextype)$/;
const PS_NAMES = /^(get-childitem|gci|dir|ls|select-string|sls|copy-item|cpi|copy)$/;
const COPIES = /^(cp|rsync|copy-item|cpi|copy)$/;
const PS_VALUES = /^-(filter|include|exclude|depth|attributes|erroraction|ea|pattern|context|encoding|culture)$/i;
const PATTERN_FIRST = /^((git )?grep|[efz]grep|rg|ag|ack|fd|select-string|sls)$/;

// Sorts a command's words into the places it works on, the globs that narrow a
// search, and what it leaves out ("dir" / "file" = only leaves out that kind).
function parse(name, args) {
  const places = [], values = [], globs = [], left = [];
  const quiet = new Set(); // positions of words that are a pattern or an exclusion, not a path
  let pattern = PATTERN_FIRST.test(name);
  if (name === "find") {
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (/^-(exec|execdir|ok|okdir)$/.test(arg)) break;
      if (!FIND_VALUES.test(arg)) { if (!/^(-.*|!|\\!|,|\\)$/.test(arg)) places.push(arg); continue; }
      const value = args[++i] || "";
      const not = /^(-not|\\?!)$/.test(args[i - 2] || "");
      if (/^-i?(name|path|wholename)$/.test(arg)) {
        if (not || args[i + 1] === "-prune") quiet.add(i);
        if (args[i + 1] === "-prune") left.push({ value });
        // -not alone still walks inside a folder, unless its path pattern ends in *
        else if (not) left.push({ value, only: /path|wholename/.test(arg) && /\*$/.test(value) ? undefined : "file" });
      }
    }
    return { places, values, globs, left, quiet };
  }
  const takes = TAKES[name];
  const longs = takes ? takes.long.split(" ") : [];
  let start = 0;
  const use = (opt, value, end) => {
    const excludes = /^(exclude(-dir)?|ignore(-dir)?|e|E|regexp|match|pattern)$/.test(opt) || /^!/.test(value) || (opt === "I" && /^(tree|ls)$/.test(name));
    if (excludes) for (let i = start; i <= end; i++) quiet.add(i);
    if (/^(e|regexp|match|pattern)$/.test(opt) && PATTERN_FIRST.test(name) && name !== "fd") pattern = false;
    else if (/^(f|file)$/.test(opt) && /grep$|^rg$/.test(name)) { pattern = false; values.push(value); }
    else if (name === "rg" && /^(g|glob|iglob)$/.test(opt)) value.startsWith("!") ? left.push({ value: value.slice(1) }) : globs.push(value);
    else if (opt === "exclude-dir" || opt === "ignore-dir") left.push({ value, only: "dir" });
    else if (opt === "exclude") left.push({ value, only: /grep$/.test(name) || PS_NAMES.test(name) ? "file" : undefined });
    else if (opt === "ignore" || (opt === "I" && /^(tree|ls)$/.test(name)) || (opt === "E" && name === "fd")) value.split("|").forEach((v) => left.push({ value: v }));
  };
  const named = []; // PowerShell -Path values, always before the destination
  const loose = []; // words that belong to no option: the pattern first, then places
  let ended = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    start = i;
    if (/^:(!|\^|\(exclude\))/.test(arg) && name.startsWith("git")) { // git's own way to leave a path out
      left.push({ value: arg.replace(/^:(!|\^|\(exclude\))/, "") });
      quiet.add(i);
      continue;
    }
    if (ended || !/^-./.test(arg)) {
      loose.push(i);
      continue;
    }
    if (arg === "--") { ended = true; continue; }
    if (PS_NAMES.test(name) && /^-(literal)?path$/i.test(arg)) { named.push(...(args[++i] || "").split(",")); continue; }
    if (PS_NAMES.test(name) && PS_VALUES.test(arg)) { const value = args[++i] || ""; use(arg.slice(1).toLowerCase(), value, i); continue; }
    const long = arg.match(/^--([\w-]+)(?:=([\s\S]*))?$/);
    if (long) {
      if (long[1] === "files" && name === "rg") pattern = false;
      if (longs.includes(long[1]) || /^(exclude|exclude-dir|ignore)$/.test(long[1])) {
        const value = long[2] ?? args[++i] ?? "";
        use(long[1], value, i);
      }
      else if (long[2]) values.push(long[2]);
      continue;
    }
    const attached = arg.match(/^-[\w-]+=(.+)$/)?.[1];
    if (attached && !takes) { values.push(attached); continue; }
    for (let c = 1; takes && c < arg.length; c++) {
      if (!takes.short.includes(arg[c])) continue;
      const value = c + 1 < arg.length ? arg.slice(c + 1).replace(/^=/, "") : args[++i] ?? "";
      use(arg[c], value, i);
      break;
    }
  }
  if (pattern && loose.length) quiet.add(loose.shift());
  places.push(...named, ...loose.map((i) => args[i]));
  return { places, values, globs, left, quiet };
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
  if (name === "git grep") return true;
  if (/^[efz]?grep$/.test(name)) return args.some((a) => /^-[a-z]*r[a-z]*$/i.test(a) || /^--(dereference-)?recursive$/.test(a));
  if (name === "ls") return args.some((a) => /^-[a-zA-Z]*R/.test(a) || a === "--recursive");
  if (/^(get-childitem|gci|dir|ls|copy-item|cpi|copy)$/.test(name)) return args.some((a) => /^-r(ecurse)?$/i.test(a) || /^\/s$/i.test(a));
  if (/^(cp|rsync|zip|tar|du)$/.test(name)) return !/^(cp|rsync)$/.test(name) || args.some((a) => /^-[a-z]*[ra]/i.test(a));
  return false;
}

// Does this word name the private path, in any form? A path that clearly leads to
// another place in the Brain doesn't count; one we can't follow ($DIR/payroll) does.
function names(word, priv, root, here, lost = false) {
  const text = slash(resolveFrom.native(word)).toLowerCase();
  if (text.length > 20000) return false;
  const home = slash(root).toLowerCase();
  if (`${text}/`.replace(/["'`\s]+\/$/, "/").includes(`${home}/${priv}/`)) return true;
  const inside = (value, from) => {
    const rel = relativeTo(root, resolveFrom(from, value))?.toLowerCase();
    return typeof rel === "string" ? within(rel, priv) : null;
  };
  const last = priv.split("/").pop();
  for (const name of new Set([priv, last])) {
    for (let at = text.indexOf(name); at !== -1; at = text.indexOf(name, at + 1)) {
      const before = text[at - 1] || "", after = text.slice(at + name.length);
      if (/[\w.-]/.test(before) || /^([\w-]|\.\w)/.test(after)) continue;
      let lead = text.slice(0, at).match(/[^\s"'`(),=<>|;{}[\]]*$/)[0].replace(/^[@!]/, "").replace(/^file:\/\/(\/(?=[a-z]:))?/, "");
      // Words in a sentence, not a path: "fix the payroll report"
      const quoted = /["'`(=]/.test(before) && /^["'`)]/.test(after);
      if (/\s/.test(text.replaceAll(name, "")) && !lead && !after.startsWith("/") && !quoted) continue;
      if (/^[a-z][\w+.-]+:\/\//.test(lead)) continue; // a web address
      if (/^\$(home|\{home\}|pwd|\{pwd\})\//.test(lead)) lead = lead.replace(/^\$\{?home\}?/, "~").replace(/^\$\{?pwd\}?/, ".");
      const unclear = /[$%*?]/.test(lead) || (lost && !/^(\/|~|[a-z]:\/)/.test(lead));
      if (unclear) return true;
      if (name !== priv) continue;
      if (/:/.test(lead) && !/^[a-z]:\//.test(lead)) { // HEAD:payroll/a.csv
        lead = lead.slice(lead.lastIndexOf(":") + 1);
        if (inside(lead + name, root)) return true;
      }
      const hit = inside(lead + name, here);
      if (hit || (hit === null && `${lead}${name}`.includes(`${path.basename(home)}/${priv}`))) return true;
    }
  }
  return false;
}

// Words that only describe: commit messages, pull request titles and text.
function prose(name, sub, args) {
  const skip = new Set();
  const git = name === "git" && /^(commit|tag|merge|stash|notes)$/.test(sub);
  if (!git && name !== "gh") return skip;
  args.forEach((arg, i) => {
    if (git ? /^(-[a-z]*m|--message)$/.test(arg) : /^(-[btnm]|--(body|title|notes|message|subject))$/.test(arg)) skip.add(i + 1);
    if (/^--(message|body|title|notes|subject)=/.test(arg) || (git && /^-m./.test(arg))) skip.add(i);
  });
  return skip;
}

// A bare word after these is a script, branch or label, not a folder.
const REFS = /^(branch|switch|checkout|tag|push|pull|fetch|merge|rebase)$/;
const RUNNERS = /^(npm|pnpm|yarn|bun|make|gh)$/;

// "open" = aimed at a private path, "sweep" = would read through one from above.
function checkShell(command, cwd, brain, priv, depth = 0) {
  let here = cwd;
  let lost = false; // after "cd $DIR" we no longer know where we are
  let sweep = null;
  const text = withoutHeredocs(command);
  const inner = [...text.replace(/'[^']*'/g, "''").matchAll(/\$\(([^()]*)\)|(?<!\\)`([^`]*)`/g)].map((m) => m[1] ?? m[2]);
  const deeper = (code) => {
    if (depth > 2) return null;
    const hit = checkShell(code, here, brain, priv, depth + 1);
    if (hit?.kind === "sweep") sweep = hit;
    return hit?.kind === "open" ? hit : null;
  };
  for (const code of inner) {
    const hit = deeper(code);
    if (hit) return hit;
  }
  const feeds = /\|\s*(xargs|sh|bash|zsh)\b/.test(text); // echo private/a | xargs cat
  for (const raw of splitCommands(text)) {
    const tokens = words(raw);
    const named = (word, at = here) => {
      const p = priv.find((x) => names(word, x, brain.root, at, lost));
      return p ? { kind: "open", path: p } : null;
    };
    while (tokens.length && (/^\w+=/.test(tokens[0]) || /^(sudo|time|command|then|do|xargs|export)$/.test(tokens[0]))) {
      const hit = named(tokens.shift());
      if (hit) return hit;
    }
    if (!tokens.length) continue;
    let name = slash(tokens[0]).split("/").pop().toLowerCase().replace(/\.exe$/, "");
    let args = tokens.slice(1);
    let at = here, sub = "";
    if (name === "git") {
      while (args[0]?.startsWith("-")) {
        const option = args.shift();
        if (option === "-C") at = resolveFrom(here, args.shift() || ".");
        else if (/^(-c|--git-dir|--work-tree|--namespace)$/.test(option)) args.shift();
      }
      sub = args.shift() || "";
      if (sub === "grep") name = "git grep";
      const hit = relativeTo(brain.root, at) !== null && named(at, here);
      if (hit) return hit;
    }
    const talks = TALKS.has(name) && !feeds;
    // For commands that only talk, look just at where the words are redirected to.
    const to = talks && raw.match(/>>?\s*("[^"]+"|'[^']+'|[^\s>]+)\s*$/);
    if (talks) args = to ? words(to[1]) : [];
    const plain = prose(name, sub, args);
    const labels = RUNNERS.test(name) || (name === "git" && REFS.test(sub));
    args = args.filter((arg, i) => !plain.has(i) && !(labels && !/[\\/]/.test(arg)));
    const { places, values, globs, left, quiet } = parse(name, args);
    if (slash(tokens[0]).includes("/") && named(tokens[0])) return named(tokens[0]);
    for (let i = 0; i < args.length; i++) {
      if (quiet.has(i)) continue;
      const hit = named(args[i], at);
      if (hit) return hit;
    }
    if (/^((ba|z|da)?sh|eval|powershell|pwsh|cmd|wsl)$/.test(name)) {
      for (const code of args.filter((a) => /\s/.test(a)).concat(name === "eval" ? args.join(" ") : [])) {
        const hit = deeper(code);
        if (hit) return hit;
      }
    }
    if (/^(cd|pushd|set-location|sl|chdir)$/.test(name)) {
      if (!places.length) continue;
      if (/[$%`]/.test(places[0].replace(/^\$\{?(HOME|PWD)\}?/, ""))) lost = true;
    }

    const locate = (value) => {
      const word = value.replace(/^[<>]+/, "");
      if (!word || word.length > 1000 || /^\w+:\/\//.test(word)) return null;
      const full = resolveFrom(at, word);
      const rel = relativeTo(brain.root, full)?.toLowerCase();
      if (typeof rel === "string") return rel;
      return relativeTo(full, brain.root) !== null ? "" : null; // a folder above the Brain holds all of it
    };
    const base = relativeTo(brain.root, at)?.toLowerCase() ?? "";
    const wide = globs.map((g) => slash(g).toLowerCase().replace(/^\//, ""));
    const piped = name !== "git grep" && PATTERN_FIRST.test(name) && new RegExp(`\\|\\s*${name}\\b`).test(text);
    const spots = places.map(locate).filter((r) => r !== null);
    // git grep also takes branch names, which are not folders
    const roots = name === "git grep" ? places.filter((x) => fs.existsSync(resolveFrom(at, x)))
      // a copy only reads its sources, so "cp -r marketing/a ." is fine
      : COPIES.test(name) && places.length > 1 ? places.slice(0, -1) : places;
    for (const p of priv) {
      const hit = (rel) => within(rel, p) || (/[*?[{]/.test(rel) && reach(rel, p));
      if (spots.some(hit) || values.map(locate).some((r) => r && hit(r))) return { kind: "open", path: p };
      if (!recursive(name, args)) continue;
      const from = roots.length ? roots.map(locate).filter((r) => r !== null) : piped ? [] : [base];
      if (!from.some((rel) => above(rel, p))) continue;
      const reaches = wide.map((g) => (g.includes("/") ? reach(base ? `${base}/${g}` : g, p) : "wild"));
      if (reaches.includes("named")) return { kind: "open", path: p };
      if (wide.length && !reaches.some(Boolean)) continue;
      if (!left.some((x) => leftOut(x, p, base, isFolder(brain.root, p)))) sweep = { kind: "sweep", path: p };
    }
    if (/^(cd|pushd|set-location|sl|chdir)$/.test(name)) here = resolveFrom(here, places[0]);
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
  const rel = (p) => relativeTo(brain.root, resolveFrom(cwd, p))?.toLowerCase();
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
    const base = resolveFrom(cwd, input.path || ".");
    const hit = opens(base);
    if (hit) return { kind: "open", path: hit };
    // A folder above the Brain holds all of it.
    const from = rel(base) ?? (relativeTo(base, brain.root) !== null ? "" : null);
    const asked = slash(tool === "Glob" ? input.pattern : input.glob || "");
    const not = asked.startsWith("!");
    const deep = asked.includes("/");
    // Follow . and .. first; inside the Brain compare from its root, else in full.
    const full = deep && !not ? resolveFrom(base, asked) : "";
    const glob = (full && rel(full)) ?? slash(full).toLowerCase();
    for (const p of priv) {
      const over = from !== null && above(from, p);
      if (not) {
        if (over && !leftOut({ value: asked.slice(1) }, p, from, isFolder(brain.root, p))) return { kind: "sweep", path: p };
        continue;
      }
      const target = typeof rel(full || base) === "string" ? p : `${slash(brain.root).toLowerCase()}/${p}`;
      const reaches = deep ? reach(glob, target) : over ? "wild" : null;
      if (reaches === "named" || (deep && names(asked, p, brain.root, base))) return { kind: "open", path: p };
      // Finding a named file (**/INDEX.md) is fine; listing everything is not.
      const lists = deep && asked.split("/").pop().startsWith("*");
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
