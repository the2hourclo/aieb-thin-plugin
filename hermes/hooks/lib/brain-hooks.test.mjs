// Business Brain hooks: the private folder guard and the filing check.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

process.env.AIEB_BRAIN_NO_MAIN = "1";
const here = path.dirname(fileURLToPath(import.meta.url));
const { check } = await import("../brain_private_guard.mjs");
const { decide } = await import("../brain_filing_check.mjs");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "aieb-brain-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));

const MAP = `# Print Haus: Business Map

## Find it by the job
| When the owner asks about | Go to |
|---|---|
| a YouTube video | \`marketing/youtube/INDEX.md\` |

## Save new work here
| New | Goes to |
|---|---|
| YouTube video | \`marketing/youtube/YYYY/YYYY-MM-DD-topic/\` |

## Don't open / don't use
- \`private-payroll/\`: private, never open.
- \`operations/hr files/\`: private.
- \`rates-2024.md\`: old prices.
`;

function workspace(name, map = MAP) {
  const root = path.join(temp, name);
  const put = (rel, text = "x") => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  put("BUSINESS-MAP.md", map);
  put("AGENTS.md", "# Print Haus\n- Never open `private-payroll/` or `passwords.txt`.\n");
  put("private-payroll/staff.csv");
  put("operations/hr files/a.md");
  put("passwords.txt");
  put("rates-2024.md");
  put("marketing/DEPARTMENT.md", "# Marketing\nVideos: `youtube/INDEX.md`\n| `ideas.md` | post ideas | current |\n");
  put("marketing/youtube/INDEX.md", "# YouTube\n| `2026/2026-12-01-old/` | first video | posted | |\n");
  put("operations/clients/INDEX.md", "| `acme/` | Acme |\n");
  put("operations/clients/acme/CLIENT.md", "# Acme\n");
  return { root, put };
}

const ws = workspace("guard");
const at = (tool_name, tool_input, cwd = ws.root) => check({ tool_name, tool_input, cwd })?.kind ?? null;
const bash = (command, cwd) => at("Bash", { command }, cwd);

test("asks before anything aimed at a private path", () => {
  assert.equal(at("Read", { file_path: path.join(ws.root, "private-payroll/staff.csv") }), "open");
  assert.equal(at("Read", { file_path: "PRIVATE-Payroll/staff.csv" }), "open");
  assert.equal(at("Read", { file_path: "private-payroll\\staff.csv" }), "open");
  assert.equal(at("Read", { file_path: "passwords.txt" }), "open");
  assert.equal(at("Write", { file_path: "operations/hr files/new.md" }), "open");
  assert.equal(at("Grep", { pattern: "x", path: "private-payroll" }), "open");
  assert.equal(at("Glob", { pattern: "private-payroll/*" }), "open");
  for (const c of ["cat private-payroll/staff.csv", "ls ./private-payroll", "cat 'operations/hr files/a.md'",
    "cat operations/hr\\ files/a.md", "cd private-payroll && cat staff.csv", "head */staff.csv", "echo hi > private-payroll/x",
    "cat marketing/DEPARTMENT.md; cat passwords.txt", `cat ${ws.root}/private-payroll/staff.csv`, "grep -r salary private-payroll/"]) {
    assert.equal(bash(c), "open", c);
  }
  assert.equal(bash("cat ../private-payroll/staff.csv", path.join(ws.root, "marketing")), "open");
  assert.equal(at("apply_patch", { command: "*** Begin Patch\n*** Update File: private-payroll/staff.csv\n*** End Patch" }), "open");
});

test("refuses searches that would read a private folder from above", () => {
  assert.equal(at("Grep", { pattern: "vinyl" }), "sweep");
  assert.equal(at("Grep", { pattern: "vinyl", path: ws.root, glob: "**/*.md" }), "sweep");
  assert.equal(at("Grep", { pattern: "vinyl", path: "operations" }), "sweep");
  assert.equal(at("Glob", { pattern: "**/*" }), "sweep");
  for (const c of ["grep -rn vinyl .", "grep -rn vinyl", "rg vinyl", "find . -type f", "ls -R", "cd operations && rg vinyl"]) assert.equal(bash(c), "sweep", c);
});

test("leaves normal work alone", () => {
  assert.equal(at("Read", { file_path: "marketing/DEPARTMENT.md" }), null);
  assert.equal(at("Read", { file_path: "rates-2024.md" }), null, "old is not private");
  assert.equal(at("Read", { file_path: "private-payroll-guide.md" }), null, "a longer name is another file");
  assert.equal(at("Grep", { pattern: "payroll", path: "marketing" }), null);
  assert.equal(at("Grep", { pattern: "x", glob: "marketing/**/*.md" }), null);
  assert.equal(at("Glob", { pattern: "**/INDEX.md" }), null);
  assert.equal(at("Glob", { pattern: "marketing/**/*" }), null);
  for (const c of ["ls", "ls -la", "rg vinyl marketing", "grep -n private-payroll BUSINESS-MAP.md", "echo private-payroll/ is closed",
    "git status", "ls marketing | grep youtube", "cat BUSINESS-MAP.md | rg payroll", "mkdir -p marketing/youtube/2026",
    "grep -rn vinyl . --exclude-dir=private-payroll --exclude-dir='hr files' --exclude=passwords.txt",
    "cat > notes.md <<'EOF'\nprivate-payroll/ stays closed\nEOF"]) {
    assert.equal(bash(c), null, c);
  }
});

test("does nothing outside a Business Brain or with nothing private", () => {
  const other = workspace("other", "# My map\nNever open `private-payroll/`.\n");
  assert.equal(at("Read", { file_path: "private-payroll/staff.csv" }, other.root), null);
  assert.equal(at("Read", { file_path: "private-payroll/staff.csv" }, temp), null);
});

test("a chat started in a subfolder still finds the Brain", () => {
  assert.equal(at("Read", { file_path: "../private-payroll/staff.csv" }, path.join(ws.root, "marketing")), "open");
});

function runHook(name, payload, env = {}) {
  const e = { ...process.env, ...env };
  delete e.AIEB_BRAIN_NO_MAIN;
  if (!("PLUGIN_ROOT" in env)) delete e.PLUGIN_ROOT;
  const out = spawnSync(process.execPath, [path.join(here, "..", `${name}.mjs`)], {
    input: typeof payload === "string" ? payload : JSON.stringify(payload), encoding: "utf8", env: e });
  assert.equal(out.status, 0, out.stderr);
  return out.stdout ? JSON.parse(out.stdout) : null;
}

test("Claude asks the owner, Codex refuses, bad input stays silent", () => {
  const call = { tool_name: "Bash", tool_input: { command: "cat passwords.txt" }, cwd: ws.root };
  assert.equal(runHook("brain_private_guard", call).hookSpecificOutput.permissionDecision, "ask");
  assert.equal(runHook("brain_private_guard", call, { PLUGIN_ROOT: "/x" }).hookSpecificOutput.permissionDecision, "deny");
  assert.equal(runHook("brain_private_guard", { ...call, tool_input: { command: "rg vinyl" } }).hookSpecificOutput.permissionDecision, "deny");
  assert.equal(runHook("brain_private_guard", "not json"), null);
  assert.equal(runHook("brain_filing_check", "not json"), null);
});

let chat = 0;
function stop(w, files, { shell = false, id = `c${++chat}`, kind = "create", began = Date.now() + 60_000, extra = {} } = {}) {
  const lines = [{ type: "user", timestamp: new Date(began).toISOString(), message: { content: "hi" } }];
  files.forEach((f, i) => {
    lines.push({ type: "assistant", message: { content: [{ type: "tool_use", id: `t${i}`, name: "Write", input: { file_path: path.join(w.root, f) } }] } });
    lines.push({ type: "user", toolUseResult: { type: kind }, message: { content: [{ type: "tool_result", tool_use_id: `t${i}`, content: "ok" }] } });
  });
  if (shell) lines.push({ type: "assistant", message: { content: [{ type: "tool_use", id: "s", name: "Bash", input: { command: "x" } }] } });
  const transcript = path.join(temp, `${id}.jsonl`);
  fs.writeFileSync(transcript, lines.map((l) => JSON.stringify(l)).join("\n"));
  return decide({ session_id: id, transcript_path: transcript, cwd: w.root, ...extra }, { dir: path.join(temp, "state") });
}

test("asks for a missing index line, once per file", () => {
  const w = workspace("filing");
  const video = "marketing/youtube/2026/2026-12-22-vinyl/script.md";
  w.put(video);
  const first = stop(w, [video], { id: "same" });
  assert.equal(first.decision, "block");
  assert.ok(first.reason.includes(video));
  assert.equal(stop(w, [video], { id: "same" }), null, "same file, same chat");
  assert.equal(stop(w, [video], { extra: { stop_hook_active: true } }), null);
  fs.appendFileSync(path.join(w.root, "marketing/youtube/INDEX.md"), "| `2026/2026-12-22-vinyl/` | vinyl | draft | |\n");
  assert.equal(stop(w, [video]), null, "the piece folder's line covers it");
});

test("a year folder or a department naming the home is not enough", () => {
  const w = workspace("year");
  fs.appendFileSync(path.join(w.root, "marketing/youtube/INDEX.md"), "All in `2026/`\n");
  const f = "marketing/youtube/2026/2026-12-22-new/script.md";
  w.put(f);
  assert.equal(stop(w, [f])?.decision, "block");
});

test("client work needs its line in that client's record", () => {
  const w = workspace("client");
  const f = "operations/clients/acme/2026-12-22-banner/brief.md";
  w.put(f);
  assert.equal(stop(w, [f])?.decision, "block");
  fs.appendFileSync(path.join(w.root, "operations/clients/acme/CLIENT.md"), "| `2026-12-22-banner/` | banner | current |\n");
  assert.equal(stop(w, [f]), null);
});

test("silent for edits, housekeeping, private files, listed files and other folders", () => {
  const w = workspace("quiet");
  const files = ["marketing/ideas.md", "digital-assets/voice-dna.md", "sales/DEPARTMENT.md", "archive/x.md", "private-payroll/new.md", "notes.md", ".claude/x/y.md"];
  files.forEach((f) => w.put(f));
  assert.equal(stop(w, files), null);
  w.put("sales/quote.md");
  assert.equal(stop(w, ["sales/quote.md"], { kind: "update" }), null);
  const old = workspace("old-brain", MAP.replace("## Save new work here", "## Other"));
  old.put("sales/quote.md");
  assert.equal(stop(old, ["sales/quote.md"]), null, "a Brain from before the filing table is left alone");
});

test("finds a document a script made, not files from before the chat", () => {
  const w = workspace("shell");
  w.put("sales/quote.docx");
  assert.equal(stop(w, [], { shell: true }), null, "made before the chat began");
  assert.equal(stop(w, [], { shell: true, began: Date.now() - 60_000 })?.reason.includes("sales/quote.docx"), true);
});

test("nudges at most once in one chat", () => {
  const w = workspace("cap");
  for (let i = 0; i < 5; i++) {
    w.put(`sales/q${i}.md`);
    assert.equal(stop(w, [`sales/q${i}.md`], { id: "cap" })?.decision ?? null, i < 1 ? "block" : null);
  }
});
