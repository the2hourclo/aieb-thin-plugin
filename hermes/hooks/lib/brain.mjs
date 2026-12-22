// Shared reading of a Business Brain folder (the ai-business-brain skill's layout).
// Both Brain hooks do nothing unless BUSINESS-MAP.md carries the headings that
// skill writes, so every other folder is left alone.
import fs from "node:fs";
import path from "node:path";

const MAP = "BUSINESS-MAP.md";
const MAX_UP = 8;

export const slash = (value) => String(value || "").replace(/\\/g, "/");

export function read(file) {
  try { return fs.readFileSync(file, "utf8"); } catch { return ""; }
}

function section(text, heading) {
  const out = [];
  let inside = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^#{1,6}\s/.test(line)) inside = heading.test(line);
    else if (inside) out.push(line);
  }
  return out;
}

const DONT_OPEN = /^#{1,6}\s+don['’]?t open\b/i;
const SAVE_HERE = /^#{1,6}\s+save new work here\b/i;
const headed = (text, heading) => text.split(/\r?\n/).some((line) => heading.test(line));

// The nearest folder at or above `start` whose map was written by the Brain skill.
export function findBrain(start) {
  let dir = path.resolve(start || process.cwd());
  for (let i = 0; i < MAX_UP; i++) {
    const map = read(path.join(dir, MAP));
    if (map && (headed(map, DONT_OPEN) || headed(map, SAVE_HERE))) {
      return { root: dir, map, files: headed(map, SAVE_HERE) };
    }
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
  return null;
}

const codeSpans = (text) => [...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]);

const CLOSED = /\b(private|never open|off[- ]limits|do(?:n['’]t| not) open)\b/i;
const USELESS = /\b(old|older|outdated|replaced|superseded|retired|archived?|duplicates?|empty|nothing (?:useful )?to read)\b/i;

// Folders and files the owner closed, as lower-case paths relative to the root.
// The list also holds things that are only useless ("old prices"). A listed
// folder is closed unless its line gives such a reason; a file must say private.
export function privatePaths(brain) {
  const found = new Set();
  const add = (raw) => {
    const rel = slash(raw).trim().replace(/^\.\//, "").replace(/\/(\*\*?)?$/, "").toLowerCase();
    if (rel && !rel.startsWith("/") && !rel.includes("..") && !/[*?<>]/.test(rel)) found.add(rel);
  };
  const isFolder = (raw) => {
    if (/[\\/](\*\*?)?$/.test(raw.trim())) return true;
    try { return fs.statSync(path.join(brain.root, slash(raw).trim())).isDirectory(); } catch { return false; }
  };
  for (const line of section(brain.map, DONT_OPEN)) {
    const row = line.trim().startsWith("|");
    const head = row ? line.trim().split("|")[1] : line.split(/:\s|\s[-–—]+\s|\s\(/)[0];
    const why = line.replace(/`[^`]*`/g, " ");
    const closed = CLOSED.test(why);
    codeSpans(head).filter((x) => closed || (isFolder(x) && !USELESS.test(why))).forEach(add);
  }
  for (const name of ["AGENTS.md", "CLAUDE.md"]) {
    for (const line of read(path.join(brain.root, name)).split(/\r?\n/)) {
      const m = line.match(/^\s*(?:[-*]\s*)?(?:\*\*)?never open\b(.*)$/i);
      if (m) codeSpans(m[1].split(/\.\s/)[0]).forEach(add);
    }
  }
  return [...found];
}

// Path relative to the root, or null when it sits outside the Brain.
export function relativeTo(root, target) {
  const rel = slash(path.relative(root, target));
  if (rel === "..") return null;
  if (rel.startsWith("../") || path.isAbsolute(rel)) return null;
  return rel;
}

// A path the way an agent writes it, made absolute. On Windows, Git Bash writes
// C:/work as /c/work (WSL and Cygwin as /mnt/c and /cygdrive/c).
export function resolveFrom(from, value) {
  const home = slash(process.env.HOME || process.env.USERPROFILE || "~");
  const text = slash(resolveFrom.native(value)).replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, () => home).replace(/^\$(PWD|\{PWD\})(?=\/|$)/, ".");
  return path.resolve(resolveFrom.native(from), text);
}
resolveFrom.native = (value, platform = process.platform) => platform === "win32"
  ? String(value || "").replace(/(^|[\s"'`=(<>@:])\/(?:mnt\/|cygdrive\/)?([a-z])(?=\/)/gi, "$1$2:")
  : String(value || "");

export async function readEvent() {
  let data = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) data += chunk;
  return data ? JSON.parse(data) : null;
}
