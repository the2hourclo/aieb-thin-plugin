// Shared reading of a Business Brain folder (the ai-business-brain skill's layout).
// The filing reminder does nothing unless BUSINESS-MAP.md carries the headings that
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

// Paths in a line, with or without backticks: `hr/`, "hr/", **hr/**, notes.md.
const paths = (text) => [...codeSpans(text), ...[...text.replace(/`[^`\n]*`/g, " ").matchAll(/[^\s"'“”‘’()[\]|,;:]+/g)]
  .map((m) => m[0].replace(/^[*_]+(?=[^*_/])|[*_.]+$/g, "")).filter((w) => /[\\/]$|[\\/]\*\*?$|\.\w{2,5}$/.test(w))];

// Everything under "Don't open / don't use", plus "Never open" lines in the root
// instructions, as lower-case patterns relative to the root. The list mixes
// private things with useless ones; either way, nobody should be asked about them.
export function closedPaths(brain) {
  const found = new Set();
  const add = (raw) => {
    const inside = path.isAbsolute(raw.trim()) ? relativeTo(brain.root, raw.trim()) || "" : raw;
    const rel = slash(inside).trim().replace(/^\.\//, "").replace(/\/(\*\*?)?$/, "").toLowerCase();
    if (/[^*/.]/.test(rel) && !rel.includes("..")) found.add(rel);
  };
  for (const line of section(brain.map, DONT_OPEN)) {
    // Only what the line is about: "`rates.md`: old, use `sales/`" leaves sales/ alone.
    const row = line.trim().startsWith("|");
    paths(row ? line.trim().split("|")[1] : line.split(/:\s|\s[-–—]+\s|\s\(/)[0]).forEach(add);
  }
  for (const name of ["AGENTS.md", "CLAUDE.md"]) {
    for (const line of read(path.join(brain.root, name)).split(/\r?\n/)) {
      const m = line.match(/^\s*(?:[-*]\s*)?(?:\*\*)?never open\b(.*)$/i);
      if (m) paths(m[1].split(/\.\s/)[0]).forEach(add);
    }
  }
  return [...found];
}

// The map without that list: a folder mentioned there isn't thereby indexed.
export function routes(brain) {
  let skip = false;
  return brain.map.split(/\r?\n/).filter((line) => {
    if (/^#{1,6}\s/.test(line)) skip = DONT_OPEN.test(line);
    return !skip;
  }).join("\n");
}

// Names the Business Brain Skill treats as private even when no list has them.
const NAMED_PRIVATE = /(^|[-_ ])(private|confidential|payroll|hr|passwords?|applicants?|patients?)([-_ .]|$)/i;

// Is this file one of them, or inside one? A bare file name counts in any folder.
export function isClosed(rel, closed) {
  if (rel.split("/").some((part) => NAMED_PRIVATE.test(part))) return true;
  return closed.some((entry) => {
    const body = entry.replace(/[.+^${}()|[\]\\?]/g, "\\$&").replace(/\*\*\/|\*+/g, (m) => (m === "**/" ? "(.*/)?" : m.length > 1 ? ".*" : "[^/]*"));
    const anywhere = !entry.includes("/") && /\.\w+$/.test(entry);
    return new RegExp(`^${anywhere ? "(.*/)?" : ""}${body}(/|$)`).test(rel.toLowerCase());
  });
}

// Path relative to the root, or null when it sits outside the Brain.
export function relativeTo(root, target) {
  const rel = slash(path.relative(root, target));
  if (rel === "..") return null;
  if (rel.startsWith("../") || path.isAbsolute(rel)) return null;
  return rel;
}

export async function readEvent() {
  let data = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) data += chunk;
  return data ? JSON.parse(data) : null;
}
