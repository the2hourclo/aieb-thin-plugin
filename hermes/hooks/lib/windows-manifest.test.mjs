// Windows/Codex regression gate for plugin hook discovery and execution.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, ".codex-plugin", "plugin.json"), "utf8"));
const hooks = JSON.parse(fs.readFileSync(path.join(root, "hooks", "hooks.json"), "utf8"));

assert.equal(manifest.hooks, "./hooks/hooks.json", "Codex manifest must explicitly declare the hook file");

const handlers = Object.entries(hooks.hooks).flatMap(([event, groups]) =>
  groups.flatMap((group) => group.hooks.map((hook) => ({ event, ...hook })))
);
assert.equal(handlers.length, 8);
// The old Stop outcome nudge stays retired; two Stop hooks are allowed: the stop-once bet check
// and the Business Brain filing check, which never asks about the same file twice.
assert.deepEqual(
  (hooks.hooks.Stop || []).flatMap((g) => g.hooks.map((h) => (h.commandWindows.match(/hooks\/(\w+)\.mjs/) || [])[1])),
  ["bet_check_stop", "brain_filing_check"],
  "only the bet check and the Brain filing check may run on Stop"
);
assert.ok(!fs.existsSync(path.join(root, "hooks", "report_nudge_stop.mjs")));

for (const handler of handlers) {
  assert.equal(typeof handler.commandWindows, "string", `${handler.event} is missing commandWindows`);
  assert.match(handler.commandWindows, /process\.env\.PLUGIN_ROOT/);
  assert.match(handler.commandWindows, /process\.env\.CLAUDE_PLUGIN_ROOT/);
  // On Windows without Git Bash a failing PreToolUse hook blocks the tool call unless it says to continue.
  if (handler.event === "PreToolUse") assert.equal(handler.onFailure, "continue");
  assert.doesNotMatch(handler.commandWindows, /2>\/dev\/null|\|\|\s*true|\$\{CLAUDE_PLUGIN_ROOT\}/);
}

const roadmap = handlers.find((handler) => /roadmap_nudge\.mjs/.test(handler.commandWindows));
assert.ok(roadmap, "roadmap Windows hook command is missing");

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "aieb-codex-hook-test-"));
const fixture = path.join(tempRoot, "workspace");
const pluginData = path.join(tempRoot, "plugin-data");
fs.mkdirSync(path.join(fixture, ".claude-state"), { recursive: true });
fs.writeFileSync(
  path.join(fixture, ".claude-state", "onboarding-progress.json"),
  JSON.stringify({ completed_at: "2026-08-29T00:00:00.000Z" }),
  "utf8"
);

try {
  const result = spawnSync(roadmap.commandWindows, {
    cwd: root,
    shell: true,
    encoding: "utf8",
    input: JSON.stringify({ hook_event_name: "SessionStart", source: "startup", cwd: fixture }),
    env: {
      ...process.env,
      PLUGIN_ROOT: root,
      CLAUDE_PLUGIN_ROOT: root,
      PLUGIN_DATA: pluginData
    }
  });

  assert.equal(result.status, 0, result.stderr || "Windows hook command failed");
  const response = JSON.parse(result.stdout);
  assert.equal(response.hookSpecificOutput.hookEventName, "SessionStart");
  assert.match(response.hookSpecificOutput.additionalContext, /roadmap/i);
} finally {
  const resolvedTemp = path.resolve(tempRoot);
  const resolvedOsTemp = path.resolve(os.tmpdir()) + path.sep;
  if (resolvedTemp.startsWith(resolvedOsTemp)) fs.rmSync(resolvedTemp, { recursive: true, force: true });
}

console.log("windows-manifest.test: Codex executed the SessionStart hook command; only the bet and Brain filing checks run on Stop");
