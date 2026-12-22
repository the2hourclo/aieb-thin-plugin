#!/usr/bin/env node
/**
 * Stop hook: a new file in a Business Brain must have its line in the folder's
 * index before the chat ends, or the next chat won't find it.
 *
 * Why a hook: routing is the product. The rule is in AGENTS.md, but an index
 * that misses one file is wrong from then on and nobody notices.
 *
 * Fires only where the map has the "Save new work here" table that the
 * ai-business-brain skill writes. New files are those the Write tool created,
 * plus, when a shell command ran, files on disk created since the chat began
 * (that is how a .docx or .pdf gets made). A file counts as filed when the
 * nearest INDEX.md, DEPARTMENT.md or CLIENT.md (or one above it, or the map)
 * names the file or the folder it sits in.
 *
 * Spam guards: one nudge per chat,
 * silent while a stop is already being handled, silent on Codex (its transcript
 * has another shape), and every error exits 0 silently. It never blocks for good:
 * Claude can answer that a file is temporary and stop.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { closedPaths, findBrain, isClosed, read, readEvent, relativeTo, routes, slash } from "./lib/brain.mjs";

const INDEXES = ["INDEX.md", "DEPARTMENT.md", "CLIENT.md"];
const HOUSEKEEPING = new Set(["index.md", "department.md", "client.md", "system.md", "agents.md", "claude.md", "business-map.md"]);
// Files that belong in the main folder. Anything else saved there is loose work.
const ROOT_FILES = /^(readme|gemini|license|changelog|portable-[\w-]+)(\.\w+)?$|^(package(-lock)?|tsconfig|skills-lock)\.json$/i;
// Homes with their own rules (one file per topic), or holding places.
const NOT_FILED = /^(digital-assets|archive|exports|inbox|output|tmp|temp|node_modules|operations\/systems)(\/|$)/i;
const YEAR = /^\d{4}$/;
const MAX_STOPS = 1;
const SCAN_LIMIT = 5000;
const HEAD_BYTES = 64 * 1024;
const TAIL_BYTES = 2 * 1024 * 1024;

function stateDir() {
  const base = process.env.PLUGIN_DATA || path.join(process.env.USERPROFILE || process.env.HOME || os.homedir(), ".claude");
  return path.join(base, ".clo-os-state", "brain-filing");
}

// The start holds when the chat began; the end holds the latest work.
function readTranscript(file) {
  const { size } = fs.statSync(file);
  if (size <= HEAD_BYTES + TAIL_BYTES) return fs.readFileSync(file, "utf8");
  const fd = fs.openSync(file, "r");
  try {
    const head = Buffer.alloc(HEAD_BYTES), tail = Buffer.alloc(TAIL_BYTES);
    fs.readSync(fd, head, 0, HEAD_BYTES, 0);
    fs.readSync(fd, tail, 0, TAIL_BYTES, size - TAIL_BYTES);
    return head.toString("utf8") + "\n" + tail.toString("utf8");
  } finally {
    fs.closeSync(fd);
  }
}

function scan(text) {
  const writes = new Map();
  const created = [];
  let since = Infinity, shell = false;
  for (const line of text.split(/\r?\n/)) {
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    const ts = Date.parse(rec?.timestamp || "");
    if (ts < since) since = ts;
    const content = rec?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if (part?.type === "tool_use") {
        if (part.name === "Write" && part.input?.file_path) writes.set(part.id, part.input.file_path);
        if (part.name === "Bash" || part.name === "PowerShell") shell = true;
      } else if (part?.type === "tool_result" && writes.has(part.tool_use_id) && !part.is_error) {
        const said = typeof part.content === "string" ? part.content : JSON.stringify(part.content || "");
        if (rec.toolUseResult?.type === "create" || /created successfully/i.test(said)) created.push(writes.get(part.tool_use_id));
      }
    }
  }
  return { created, since, shell };
}

function skip(rel, closed) {
  const low = rel.toLowerCase();
  return (!rel.includes("/") && ROOT_FILES.test(rel))
    || rel.split("/").some((part) => part.startsWith(".") || part.startsWith("~$"))
    || NOT_FILED.test(rel)
    || HOUSEKEEPING.has(path.posix.basename(low))
    || isClosed(rel, closed);
}

function bornSince(root, since, closed) {
  const found = [];
  let seen = 0;
  const walk = (dir, rel, depth) => {
    if (depth > 8) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (++seen > SCAN_LIMIT) return;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!skip(`${r}/x`, closed)) walk(path.join(dir, e.name), r, depth + 1);
      } else if (e.isFile() && !skip(r, closed)) {
        try { if (fs.statSync(path.join(dir, e.name)).birthtimeMs >= since) found.push(r); } catch {}
      }
    }
  };
  walk(root, "", 0);
  return found;
}

// Named by the file, or by a folder that has no index of its own. A year folder
// never counts: "2026/" says nothing about which piece is inside. Neither does a
// longer path that only passes through a folder. An entry written as a path must
// be this file's path (from the index or from the root), so "2026/old/script.md"
// doesn't cover "2026/new/script.md". A bare file name covers only a file beside
// the index; a bare folder name also covers one inside a year folder.
function filed(root, map, rel) {
  const parts = rel.split("/");
  const has = (text, entry) => {
    const esc = entry.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[^\\w./-])(\\./)?${esc}(?!/?[\\w-]|\\.\\w|~)`, "im").test(text);
  };
  const ends = [parts.length]; // how many parts of the path each accepted entry spans
  for (let i = parts.length - 1; i >= 0; i--) {
    const dir = parts.slice(0, i).join("/");
    const texts = (dir ? INDEXES.map((n) => read(path.join(root, dir, n))).filter(Boolean) : [map]).map(slash);
    const entries = ends.flatMap((end) => {
      const list = [parts.slice(i, end).join("/"), parts.slice(0, end).join("/")];
      if (end < parts.length && parts.slice(i, end - 1).every((x) => YEAR.test(x))) list.push(parts[end - 1]);
      return list;
    });
    if (texts.some((t) => entries.some((e) => has(t, e)))) return true;
    if (!dir) return false;
    if (texts.length) ends.splice(1); // this folder keeps its own list, so its name alone is not enough
    else if (!YEAR.test(parts[i - 1])) ends.push(i);
  }
  return false;
}

export function decide(event, { dir = stateDir() } = {}) {
  if (!event || event.stop_hook_active) return null;
  const id = String(event.session_id || "").replace(/[^\w-]/g, "");
  const transcript = event.transcript_path;
  if (!id || !transcript || /[\\/]\.codex[\\/]/i.test(transcript) || !fs.existsSync(transcript)) return null;
  const cwd = typeof event.cwd === "string" && event.cwd ? event.cwd : process.cwd();
  const brain = findBrain(cwd);
  if (!brain?.files) return null;

  const marker = path.join(dir, `${id}.json`);
  let past = { stops: 0, asked: [] };
  try { past = JSON.parse(fs.readFileSync(marker, "utf8")); } catch {}
  if (past.stops >= MAX_STOPS) return null;

  const closed = closedPaths(brain);
  const { created, since, shell } = scan(readTranscript(transcript));
  const candidates = new Set(created.map((f) => relativeTo(brain.root, path.resolve(cwd, slash(f)))).filter((r) => r && !skip(r, closed)));
  if (shell && Number.isFinite(since)) bornSince(brain.root, since, closed).forEach((r) => candidates.add(r));

  const map = routes(brain);
  const missing = [...candidates].filter((r) =>
    !past.asked.includes(r) && fs.existsSync(path.join(brain.root, r)) && !filed(brain.root, map, r));
  if (!missing.length) return null;

  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(marker, JSON.stringify({ stops: past.stops + 1, asked: [...past.asked, ...missing] }), "utf8");
  const shown = missing.slice(0, 8).map((r) => `- ${r}`).join("\n");
  const more = missing.length > 8 ? `\n- and ${missing.length - 8} more` : "";
  return {
    decision: "block",
    reason:
      `New files in this Business Brain have no index line yet, so the next chat won't find them:\n${shown}${more}\n` +
      "If they are worth finding again, put each where \"Save new work here\" in BUSINESS-MAP.md says and add one line " +
      "(what it answers, and its status) to the nearest INDEX.md, DEPARTMENT.md or CLIENT.md. One line can cover a whole piece folder. " +
      "If this chat didn't make a file, or it is temporary, leave it. If the chat also settled something the owner would hate to redo and it exists only here, " +
      "save it the same way. Use your judgment, then finish in one short line. This is asked once per chat."
  };
}

if (!process.env.AIEB_BRAIN_NO_MAIN) {
  readEvent()
    .then((event) => {
      const result = decide(event);
      if (result) process.stdout.write(JSON.stringify(result));
    })
    .catch(() => {})
    .finally(() => { process.exitCode = 0; });
}
