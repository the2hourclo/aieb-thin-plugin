// Separate distributions share hook logic, but never each other's loader roots.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const json = (file) => JSON.parse(read(file));
const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const full = path.join(dir, entry.name);
  return entry.isDirectory() ? files(full) : [full];
});
const listing = (dir) => files(path.join(root, dir)).map((file) => path.relative(path.join(root, dir), file).replaceAll("\\", "/")).sort();
const upstream = listing("hooks");
const hermes = listing("hermes/hooks");
const shared = hermes.filter((file) => upstream.includes(file));
assert.ok(shared.includes("update_ping.mjs") && shared.includes("onboard_nudge.mjs") && shared.includes("retro_nudge.mjs"));
for (const file of shared) {
  assert.equal(read(`hermes/hooks/${file}`).replace(/\r\n/g, "\n"), read(`hooks/${file}`).replace(/\r\n/g, "\n"),
    `Hook drift: ${file}; update both hooks/ and hermes/hooks/`);
}
console.log(`hermes hook drift: ${shared.length} shared files match after EOL normalization; ` +
  `${shared.filter((file) => fs.readFileSync(path.join(root, "hooks", file)).equals(fs.readFileSync(path.join(root, "hermes/hooks", file)))).length} byte-identical`);
console.log(`Only hooks/: ${JSON.stringify(upstream.filter((file) => !hermes.includes(file)))}`);
console.log(`Only hermes/hooks/: ${JSON.stringify(hermes.filter((file) => !upstream.includes(file)))}`);

// Claude and Agent Plugins use fixed top-level discovery folders when omitted.
// Codex explicitly points at skills/ and hooks/hooks.json. No manifest may add
// hermes/ (or a broad glob) as a component root or Python entry point.
const components = { skills: "./skills/", commands: "./commands/", agents: "./agents/", hooks: "./hooks/hooks.json", mcpServers: "./.mcp.json" };
for (const file of [".claude-plugin/plugin.json", ".codex-plugin/plugin.json", "plugin.json"]) {
  const manifest = json(file);
  for (const [key, expected] of Object.entries(components)) {
    if (manifest[key] !== undefined) assert.equal(manifest[key], expected, `${file}: ${key} must stay at its top-level component root`);
  }
  assert.doesNotMatch(JSON.stringify(manifest), /hermes|\.py\b|\*\*/i, `${file} must not reference the Hermes distribution`);
}
assert.equal(json(".codex-plugin/plugin.json").skills, "./skills/");
assert.equal(json(".codex-plugin/plugin.json").hooks, "./hooks/hooks.json");
for (const file of [".claude-plugin/marketplace.json", ".agents/plugins/marketplace.json"]) {
  const marketplace = json(file);
  assert.equal(marketplace.plugins.length, 1, `${file} exposes only the thin plugin`);
  assert.equal(marketplace.plugins[0].source, "./");
  assert.equal(marketplace.plugins[0].name, "ai-employee-builder");
  assert.doesNotMatch(JSON.stringify(marketplace), /hermes|\.py\b/);
}
for (const dir of ["skills", "commands", "agents", "hooks"]) {
  assert.ok(!listing(dir).some((file) => /\.py$/i.test(file)), `${dir} cannot contain Hermes Python modules`);
}
for (const file of ["plugin.yaml", "__init__.py"]) assert.ok(!fs.existsSync(path.join(root, file)), `${file} belongs only in hermes/`);
assert.match(read("hermes/plugin.yaml"), /^version: 0\.1\.0$/m);
assert.ok(!files(path.join(root, "hermes")).some((file) => /BUILD[_-]REPORT/i.test(path.basename(file))), "build provenance must not ship in hermes/");
for (const file of ["README.md", "hermes/README.md"]) {
  assert.ok(read(file).includes("hermes plugins install the2hourclo/aieb-thin-plugin/hermes --force"));
  assert.ok(read(file).includes("https://api.aiemployeebuilders.com/mcp"));
  assert.doesNotMatch(read(file), /hermes plugins update\b/);
}
assert.equal(json(".mcp.json").mcpServers.aieb.url, "https://api.aiemployeebuilders.com/mcp");
assert.equal(json("mcp.json").mcpServers.aieb.url, "https://api.aiemployeebuilders.com/mcp");
// Claude Code reads .mcp.json, where the remote type is "http". Codex (seen on 0.172 and 0.180)
// and Agent Plugins hosts such as Antigravity read mcp.json and skip any type but "streamable-http".
assert.equal(json(".mcp.json").mcpServers.aieb.type, "http");
assert.equal(json("mcp.json").mcpServers.aieb.type, "streamable-http");
console.log("hermes packaging contract: separate loader roots, connectors, versions and member instructions pass");
