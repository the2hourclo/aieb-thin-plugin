// Business Brain hooks: the shared reader and the filing check.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

process.env.AIEB_BRAIN_NO_MAIN = "1";
const here = path.dirname(fileURLToPath(import.meta.url));
const { decide } = await import("../brain_filing_check.mjs");
const { findBrain } = await import("./brain.mjs");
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

test("a chat started in a subfolder still finds the Brain, other folders have none", () => {
  const w = workspace("nested");
  assert.equal(findBrain(path.join(w.root, "marketing"))?.root, w.root);
  const plain = path.join(temp, "plain");
  fs.mkdirSync(plain, { recursive: true });
  fs.writeFileSync(path.join(plain, "BUSINESS-MAP.md"), "# Some other map\n");
  assert.equal(findBrain(plain), null);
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

test("bad input stays silent", () => {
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

test("asks for a missing index line", () => {
  const w = workspace("filing");
  const video = "marketing/youtube/2026/2026-12-22-vinyl/script.md";
  w.put(video);
  const first = stop(w, [video], { id: "same" });
  assert.equal(first.decision, "block");
  assert.equal(stop(w, [video], { id: "same" }), null, "same chat");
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

test("an index line for another piece doesn't cover a file with the same name", () => {
  const w = workspace("same-name");
  const index = path.join(w.root, "marketing/youtube/INDEX.md");
  const f = "marketing/youtube/2026/new/script.md";
  w.put(f);
  for (const line of ["2026/old/script.md", "2026/new/script.md.bak", "2026/new/script.md~", "script.md", "../2026/new/script.md", "2025/new/"]) {
    fs.writeFileSync(index, `| \`${line}\` | a video |\n`);
    assert.equal(stop(w, [f])?.decision, "block", line);
  }
  for (const line of ["2026/new/script.md", "./2026/new/script.md", "2026/new/", "new/", "marketing/youtube/2026/new/", "2026\\new\\script.md"]) {
    fs.writeFileSync(index, `| \`${line}\` | a video |\n`);
    assert.equal(stop(w, [f]), null, line);
  }
});

test("a loose file in the main folder is asked about, the folder's own files are not", () => {
  const w = workspace("loose");
  w.put("proposal.md");
  assert.equal(stop(w, ["proposal.md"])?.decision, "block");
  assert.equal(stop(w, ["BUSINESS-MAP.md", "AGENTS.md", "CLAUDE.md"]), null);
  w.put("BUSINESS-MAP.md", MAP.replace("## Save new work here", "| the current proposal | `proposal.md` |\n\n## Save new work here"));
  assert.equal(stop(w, ["proposal.md"]), null);
});

test("files under Don't open, or with a private name, bring no reminder", () => {
  const w = workspace("closed", MAP.replace(/- `private-payroll[\s\S]*$/, ["- `hr/`: old employee records, confidential.", "- `sales/legal` — see `marketing/`", "- `board/` and `bank/`",
    "- `rates-2024.md`: old prices, use `sales/`", "- `secret-*/`: private", "- vault/: confidential", "- \"deals/\": confidential", "- **legal/**: secret", "- notes.md: private", "- `finance/**/pay-*.csv`: private", ""].join("\n")));
  w.put("AGENTS.md", "# Print Haus\n- Never open `keys/` or `passwords.txt`.\n- Never open taxes/ or loans/.\n");
  const closed = ["hr/jo.md", "HR/al.md", "sales/legal/case.md", "board/a.md", "bank/a.csv", "rates-2024.md", "sales/rates-2024.md", "secret-x/a.md", "vault/a.md", "deals/a.md", "legal/a.md", "notes.md", "taxes/a.md", "loans/a.md",
    "payroll/dec.csv", "private-hr/x.md", "operations/job-applicants/a.md", "sales/passwords.md", "hr-tips.md",
    "finance/2026/pay-jan.csv", "finance/pay-dec.csv", "keys/a.txt", "operations/passwords.txt"];
  const open = ["sales/quote.md", "marketing/plan.md", "marketing/thread.md", "sales/legal-tips.md", "finance/pays.md"];
  [...closed, ...open].forEach((f) => w.put(f));
  for (const f of closed) assert.equal(stop(w, [f]), null, f);
  for (const f of open) assert.equal(stop(w, [f])?.decision, "block", f);
});

test("the reminder never names a file, however the owner words the list", () => {
  const w = workspace("wording", MAP.replace(/- `private-payroll[\s\S]*$/, ["- sales/legal: confidential", '- "legal - restricted/": confidential', "- everything in deals is confidential", ""].join("\n")));
  const files = ["sales/legal/case.md", "legal - restricted/case.md", "deals/acme.md", "sales/quote.md", "proposal.md"];
  files.forEach((f) => w.put(f));
  const said = [...files.map((f) => stop(w, [f])), stop(w, files), stop(w, [], { shell: true, began: Date.now() - 60_000 })].filter(Boolean);
  assert.ok(said.length >= 4);
  for (const { reason } of said) {
    assert.equal(reason, said[0].reason, "the same words every time");
    for (const f of files) assert.ok(!reason.includes(f) && !reason.includes(path.basename(f)), f);
  }
  const kept = fs.readdirSync(path.join(temp, "state")).map((n) => fs.readFileSync(path.join(temp, "state", n), "utf8")).join("");
  assert.ok(!/\.md/.test(kept), "the marker holds no names either");
});

test("a root index, a %20 link and archives at any depth are respected", () => {
  const w = workspace("respected");
  w.put("INDEX.md", "| `proposal.md` | the current proposal |\n");
  w.put("sales/DEPARTMENT.md", "[Quote](a%20b.md)\n");
  const quiet = ["proposal.md", "sales/a b.md", "sales/archive/old.md", "sales/exports/r.csv"];
  const asked = ["sales/archive-plan.md", "sales/a c.md"];
  [...quiet, ...asked].forEach((f) => w.put(f));
  for (const f of quiet) assert.equal(stop(w, [f]), null, f);
  for (const f of asked) assert.equal(stop(w, [f])?.decision, "block", f);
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
  const files = ["marketing/ideas.md", "digital-assets/voice-dna.md", "sales/DEPARTMENT.md", "archive/x.md", "private-payroll/new.md", "README.md", "PORTABLE-BUSINESS-BRAIN.md", "package.json", ".claude/x/y.md"];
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
  assert.equal(stop(w, [], { shell: true, began: Date.now() - 60_000 })?.decision, "block");
});

test("nudges at most once in one chat", () => {
  const w = workspace("cap");
  for (let i = 0; i < 5; i++) {
    w.put(`sales/q${i}.md`);
    assert.equal(stop(w, [`sales/q${i}.md`], { id: "cap" })?.decision ?? null, i < 1 ? "block" : null);
  }
});
