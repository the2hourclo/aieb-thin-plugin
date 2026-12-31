// Hermes opt-ins must not alter Claude Code/app or Codex reminders by default.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

async function run(script, cwd, data, overrides = {}) {
  const env = { ...process.env };
  for (const key of ["PLUGIN_ROOT", "CLAUDE_PLUGIN_ROOT", "AIEB_RUNTIME", "AIEB_AUTHORING_SKILLS", "AIEB_PLUGIN_VERSION", "AIEB_VERSION_URL"]) delete env[key];
  Object.assign(env, { CLAUDE_PLUGIN_ROOT: root, PLUGIN_DATA: data }, overrides);
  const child = spawn(process.execPath, [path.join(root, "hooks", `${script}.mjs`)], { cwd, env, windowsHide: true });
  let stdout = "", stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  child.stdin.end(JSON.stringify({ hook_event_name: "SessionStart", cwd }));
  const status = await new Promise((resolve, reject) => { child.on("error", reject); child.on("close", resolve); });
  assert.equal(status, 0, stderr);
  return stdout ? JSON.parse(stdout).hookSpecificOutput.additionalContext : "";
}

test("Claude Code/app and Codex ignore Hermes versions and feed without the runtime gate", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aieb-runtime-gates-"));
  const server = http.createServer((_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ latest: "99.0.0", min: "0.0.1",
      hermes: { latest: "77.0.0", min: "66.0.0", update_commands: ["hermes-only-command"] } }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}/version`;
    for (const host of ["claude-code", "claude-desktop", "codex"]) {
      const hostEnv = { AIEB_VERSION_URL: url, ...(host === "codex" ? { PLUGIN_ROOT: root } : {}) };
      const baseline = await run("update_ping", dir, path.join(dir, host, "baseline"), hostEnv);
      const optedOut = await run("update_ping", dir, path.join(dir, host, "opted-out"), {
        ...hostEnv, AIEB_RUNTIME: host, AIEB_PLUGIN_VERSION: "55.0.0"
      });
      assert.equal(optedOut, baseline, `${host} output is unchanged`);
      assert.match(baseline, /v99\.0\.0/);
      assert.doesNotMatch(baseline, /hermes-only-command|v77\.0\.0|v55\.0\.0/);
      assert.doesNotMatch(baseline, /plugin add|plugin install/, "installing again never updates");
      assert.ok(baseline.includes(host === "codex" ? "quit Codex fully" : "Claude desktop app: Browse plugins"));
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("empty skills folders retain legacy onboarding behavior unless Hermes or the override is set", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aieb-authoring-gates-"));
  try {
    for (const folder of [".agents/skills", ".claude/skills", "override-skills"]) fs.mkdirSync(path.join(dir, folder), { recursive: true });
    for (const host of ["claude-code", "claude-desktop", "codex"]) {
      assert.equal(await run("onboard_nudge", dir, path.join(dir, host), {
        AIEB_RUNTIME: host, ...(host === "codex" ? { PLUGIN_ROOT: root } : {})
      }), "", `${host} still treats the existing folder as onboarded`);
    }
    assert.match(await run("onboard_nudge", dir, path.join(dir, "hermes"), { AIEB_RUNTIME: "hermes-agent" }), /fresh workspace/i);
    assert.match(await run("onboard_nudge", dir, path.join(dir, "override"), { AIEB_AUTHORING_SKILLS: path.join(dir, "override-skills") }), /fresh workspace/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
