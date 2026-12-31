#!/usr/bin/env node
/**
 * SessionStart hook (Node port of onboard_nudge.py): offer onboarding when the
 * workspace looks fresh, and RESUME onboarding when it started but never
 * finished. This hook is optional host automation; connector authentication is
 * owned by the remote MCP and never depends on this local Node process.
 *
 * Three workspace states, three behaviors (mutually exclusive with
 * roadmap_nudge, which owns the post-onboarding ladder):
 *   - FRESH (no state, no skills)      → a first message that asks for an AI Employee
 *     goes to the meta-create-skill front door (it runs setup as part of the build);
 *     "help me get started" asks find_skill, which knows the plan (a $7 Brain buyer
 *     can't open meta-create-skill); anything else gets ONE offer to help (max 3 nudges)
 *   - MID-ONBOARDING (state, not done) → inject the resume context EVERY
 *     session, with the current phase/step, so a buyer who says "hi" gets
 *     picked up exactly where they left off (e.g. scaffold done, Business
 *     X-Ray in progress → resume the X-Ray). No cap: this is situational
 *     awareness, not a nag — the text tells the model to follow the user's
 *     lead. (Origin: 2026-07-19 — mid-onboarding was a dead zone: onboard_nudge
 *     saw "not fresh", roadmap_nudge saw "not onboarded", nobody spoke.)
 *   - ONBOARDED → silent; roadmap_nudge takes over.
 *
 * "Fresh" = onboarding has never run here AND no skills have been authored:
 *   - no `.claude-state/progress-state.yaml`, AND
 *   - no `.claude-state/onboarding-progress.json`, AND
 *   - no `.claude/skills/` folder.
 *
 * Politeness rules (identical to the Python original):
 *   - At most MAX_NUDGES reminders per workspace, then silent forever. Count
 *     stored user-global (~/.claude/.clo-os-state/), keyed by a hash of the
 *     workspace path — NEVER writes into the buyer's project folder.
 *   - Skipped on `source == "compact"`.
 *   - additionalContext only; never blocks the buyer's first request.
 *
 * All failure modes exit 0 silently.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { stateFilePath, readState, onboardingComplete, xrayIsCurrent } from "./lib/state.mjs";

const PLUGIN_NAME = "ai-employee-builder";
const MAX_NUDGES = 3;
const IS_CODEX = Boolean(process.env.PLUGIN_ROOT);
const IS_HERMES = process.env.AIEB_RUNTIME === "hermes-agent";
const LEGACY_CODEX_SKILLS = path.join(".agents", "skills");
const AUTHORING_SKILLS = process.env.AIEB_AUTHORING_SKILLS ? [process.env.AIEB_AUTHORING_SKILLS]
  : IS_HERMES ? [LEGACY_CODEX_SKILLS] : IS_CODEX ? ["skills", LEGACY_CODEX_SKILLS] : [path.join(".claude", "skills")];
// An empty folder counts on Claude and in Codex's earlier home. "skills" is an everyday name, so it needs a real skill inside.
const NEEDS_A_SKILL = (home) => IS_HERMES || Boolean(process.env.AIEB_AUTHORING_SKILLS) || home === "skills";

function claudeRoot() {
  if (process.env.PLUGIN_DATA) return process.env.PLUGIN_DATA;
  const home = process.env.USERPROFILE || process.env.HOME || os.homedir();
  return path.join(home, ".claude");
}

function logEvent(stage, fields = {}) {
  try {
    const logPath = path.join(claudeRoot(), ".clo-os-state", `${PLUGIN_NAME}-hooks.log`);
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    const record = {
      ts: new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00"),
      hook: "onboard_nudge",
      stage,
      plugin: PLUGIN_NAME,
      ...fields
    };
    fs.appendFileSync(logPath, JSON.stringify(record) + "\n", "utf8");
  } catch {
    // never block on logging
  }
}

function isFreshWorkspace(cwd) {
  try {
    // Unified state file (progress-state.yaml) or AI Business Brain map present -> not fresh.
    if (fs.existsSync(stateFilePath(cwd))) return false;
    if (fs.existsSync(path.join(cwd, ".claude-state", "onboarding-progress.json"))) return false;
    if (fs.existsSync(path.join(cwd, "BUSINESS-MAP.md"))) return false;
    for (const home of AUTHORING_SKILLS) {
      const skillsPath = path.resolve(cwd, home);
      if (!fs.existsSync(skillsPath) || !fs.statSync(skillsPath).isDirectory()) continue;
      if (!NEEDS_A_SKILL(home) || fs.readdirSync(skillsPath, { recursive: true }).some((name) => /(^|[\\/])SKILL\.md$/i.test(String(name)))) return false;
    }
  } catch {
    return false;
  }
  return true;
}

function counterPath(cwd) {
  let key;
  try {
    key = fs.realpathSync(cwd);
  } catch {
    key = String(cwd);
  }
  const safe = crypto.createHash("sha1").update(String(key), "utf8").digest("hex").slice(0, 16);
  return path.join(claudeRoot(), ".clo-os-state", `aeb-onboard-nudge-${safe}.json`);
}

function getCount(counterFile) {
  try {
    const count = JSON.parse(fs.readFileSync(counterFile, "utf8")).count;
    return Number.isFinite(Number(count)) ? Math.trunc(Number(count)) : 0;
  } catch {
    return 0;
  }
}

function bumpCount(counterFile, cwd, newCount) {
  try {
    fs.mkdirSync(path.dirname(counterFile), { recursive: true });
    fs.writeFileSync(
      counterFile,
      JSON.stringify({
        count: newCount,
        cwd: String(cwd),
        last: new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00")
      }),
      "utf8"
    );
  } catch {
    // best-effort
  }
}

// Buyers of a single skill (Business Brain, X-Ray, Self-Improving AI or the skill builder) have no
// `onboard` access, and only the server knows the plan. Every branch below that can reach `onboard`
// carries this check. It asks for the server's `check-setup` because the server opens that skill for
// exactly the plans that include `onboard`; `meta-create-skill` is also sold alone, so it proves nothing. It is spelled out here because Hermes ships the hooks without the
// `setup-aieb` skill.
const ONE_SKILL_PLAN =
  "never fetch or resume `onboard`: call `get_skill` the same way for `ai-business-brain`, then `business-x-ray`, then " +
  "`self-improving-ai`, then `meta-create-skill`, stop at the first that opens and carry on with that skill, which is the one they bought. Leave any setup " +
  "files in this folder as they are. If none opens, pass on the server's message once and stop";
const PLAN_CHECK =
  "check their plan before anything else: call the server's `get_skill` with `skill_id: check-setup`, `path: SKILL.md`, " +
  "`section: contents`, only to see whether it opens; don't run it and don't use the local copy (a request to sign in is not a lock; let it finish, then try again). If it comes back locked, " +
  `${ONE_SKILL_PLAN}. Only if \`check-setup\` opens, `;

// The one line a member may be offered on a fresh workspace. Change the wording
// here and nowhere else; the tests read this constant from the source.
const FRESH_OFFER_LINE =
  "Looks like AI Employee Builders is freshly installed here. Want me to help you get started? " +
  "I'll set things up around your business, one step at a time.";

// The hook runs before the member's first message exists, so it hands the model a
// conditional instruction: a build request goes straight to the front door, which
// runs setup as part of the build; only a fresh workspace with no build request
// gets the single offer above.
//
// The remote OAuth credential is deliberately host-managed, so a plugin hook
// cannot and should not infer connection state from ~/.aieb-mcp. The paid-tool
// probe is authoritative: if authentication is missing, the host opens its
// normal Connect flow before the tool call continues.
const NUDGE_REMOTE =
  `[${PLUGIN_NAME} hook] This looks like a fresh workspace for the ai-employee-builder ` +
  "plugin — onboarding hasn't run here and no skills have been authored yet. Route the " +
  "user's FIRST message like this. " +
  "(0) If it asks to build, set up, update, save to, tidy, or export their Business Brain (\"build my business brain\", " +
  "\"set up my business brain\", \"start my business brain\", \"update my business brain\", \"save this to my business brain\", " +
  "\"tidy my business brain\", \"export my business brain for ChatGPT\", \"export my business brain for Grok\"), load the `ai-business-brain` skill " +
  "directly — do NOT route to `meta-create-skill` or `onboard` and do NOT say the offer line in (2). " +
  "(1) If it asks for an AI Employee or a job to automate (build, hire or create an AI " +
  "Employee; automate something), load the `meta-create-skill` skill and follow its front door. The front " +
  "door checks the folder and runs setup as part of the build, so do NOT offer " +
  "onboarding separately and do NOT say the offer line in (2). " +
  "(1b) If it asks for help getting started (\"help me get started\", \"I just installed this\", \"I don't know " +
  "where to start\"), call `find_skill` with the query \"help me get started\" and open the unlocked skill it names: plans " +
  "start in different places, and only the server knows this member's plan. If it names none, don't open a skill as a guess: ask what they want done first, then call `find_skill` with their answer. Don't say the offer line in (2). " +
  "(2) If it is anything else, do what they asked first. Then, at a natural pause, " +
  `offer ONCE, casually: "${FRESH_OFFER_LINE}" On a yes, follow (1b), or (1) if they name a job to automate. Many buyers install this into an ` +
  "existing project, so don't push a folder scaffold on them — if the user says no, " +
  "accept it gracefully and stay silent. " +
  "(3) If their first message is already about onboarding (\"onboard me\", \"set up my " +
  `workspace\"), ${PLAN_CHECK}call the paid \`get_skill\` tool for \`onboard\`. ` +
  "If the host asks the user to connect AI Employee Builder, let its native secure browser flow finish " +
  "and then retry. Don't ask for a license key in chat and don't double-offer.";

// Legacy per-phase progress file written by the onboard skill. Returns the
// parsed object or null; a file with completed_at set is NOT mid-flight.
function readOnboardingProgress(cwd) {
  try {
    const p = path.join(cwd, ".claude-state", "onboarding-progress.json");
    if (!fs.existsSync(p)) return null;
    const data = JSON.parse(fs.readFileSync(p, "utf8"));
    return data && typeof data === "object" && !Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}

// Compact human-readable summary of where onboarding stands, e.g.
// "scaffold: completed · business-os: completed · first-skill: in-progress".
function summarizePhases(phases) {
  if (!phases || typeof phases !== "object" || Array.isArray(phases)) return "";
  return Object.entries(phases)
    .map(([name, status]) => `${name}: ${status}`)
    .join(" · ");
}

function buildResumeNudge(detail, xray = false, hasBrainMap = false) {
  const resume = xray
    ? "fetch `get_skill` with `skill_id: business-x-ray`, `path: SKILL.md` and let it resume its own map " +
      `rather than restarting. If that comes back locked, ${ONE_SKILL_PLAN}`
    : `${PLAN_CHECK}` +
      "fetch `get_skill` with `skill_id: onboard`, `path: SKILL.md` and let it resume (it skips completed " +
      "phases; if the in-progress step is the Business X-Ray, it hands off to `business-x-ray`, which " +
      "resumes its own map rather than restarting)";
  const brainNote = hasBrainMap
    ? " Note: `BUSINESS-MAP.md` already exists here — if the user asks about their Business Brain or only has " +
      "standalone AI Business Brain access (without Builder `onboard` access), stay on `ai-business-brain` and " +
      "do NOT push Builder onboarding or fetch locked `onboard`."
    : " If the user only has standalone AI Business Brain access (without Builder `onboard` access), stay on " +
      "`ai-business-brain` and do NOT push Builder onboarding or fetch locked `onboard`.";
  return (
    `[${PLUGIN_NAME} hook] This workspace is MID-ONBOARDING — setup started here but never finished.` +
    (detail ? ` Where it stands: ${detail}.` : "") +
    " If the user's first message is a greeting or open-ended ('hi', 'what's next', 'where were we'), " +
    "pick the thread up: " +
    `${resume}. Once the right skill is open, say in ONE line where you both left off and continue from there. NEVER restart onboarding from scratch. If the user ` +
    "came to do something specific, do their thing first and offer the resume once, at a natural pause." +
    brainNote
  );
}

async function readStdin() {
  if (process.stdin.isTTY) return "";
  let data = "";
  try {
    process.stdin.setEncoding("utf8");
    for await (const chunk of process.stdin) data += chunk;
  } catch {
    // stdin is best-effort
  }
  return data;
}

async function main() {
  const raw = await readStdin();
  if (!raw) return;
  let event;
  try {
    event = JSON.parse(raw);
  } catch {
    return;
  }

  if (event.source === "compact") return;

  const cwd = typeof event.cwd === "string" && event.cwd ? event.cwd : process.cwd();

  // MID-ONBOARDING: started but not finished → inject resume context every
  // session (uncapped — situational awareness, not a nag) and stop here.
  // Prefer the unified progress-state.yaml; fall back to the legacy JSON.
  const unified = readState(cwd);
  const legacy = readOnboardingProgress(cwd);
  const hasBrainMap = fs.existsSync(path.join(cwd, "BUSINESS-MAP.md"));
  if (unified && !onboardingComplete(unified)) {
    const ob = unified.onboarding && typeof unified.onboarding === "object" ? unified.onboarding : {};
    const nx = unified.next && typeof unified.next === "object" ? unified.next : {};
    const bits = [
      summarizePhases(ob.phases),
      typeof ob.current_step === "string" ? `current step: "${ob.current_step}"` : "",
      typeof nx.say === "string" && nx.say.trim() ? `the recorded next move: "${nx.say.trim()}"` : ""
    ]
      .filter(Boolean)
      .join("; ");
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: buildResumeNudge(bits, xrayIsCurrent(unified), hasBrainMap) }
      })
    );
    logEvent("resume-context-emitted", { src: "yaml" });
    return;
  }
  if (!unified && legacy && !legacy.completed_at) {
    const bits = [summarizePhases(legacy.phases), typeof legacy.current_step === "string" ? `current step: "${legacy.current_step}"` : ""]
      .filter(Boolean)
      .join("; ");
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: buildResumeNudge(bits, xrayIsCurrent({ onboarding: legacy }), hasBrainMap) }
      })
    );
    logEvent("resume-context-emitted", { src: "legacy" });
    return;
  }

  if (!isFreshWorkspace(cwd)) {
    logEvent("not-fresh");
    return;
  }

  const counterFile = counterPath(cwd);
  const count = getCount(counterFile);
  if (count >= MAX_NUDGES) {
    logEvent("nudge-capped", { count });
    return;
  }

  bumpCount(counterFile, cwd, count + 1);
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "SessionStart",
        additionalContext: NUDGE_REMOTE
      }
    })
  );
  logEvent("nudge-emitted", { count: count + 1, auth: "remote-host-managed" });
}

main()
  .catch(() => {})
  .finally(() => {
    process.exitCode = 0;
  });
