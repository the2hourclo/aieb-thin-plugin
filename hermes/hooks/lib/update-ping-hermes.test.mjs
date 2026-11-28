import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const hook = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../update_ping.mjs");
const install = "hermes plugins install the2hourclo/aieb-thin-plugin/hermes";
const valid = { latest: "10.0.3", min: "0.1.0", update_commands: [install + " --force"] };
const throttle = (dir) => path.join(dir, ".clo-os-state/ai-employee-builder-update-ping.json");

async function fixture(callback) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aieb-hermes-feed-"));
  let channel = valid;
  const server = http.createServer((_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ latest: "99.0.0", min: "98.0.0", claude_md_template: 99, hermes: channel }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const run = async (data) => {
    const child = spawn(process.execPath, [hook], {
      cwd: dir, windowsHide: true,
      env: { ...process.env, AIEB_RUNTIME: "hermes-agent", AIEB_PLUGIN_VERSION: "0.1.0",
        PLUGIN_DATA: data, AIEB_VERSION_URL: `http://127.0.0.1:${server.address().port}/version` }
    });
    let stdout = "", stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.stdin.end(JSON.stringify({ cwd: dir }));
    const status = await new Promise((resolve, reject) => { child.on("error", reject); child.on("close", resolve); });
    assert.equal(status, 0, stderr);
    return stdout;
  };
  try {
    fs.writeFileSync(path.join(dir, "AGENTS.md"), "managed-by-ai-employee-builder:intro:start v=0");
    await callback({ dir, run, set: (value) => { channel = value; } });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("Hermes rejects malformed versions and commands without throttling a later valid feed", async () => {
  await fixture(async ({ dir, run, set }) => {
    const invalid = [null, [], "0.2.0", {}, { ...valid, update_commands: [] },
      { ...valid, update_commands: "bad" }];
    for (const version of ["99.invalid", "bad", "1", "v1.2.3", "1..2", "1.2.", " 1.2", "1.2\n", "1.2-beta", "1.2+build", "", 1.2, null]) {
      for (const field of ["latest", "min"]) invalid.push({ ...valid, [field]: version });
    }
    for (const command of ["hermes plugins update ai-employee-builders", "echo feed-command", "", " ", null, 42,
      install, install + " --force'", install + ' --force"',
      install + " --force --auth oauth", '"' + install + ' --force"',
      install + "-wrong --force", install + "/wrong", " " + install,
      install + " --force; hermes plugins update ai-employee-builders",
      install + " --force && echo bad", install + "\nhermes plugins update ai-employee-builders",
      install + " --note 'hermes plugins update ai-employee-builders'"]) {
      invalid.push({ ...valid, update_commands: [command] });
    }
    invalid.push({ ...valid, update_commands: [install + " --force", install + " --force"] });
    for (const [index, channel] of invalid.entries()) {
      const data = path.join(dir, String(index));
      set(channel);
      assert.equal(await run(data), "", JSON.stringify(channel));
      assert.equal(fs.existsSync(throttle(data)), false, "invalid feed must not count as a successful check");
      set(valid);
      assert.match(await run(data), /v10\.0\.3/, "valid retry must still remind");
      assert.ok(fs.existsSync(throttle(data)));
    }
  });
});

test("Hermes accepts dotted numeric release lines and supported install commands only", async () => {
  await fixture(async ({ dir, run, set }) => {
    const channels = [valid,
      { latest: "1.2", min: "1.2", update_commands: [" \t" + install + " --force\n"] },
      { latest: "0.1.0", min: "0.1.0", update_commands: [install + " --force"] }];
    for (const [index, channel] of channels.entries()) {
      set(channel);
      const data = path.join(dir, String(index));
      const output = await run(data);
      if (index === 2) assert.equal(output, "");
      else {
        const context = JSON.parse(output).hookSpecificOutput.additionalContext;
        for (const command of channel.update_commands) assert.ok(context.includes(command.trim()));
        assert.match(context, index === 1 ? /below the minimum supported v1\.2/ : /v10\.0\.3/);
        assert.doesNotMatch(context, /v99\.0\.0|workspace map|hermes plugins update/);
      }
      assert.ok(fs.existsSync(throttle(data)));
      assert.equal(await run(data), "", "successful check retains the existing throttle");
    }
  });
});
