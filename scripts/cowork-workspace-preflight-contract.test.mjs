import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");

const setup = read("skills/setup-aieb/SKILL.md");
const check = read("skills/check-setup/SKILL.md");
const command = read("commands/setup-aieb.md");

const preflight = setup.indexOf("## 4. Verify the Project and folder boundary (Claude in a Project or folder)");
const brainGuard = setup.indexOf("**Brain-only entitlement guard");
const stateRead = setup.indexOf("read `.claude-state/progress-state.yaml` first");
assert.ok(preflight >= 0 && brainGuard > preflight && stateRead > brainGuard, "Cowork preflight must run first, followed by Brain-only guard before reading onboarding state");
assert.match(setup, /New chat → Project → Add folder/);
assert.match(setup, /Do not inspect `.claude-state`, fetch `onboard`, scaffold, or write anything in temporary scratch space/);
assert.match(setup, /Connection ✅.*Membership ✅.*Workspace ❌ no folder attached/s);
assert.match(setup, /readable, writable root is attached and non-empty:[\s\S]*Is `<root>` the folder you want AI Employee Builder to use\?[\s\S]*Stop until they explicitly confirm/);
assert.match(setup, /workspace already exists in another Project or folder:[\s\S]*Do not create replacement state or re-onboard here/);
assert.match(setup, /reach this branch only after Step 4 verified an attached empty readable\/writable root, or after the user explicitly confirmed the named non-empty root/);
assert.match(setup, /## 6\. Offer the private Continuous Improvement Ledger/);
assert.match(setup, /"capture_mode": "pointer-only"/);
assert.match(setup, /never treat local capture as consent to send product feedback/i);
// Brain-only buyers stay on ai-business-brain BEFORE all state/resume branches, whether BUSINESS-MAP.md is missing or exists (even with unfinished YAML or legacy JSON state)
assert.match(setup, /Brain-only entitlement guard[\s\S]*never fetch or resume `onboard`\*\*,\s*even if an unfinished `\.claude-state\/progress-state\.yaml` or legacy `\.claude-state\/onboarding-progress\.json` exists/);
assert.match(setup, /if `BUSINESS-MAP\.md` is missing, fetch `get_skill\(skill_id: "ai-business-brain", path: "SKILL\.md", section: "contents"\)`/);
assert.match(setup, /if `BUSINESS-MAP\.md` already exists, treat it as active Business Brain workspace evidence/);

assert.doesNotMatch(check, /file checks don't apply/i);
assert.match(check, /probe standalone access cleanly: call `get_skill` with `skill_id: ai-business-brain`/);
assert.match(check, /do NOT diagnose a license problem or send them through account repair/);
assert.match(check, /Authored-skill home \(Builder or full membership only\)[\s\S]*without `\.claude\/skills\/`(?:, `skills\/`)? or `\.agents\/skills\/` — do NOT flag a missing skills folder as broken or offer to create it/);
assert.match(check, /Skill home missing \(`\.claude\/skills\/`, or `skills\/` on Codex when `\.agents\/skills\/` is missing too — Builder or full membership only\)[\s\S]*Never flag or offer to create `\.claude\/skills\/`, `skills\/` or `\.agents\/skills\/` on a standalone \*\*AI Business Brain\*\* plan/);
assert.match(check, /On a standalone \*\*AI Business Brain\*\* plan, a healthy workspace with `BUSINESS-MAP\.md`[\s\S]*without `\.claude\/skills\/`, `skills\/`, `\.agents\/skills\/`, or `\.claude-state\/`[\s\S]*not needed on Business Brain plan/);
assert.match(check, /`BUSINESS-MAP\.md`.*valid active workspace evidence/);
assert.match(check, /Root instructions missing or stale \(standalone AI Business Brain plan\)[\s\S]*Repair through `ai-business-brain`[\s\S]*Never fetch `onboard` or `scaffold-workspace`/);
assert.match(check, /Template version \(Builder or full membership only\)/);
assert.doesNotMatch(check, /\$1 trial week/i);
assert.match(check, /Workspace ❌ no folder attached/);
assert.match(check, /Workspace ⚠️ read-only/);
assert.match(check, /Workspace ⚠️ wrong Project/);
assert.match(check, /Workspace ⚠️ unverified/);
assert.match(check, /Connection[\s\S]*Membership[\s\S]*Workspace/);
assert.match(command, /before[^\n]*reading state or fetching onboarding/i);
assert.match(command, /plan-aware access probe[\s\S]*standalone `ai-business-brain`/);
assert.match(command, /standalone \*\*AI Business Brain\*\* buyers route directly to `ai-business-brain` \(never `onboard`\)/);
// X-Ray-only and Self-Improving AI-only buyers: their own route, before any onboarding state is read.
const oneSkillGuard = setup.indexOf("**One-skill guard");
assert.ok(oneSkillGuard > preflight && oneSkillGuard < setup.indexOf("For Builder or full-membership accounts, read `.claude-state/progress-state.yaml` first"), "one-skill guard must come after the folder check and before onboarding state");
assert.match(setup, /One-skill guard[^\n]*`business-x-ray`, `self-improving-ai` or `meta-create-skill`[^\n]*\*\*Never fetch or resume `onboard`\*\*, in a new folder or in one with an unfinished/);
assert.match(command, /X-Ray-only, Self-Improving AI-only or skill-builder-only buyers go to the skill they bought \(never `onboard` either\)/);
// The other two doors to onboarding check the plan first too.
const next = read("commands/whats-next.md");
const planGate = next.indexOf("**Check the plan before you offer or resume setup.**");
assert.ok(planGate >= 0 && planGate < next.indexOf("**No state file (fresh workspace).**") && planGate < next.indexOf("**Onboarding not complete**"), "what's next checks the plan before any setup branch");
assert.match(next, /never fetch or resume `onboard` and don't offer workspace setup, even when a state file is present\. Try `ai-business-brain`, then `business-x-ray`, then `self-improving-ai`, then `meta-create-skill`/);
const loader = read("skills/onboard/SKILL.md");
assert.ok(loader.indexOf("If it comes back locked, don't fetch `onboard`: follow the local `setup-aieb` skill") > 0 && loader.indexOf("If it comes back locked") < loader.indexOf('skill_id="onboard"'), "the onboard loader checks the plan first");
// One check everywhere: the server's check-setup, which opens for exactly the plans that include onboard.
for (const [name, text] of [["setup-aieb", setup], ["check-setup", check], ["whats-next", next]]) assert.match(text, /the server's `get_skill` with `skill_id: check-setup`, `path: SKILL\.md`, `section: contents`/, name);
assert.match(loader, /the server's `get_skill\(skill_id="check-setup"/);
assert.match(command, /via the server's `check-setup`/);
assert.match(check, /found only `business-x-ray`, `self-improving-ai` or `meta-create-skill`, skip items 1 to 5/);
assert.match(check, /\*\*X-Ray-only\*\*, \*\*Self-Improving AI-only\*\* or \*\*skill-builder-only\*\* buyers this is not a finding/);

const expectedVersion = "0.45.1";
for (const relative of ["plugin.json", ".claude-plugin/plugin.json", ".codex-plugin/plugin.json"]) {
  assert.equal(JSON.parse(read(relative)).version, expectedVersion, `${relative} version drifted`);
}
const marketplace = JSON.parse(read(".claude-plugin/marketplace.json"));
assert.equal(marketplace.metadata.version, expectedVersion);
assert.equal(marketplace.plugins[0].version, expectedVersion);
assert.equal(JSON.parse(read("skill-telemetry/config.json")).plugin_version, `ai-employee-builder-${expectedVersion}`);
assert.match(read("scripts/aieb-mcp-proxy.mjs"), /return "0\.45\.1";/);

// Members' skill stubs are loaders; any helper a frontmatter hook needs is not shipped.
for (const entry of fs.readdirSync(path.join(root, "skills"), { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const relative = `skills/${entry.name}/SKILL.md`;
  const stub = read(relative);
  const frontmatter = stub.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  assert.ok(frontmatter, `${relative} is missing frontmatter`);
  assert.doesNotMatch(frontmatter[1], /^hooks\s*:/m, `${relative} must not declare frontmatter hooks`);
}

console.log("cowork-workspace-preflight-contract.test: boundary, recovery, and version contracts pass");
