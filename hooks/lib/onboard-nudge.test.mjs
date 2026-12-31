// SessionStart onboarding nudge: build requests go to the meta-create-skill front door, a fresh
// workspace with no build request gets one offer, and the mid-flight and silent branches are unchanged.
// The hook runs before the member's first message exists, so what is tested is the instruction it hands the model.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const hook = path.join(root, "hooks", "onboard_nudge.mjs");
const source = fs.readFileSync(hook, "utf8").replace(/\r\n/g, "\n");

// The one member-facing line, read from its single constant in the hook source.
const constant = /const FRESH_OFFER_LINE =\n((?:\s+"(?:[^"\\]|\\.)*"(?: \+)?\n?)+);/.exec(source);
assert.ok(constant, "the offer line is one constant in the hook source");
const OFFER = [...constant[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse(`"${m[1]}"`)).join("");
assert.equal(OFFER, "Looks like AI Employee Builders is freshly installed here. Want me to help you get started? I'll set things up around your business, one step at a time.");
assert.equal(source.split("Want me to help you get started?").length - 1, 1, "the wording lives in exactly one place");

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "aieb-onboard-nudge-"));
let scenario = 0;
function workspace(setup = () => {}) {
  const dir = path.join(temp, `workspace-${++scenario}`);
  fs.mkdirSync(dir, { recursive: true });
  setup(dir);
  return dir;
}
const put = (dir, relative, body = "") => {
  const file = path.join(dir, ...relative.split("/"));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
};
function fire(dir, { source: eventSource = "startup", codex = false, data = path.join(temp, "plugin-data") } = {}) {
  const env = { ...process.env, PLUGIN_DATA: data };
  delete env.PLUGIN_ROOT;
  delete env.CLAUDE_PLUGIN_ROOT;
  if (codex) env.PLUGIN_ROOT = root;
  const result = spawnSync(process.execPath, [hook], { encoding: "utf8", env, input: JSON.stringify({ hook_event_name: "SessionStart", source: eventSource, cwd: dir }) });
  assert.equal(result.status, 0, result.stderr);
  if (!result.stdout.trim()) return null;
  const output = JSON.parse(result.stdout).hookSpecificOutput;
  assert.equal(output.hookEventName, "SessionStart");
  return output.additionalContext;
}

// Only the server knows the plan, so the instruction itself must check it before `onboard` is ever
// fetched. The same text reaches every buyer; these assertions follow it for each single-skill plan.
const FETCH_ONBOARD = /`skill_id: onboard`|`get_skill` tool for `onboard`/g;
function planChecked(text, label) {
  const check = text.indexOf("call the server's `get_skill` with `skill_id: check-setup`");
  const locked = text.indexOf("If it comes back locked, never fetch or resume `onboard`", check);
  const opens = text.indexOf("Only if `check-setup` opens, ", locked);
  const fetches = [...text.matchAll(FETCH_ONBOARD)].map((m) => m.index);
  assert.ok(check >= 0 && locked > check && opens > locked, `${label}: the plan is checked, with a locked branch`);
  assert.ok(fetches.length === 1 && fetches[0] > opens, `${label}: onboard is fetched only after the plan check opens`);
  const route = text.slice(locked, opens);
  // What each plan opens, from the server's plan list on 31 Dec 2026. Walk the text the way a buyer's chat would.
  const gate = /`skill_id: ([a-z-]+)`/.exec(text.slice(check))[1];
  const order = [...route.matchAll(/`([a-z-]+)`/g)].map((m) => m[1]).filter((id) => id !== "onboard" && id !== "get_skill");
  for (const [plan, opens_, lands] of [
    ["Business Brain", ["ai-business-brain"], "ai-business-brain"],
    ["X-Ray", ["business-x-ray"], "business-x-ray"],
    ["Brain and X-Ray", ["ai-business-brain", "business-x-ray"], "ai-business-brain"],
    ["Self-Improving AI", ["self-improving-ai"], "self-improving-ai"],
    ["skill builder alone", ["meta-create-skill"], "meta-create-skill"],
    ["Challenge before its start", ["onboard", "check-setup", "business-x-ray"], "onboard"],
    ["Builder membership", ["onboard", "check-setup", "meta-create-skill", "ai-business-brain", "business-x-ray"], "onboard"]
  ]) assert.equal(opens_.includes(gate) ? "onboard" : order.find((id) => opens_.includes(id)), lands, `${label}: ${plan}`);
  assert.match(route, /stop at the first that opens and carry on with that skill/);
  assert.match(route, /Leave any setup files in this folder as they are/);
}

try {
  // ---- Fresh workspace: conditional routing, one offer -------------------------------------------------------------
  const fresh = fire(workspace());
  assert.ok(fresh, "a fresh workspace is nudged");
  assert.ok(fresh.includes(OFFER), "the offer line is used as written");
  assert.equal(fresh.split(OFFER).length - 1, 1, "the line appears once");
  const brainRoute = fresh.indexOf("(0) If it asks to build, set up, update, save to, tidy, or export their Business Brain");
  const build = fresh.indexOf("(1) If it asks for an AI Employee or a job to automate");
  const other = fresh.indexOf("(2) If it is anything else");
  assert.ok(brainRoute >= 0 && build > brainRoute && other > build && fresh.indexOf(OFFER) > other, "Brain and build requests are routed before the offer is allowed");
  assert.match(fresh, /save this to my business brain/);
  assert.match(fresh, /export my business brain for ChatGPT/);
  assert.match(fresh, /load the `ai-business-brain` skill directly — do NOT route to `meta-create-skill` or `onboard`/);
  assert.match(fresh, /load the `meta-create-skill` skill and follow its front door/);
  assert.match(fresh, /runs setup as part of the build, so do NOT offer onboarding separately and do NOT say the offer line in \(2\)/);
  assert.match(fresh, /\(1b\) If it asks for help getting started/);
  assert.match(fresh, /call `find_skill` with the query "help me get started" and open the unlocked skill it names/);
  assert.match(fresh, /On a yes, follow \(1b\)/);
  const startRule = fresh.slice(fresh.indexOf("(1b) If it asks"), other);
  assert.doesNotMatch(startRule, /meta-create-skill|ai-business-brain|business-x-ray/, "no match never sends a member to a skill their plan may not include");
  assert.match(startRule, /If it names none, don't open a skill as a guess: ask what they want done first, then call `find_skill` with their answer/);
  assert.match(fresh, /offer ONCE/);
  assert.match(fresh, /if the user says no, accept it gracefully and stay silent/);
  assert.match(fresh, /\(3\) If their first message is already about onboarding/);
  assert.match(fresh, /get_skill` tool for `onboard`/);
  planChecked(fresh.slice(fresh.indexOf("(3) If their first message")), "fresh workspace");
  assert.match(fresh, /If the host asks the user to connect AI Employee Builder/);
  assert.doesNotMatch(fresh, /connect AIEB/);
  assert.match(fresh, /Don't ask for a license key in chat/);
  assert.doesNotMatch(fresh, /walk you through building your first custom skill|say 'onboard me'|set up the authoring folders/, "the old onboarding pitch is gone");
  console.log("onboard-nudge: a fresh workspace routes build requests to the front door and offers the single line otherwise");

  // ---- Once per workspace, at most three times ---------------------------------------------------------------------
  const capped = workspace();
  const data = path.join(temp, "capped-data");
  const seen = [1, 2, 3, 4].map(() => fire(capped, { data }));
  assert.deepEqual(seen.map(Boolean), [true, true, true, false], "three nudges, then silent forever");

  // ---- Silent branches ----------------------------------------------------------------------------------------------
  assert.equal(fire(workspace(), { source: "compact" }), null, "compaction never nudges");
  assert.equal(fire(workspace((dir) => put(dir, ".claude/skills/reply/SKILL.md", "x"))), null, "a workspace with authored skills is not fresh");
  assert.equal(fire(workspace((dir) => put(dir, ".claude/skills/reply/SKILL.md", "x")), { codex: false }), null);
  assert.ok(fire(workspace((dir) => put(dir, ".claude/skills/reply/SKILL.md", "x")), { codex: true }), "Codex looks in skills and .agents/skills, not .claude/skills");
  assert.equal(fire(workspace((dir) => put(dir, "skills/reply/SKILL.md", "x")), { codex: true }), null);
  assert.ok(fire(workspace((dir) => put(dir, "skills/first-aid.txt", "x")), { codex: true }), "an everyday folder called skills is not an AI Employee");
  assert.equal(fire(workspace((dir) => put(dir, ".agents/skills/reply/SKILL.md", "x")), { codex: true }), null);
  assert.equal(fire(workspace((dir) => put(dir, ".claude-state/progress-state.yaml", "onboarding:\n  completed_at: 2026-09-01\n"))), null, "onboarded (state file) is silent");
  assert.equal(fire(workspace((dir) => put(dir, ".claude-state/onboarding-progress.json", JSON.stringify({ completed_at: "2026-09-01", phases: {} })))), null, "onboarded (legacy record) is silent");
  assert.equal(fire(workspace((dir) => put(dir, "BUSINESS-MAP.md", "# Business Map\n"))), null, "existing AI Business Brain workspace (BUSINESS-MAP.md) is silent on Claude");
  assert.equal(fire(workspace((dir) => put(dir, "BUSINESS-MAP.md", "# Business Map\n")), { codex: true }), null, "existing AI Business Brain workspace (BUSINESS-MAP.md) is silent on Codex");
  console.log("onboard-nudge: silent after three nudges, on compaction, and once skills, BUSINESS-MAP.md, or onboarding exist");

  // ---- Mid-flight onboarding checks the plan -------------------------------------------------------------------------
  for (const [label, setup] of [
    ["state file", (dir) => put(dir, ".claude-state/progress-state.yaml", "onboarding:\n  completed_at: null\n  current_step: \"map your business\"\n  phases:\n    scaffold: completed\n    business-os: in-progress\n")],
    ["legacy record", (dir) => put(dir, ".claude-state/onboarding-progress.json", JSON.stringify({ completed_at: null, current_step: "map your business", phases: { scaffold: "completed", "business-os": "in-progress" } }))]
  ]) {
    const midFlight = fire(workspace(setup));
    assert.ok(midFlight, `${label}: mid-flight is nudged`);
    assert.match(midFlight, /MID-ONBOARDING — setup started here but never finished/);
    assert.match(midFlight, /scaffold: completed · business-os: in-progress/);
    assert.match(midFlight, /NEVER restart onboarding from scratch/);
    assert.match(midFlight, /do their thing first and offer the resume once, at a natural pause/);
    assert.match(midFlight, /standalone AI Business Brain access.*stay on `ai-business-brain` and do NOT push Builder onboarding/);
    planChecked(midFlight, label);
    assert.ok(midFlight.indexOf("say in ONE line where you both left off") > midFlight.indexOf("Only if `check-setup` opens, "), `${label}: nobody hears about unfinished setup before the plan check`);
    assert.ok(!midFlight.includes(OFFER), `${label}: the fresh-workspace offer is not made mid-flight`);

    // Mid-flight state alongside BUSINESS-MAP.md stays entitlement-aware on both Claude and Codex
    for (const codex of [false, true]) {
      const mixed = fire(workspace((dir) => { setup(dir); put(dir, "BUSINESS-MAP.md", "# Business Map\n"); }), { codex });
      assert.ok(mixed, `${label} (codex=${codex}): mixed mid-flight emits entitlement-aware resume`);
      planChecked(mixed, `${label} with a map (codex=${codex})`);
      assert.match(mixed, /`BUSINESS-MAP\.md` already exists here.*stay on `ai-business-brain` and do NOT push Builder onboarding/);
    }
  }
  // X-Ray in flight: straight to the X-Ray; a Self-Improving AI-only buyer is still kept off onboard.
  for (const [label, setup] of [
    ["state file", (dir) => put(dir, ".claude-state/progress-state.yaml", "onboarding:\n  completed_at: null\n  current_step: \"Business X-Ray\"\n")],
    ["legacy record", (dir) => put(dir, ".claude-state/onboarding-progress.json", JSON.stringify({ completed_at: null, current_step: "Business X-Ray", phases: {} }))]
  ]) {
    const xray = fire(workspace(setup));
    assert.match(xray, /`skill_id: business-x-ray`.*If that comes back locked, never fetch or resume `onboard`.*`self-improving-ai`/, `${label}: X-Ray in flight`);
    assert.equal([...xray.matchAll(FETCH_ONBOARD)].length, 0, `${label}: X-Ray in flight never fetches onboard`);
  }
  console.log("onboard-nudge: the mid-flight resume branch checks the plan and never makes the fresh-workspace offer");
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
