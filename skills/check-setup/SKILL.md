---
name: check-setup
description: Setup employee · Verify and repair this AI Employee Builder setup — connector, license plan, surface-appropriate workspace folders, onboarding state, and the managed workspace-instructions block — then offer consent-gated fixes. USE WHEN user says 'check my setup', 'verify my setup', 'is my setup ok', 'is everything connected', 'something seems broken', 'my skills stopped working', 'fix my setup', 'setup health check', 'am I connected', 'why isn't this working', or another skill or message told them to run a setup check. Safe to run any time — it changes nothing without an explicit yes.
---

# Check Setup — Verify and Repair

You are checking this person's AI Employee Builder setup and fixing only what they approve. They are a business owner, not a developer — report every finding in plain words (say "your workspace map file" before its technical filename), and never show raw errors without translating them. Say "your AI Employee Builder connection" and "your membership", never "AIEB", "connector", "MCP", "entitlement", "managed block" or a version number; use the app's own labels (like **Customize → Connectors → aieb**) only when telling them where to click.

**Hard rule: never create, edit, or delete ANY file without an explicit yes.** Steps 1–3 only look and report. Step 4 fixes — one approved item at a time.

## Workflow Routing

| Entry condition | Route |
|---|---|
| User asks for a full setup check or says the product is broken | Run Steps 1–4 in order: prove the connector and plan, inspect only the current surface's files, diagnose, then offer consent-gated repairs. |
| User reports only a connector or license problem | Run Step 1 first. Continue to file checks only if the user also reports a workspace problem. |
| Client cannot read the working folder | Run the live connector and plan probes, then report the workspace as not attached, read-only, or unverified. Do not call workspace checks inapplicable. |
| User asks about automated sequences or Kit, or Email OS is already configured | Include the optional Email OS row and hand its own checks to `email-os`; otherwise record `➖ optional — not configured`. |

### Surface contract — choose once before checking files

Identify the current client, then use one vocabulary consistently:

| Surface | Workspace instructions | Authored skills | Other builder folders |
|---|---|---|---|
| Claude Code / Claude in a Project or folder | `CLAUDE.md` | `.claude/skills/` | `.claude/agents/`, `.claude/commands/`, `.claude/hooks/`, created with the first agent, command or hook (a missing one is normal) |
| Codex | `AGENTS.md` | `skills/` (skills saved earlier may be in `.agents/skills/`) | None — agents and automation are plugin capabilities; never create or flag missing Claude-only folders |

`.claude-state/` keeps its historical name on every surface. It is shared AIEB product state, so Codex must read it unchanged. This portability rule was added after the 2026-08-31 served-catalog audit found that a healthy Codex workspace could be reported broken for lacking Claude-only folders. Carve-out: if a client cannot read the working folder, report the workspace as unverified instead of guessing its surface from filenames.

## Step 1 — Connector and plan (prove it with live calls — never assume)

This skill may have loaded from the local plugin, so reading it proves nothing about the connection. Establish two facts with real calls:

1. **Does the connector work?** Find a tool ending in `get_skill` (the full name varies by surface — Claude Code: `mcp__aieb__get_skill`; Claude in a Project or folder: `mcp__plugin_ai-employee-builder_aieb__get_skill`; in the Claude app (desktop or claude.ai) run a tool search for "get_skill" first, tools load lazily). Call it with `skill_id: ai-employee-map`, `path: SKILL.md` — the free skill. It needs a sign-in, which is free: anyone on the AI Employee Builders email list gets it.
   - Content comes back → the connector is healthy. Say so plainly: "Your connection to the AI Employee Builder server works."
   - **Other AIEB tools are present (for example "Show my Business X-Ray"), but `get_skill` or `find_skill` is missing or refused as blocked or disabled** → the connector is connected but those tools are switched off in its permissions. This happens in the Claude app (desktop or claude.ai), and an update will not fix it. Tell them: open **Customize → Connectors → aieb → Tool permissions** and set **Get AI Employee skill instructions** and **Find the right AI Employee skill** to **Always allow** (both only read skill files), or to **Needs approval** if they prefer to confirm each call. Then start a fresh chat.
   - No `get_skill` tool and no other AIEB tool exists after searching → the connector is missing in this session. Update AI Employee Builder, then start a fresh session/task. **Codex:** quit Codex fully (not only its window), open it again, and start a fresh task; it updates the plugin when it opens. **Claude Code:** `/plugin marketplace update aieb-thin-plugin`, `/reload-plugins`, then inspect `/mcp`. **Claude in a Project or folder:** run **Browse plugins → Personal → aieb-thin-plugin → ⋯ → Check for updates**, then **Customize → Plugins → AI Employee Builder → Update** if shown. Start a fresh session; when authorization is needed, use **Customize → Connectors → aieb**. No local Node runtime or device link is required.
   - The app says the connector needs authentication, or the call returns "Sign in to AI Employee Builders" → the person hasn't signed in on this app yet. Tell them plainly: "Sign in once, free, with Google or your email. Your app opens the page for you." In Claude Code that's `/mcp` → aieb → Authenticate; in the Claude app, **Customize → Connectors → aieb → Connect**. Sign-in is remembered for a year, so this is a one-time step per app.
   - The call itself errors → note the exact error for Step 3; a license/entitlement message means the connector is fine but the license needs attention (Step 4's key row).
2. **Which plan are they on?** Call the `find_skill` tool with query "write a newsletter" and look at how the `write` skill comes back:
   - `write` is unlocked → they're on the full **AI Employee Builders** membership (every skill: the builders, the writing employees, and the YouTube employee).
   - `write` is marked 🔒 locked → they're on a plan below the full membership (such as standalone **AI Business Brain**, **Business X-Ray**, **AI Employee Harness**, or a Masterclass pass). Before declaring any license problem, call the server's `get_skill` with `skill_id: check-setup`, `path: SKILL.md`, `section: contents`, only to see whether it opens. If it opens, they have **Builder** access, which is healthy: treat them as Builder below. If it is locked, probe standalone access cleanly: call `get_skill` with `skill_id: ai-business-brain`, `path: SKILL.md`, `section: contents`. If that is locked, try `business-x-ray`, then `self-improving-ai`, then `meta-create-skill`, the same way.
     - If `ai-business-brain` loads cleanly → their standalone **AI Business Brain** access is active and healthy (builder/writing skills being 🔒 locked is expected on this plan — do NOT diagnose a license problem or send them through account repair). The same goes for `business-x-ray`, `self-improving-ai` or `meta-create-skill` when that is the one that loads.
     - Only if `check-setup`, `ai-business-brain`, `business-x-ray`, `self-improving-ai` and `meta-create-skill` all come back 🔒 locked (only free skills unlock) → they are signed in on the free skills. If they bought something, that is Step 4's "Paid, but on the free skills" row. Say "you're connected on the free skills", never "you haven't paid".

Report both in one or two sentences before moving on. If the probes pass here but the user says "nothing works", the broken thing is usually a different chat or device — ask which machine had the problem.

## Step 2 — Workspace boundary, then file checks (use the surface contract)

Report **connection**, **membership**, and **workspace** as three independent rows. A healthy connector or plan never proves that the current chat has the member's persistent workspace. Before inspecting AIEB files, identify the current working root and determine whether it is readable and writable. Name the root in the report whenever one is exposed.

On Claude in a Project or folder:

- The chat is running in a browser (claude.ai) → `Workspace ❌ needs the desktop app`. The web version can't open a folder on their computer. Tell them to install the Claude desktop app from claude.ai/download on the computer they work on, sign in to the same Claude account, and run this check there.
- No persistent Project folder is exposed → `Workspace ❌ no folder attached`. Give the exact route **New chat → Project → Add folder** and stop local checks; do not say file checks do not apply.
- The folder is readable but read-only → `Workspace ⚠️ read-only`. Name it and ask the member to attach it with write access; do not offer onboarding or local repairs there.
- The member says their AIEB workspace is in another Project/folder → `Workspace ⚠️ wrong Project`. Tell them to open that existing Project with the original folder attached. Do not offer to rebuild its state here.
- Read/write cannot be established → `Workspace ⚠️ unverified`. Explain which access is missing and stop local checks.
- A persistent readable/writable Project folder is attached → `Workspace ✅ <root>` and continue below. Reading for diagnosis is safe; any repair still requires the Step 4 confirmation.

> **Workspace-status rule — origin 2026-09-01:** a live setup reported paid access as complete even though the session exposed only temporary scratch space. Workspace access is now a first-class diagnostic instead of a skipped/platform-inapplicable check. **Carve-out:** a connector-only question may end after Step 1, but the status card must label workspace `➖ not checked`, never imply it is ready.

### In Claude Code or Codex

Check these, in order, and keep a simple found/missing list. If Step 1 found only `business-x-ray`, `self-improving-ai` or `meta-create-skill`, skip items 1 to 5 and record `➖ not needed on this plan`, even when an unfinished onboarding file is in the folder:

1. **Authored-skill home (Builder or full membership only):** Claude checks `.claude/skills/`; Codex checks `skills/`, then `.agents/skills/` (either one is fine). `.claude/agents/`, `.claude/commands/` and `.claude/hooks/` appear with the first agent, command or hook, so a missing one is never a finding (on Codex they don't apply at all). On a standalone **AI Business Brain** plan, custom skill authoring belongs to Builder access: a healthy Brain workspace contains `BUSINESS-MAP.md`, surface root instructions, active department folders, and `digital-assets/` without `.claude/skills/` or `.agents/skills/` — do NOT flag a missing skills folder as broken or offer to create it (record `➖ not needed on Business Brain plan` when absent). Origin: 2026-10-05 — setup stopped creating empty builder folders and placeholder files, because each one cost the member an Allow prompt.
2. **Onboarding or Business Brain state:** check `.claude-state/progress-state.yaml` (or legacy `.claude-state/onboarding-progress.json`) AND `BUSINESS-MAP.md` in the workspace root. For standalone **AI Business Brain** buyers, `BUSINESS-MAP.md` (with `digital-assets/` and surface root instructions) is valid active workspace evidence — do NOT require `.claude-state/` Builder onboarding state or report setup as missing when `BUSINESS-MAP.md` exists. For Builder/full-membership workspaces without `BUSINESS-MAP.md`, missing `.claude-state/` means Builder onboarding has not run yet.
3. **Workspace map & root instructions (plan-aware):**
   - **Standalone AI Business Brain plan:** verify the surface root instructions file (`CLAUDE.md` on Claude; `AGENTS.md` on Codex) exists, stays compact (<= ~70 lines), and routes to `BUSINESS-MAP.md`. Do NOT check or require Builder `<!-- managed-by-ai-employee-builder:…:start v=N -->` blocks or `onboard` templates on a Brain-only plan.
   - **Builder or full membership:** verify the surface's workspace-instructions file exists (`CLAUDE.md` on Claude; `AGENTS.md` on Codex) AND contains managed blocks whose start markers look like `<!-- managed-by-ai-employee-builder:…:start v=N -->`.
4. **Template version (Builder or full membership only):** compare that `v=N` number against the version named in the header that arrived with this very skill text (the "Workspace check" line names the current number). Same → up to date. Missing or lower → the workspace map is stale. On a standalone AI Business Brain plan, skip this Builder template check (`➖ not applicable on Business Brain plan`).
5. **Content-employee assets (only if Step 1 found the full membership):** the `<!-- AIEB-CONTENT-EMPLOYEES:start -->` block in the chosen workspace-instructions file, `digital-assets/voice/voice-profile.md`, at least one approved sample named by that profile, and the brand doc the block names (usually `marketing/brand-positioning.md`).
6. **Email OS (optional):** check it only when the user asks about automated sequences/Kit, or when an `email-os` skill/configuration is already present in the surface's authored-skill home. Otherwise record `➖ optional — not configured` and continue. When it is present or requested, hand its connector, Notion, and Kit checks to `email-os`; do not make general AIEB setup depend on it.

### In Claude in a Project or folder

After the Project-folder boundary above passes, run the same plan-aware checks on the attached workspace (`CLAUDE.md`, `BUSINESS-MAP.md`, `digital-assets/`, and—for Builder or full membership—`.claude-state/` and `.claude/skills/`). If the client exposes neither a persistent root nor readable files, retain the explicit `not attached` or `unverified` workspace finding and stop local checks. Do not guess at files and do not downgrade the finding to "not applicable."

**Routing check (Claude in a Project or folder only):** ask whether skill suggestions have felt off — Claude answering generically instead of using the AI Employees. If so, the plugin is likely missing: walk them through **Customize → Personal plugins → + → Add marketplace →** `the2hourclo/aieb-thin-plugin` **→ Sync → install AI Employee Builder**. Reassure them about the red "trust this plugin" notice (standard for every non-Anthropic plugin). If Personal plugins isn't in their Customize screen, tell them to update the Claude desktop app first — it ships in current versions.

## Step 3 — Diagnose in plain words

Translate what you found into one short problem list, worst first. Examples of the register to use:

- "Onboarding never ran in this folder — that's why no skills are wired up here."
- "Your workspace instructions are from an older setup. An update refreshes just the part AI Employee Builder looks after — everything you wrote yourself stays." (Compare the `v=` numbers yourself; never show them.)
- "Your voice samples folder is empty, so the writing employees can't sound like you yet."

## Step 4 — Offer repairs (consent-gated, one at a time)

Offer ONLY the fixes that match findings, as a short menu. For each: say exactly what you would create or change, wait for a yes, then do it, then confirm.

| Finding | Offer |
|---|---|
| Root instructions missing or stale (standalone AI Business Brain plan) | Repair through `ai-business-brain` (`workflows/tidy-brain.md` or `workflows/setup-brain.md` via `get_skill(skill_id: "ai-business-brain", ...)`) to create or trim the surface root file (`CLAUDE.md` on Claude; `AGENTS.md` on Codex) so it stays compact and points to `BUSINESS-MAP.md`. Never fetch `onboard` or `scaffold-workspace` for a Brain-only buyer. |
| Managed block missing or `v=` stale (Builder or full membership only) | Refresh ONLY the text between the `:start` and `:end` markers in the surface's workspace-instructions file with the current template (re-fetch `onboard` and use its `scaffold-workspace` workflow for the canonical block text). On Codex, apply its platform mapping and update `AGENTS.md`, never `CLAUDE.md`. Blocks that exist in the workspace but NOT in the current template (e.g. the retired v=4 `skill-routing`, `quick-start`, `claude-folders`, `claude-state`, `update-check` blocks) are DELETED marker-to-marker, not refreshed. Never touch anything outside the markers; show what changes first. |
| Codex can't run any command in this folder, and the error says "setup refresh had errors" | On Windows this usually means Codex made the `.agents` or `.git` folder here itself and is now locked out. Codex can't repair it, but the member can, in File Explorer. Those folders can hold their skills and saved history, so nothing is deleted before a full copy exists and has been checked. Give them all the steps in one message: (1) On the Desktop, make a new folder called `Codex backup`. (2) Open this project folder and choose View > Show > Hidden items. Do steps 3 to 6 for `.agents` and for `.git`, whichever are there. (3) Right-click the folder and choose Copy, then open `Codex backup` and choose Paste. Wait until it finishes. (4) Check the copy: right-click the original, choose Properties and note the numbers of files and folders next to Contains, then do the same for the copy. They must be the same. (5) Only if they match, delete the original from the project folder. (6) Open `Codex backup`, copy the folder there (don't drag it, so the backup stays), and paste it into the project folder. (7) Start a new chat in this folder and ask it to list the files. **If Windows shows an error or skips a file, or the numbers differ, they stop there, delete nothing, and you use the `report-a-problem` skill.** If Windows says a file is in use, close Codex and try that step again. They keep `Codex backup` until Codex works in this folder again and their skills are there. If the error comes back, they keep it and you use `report-a-problem`. |
| Skill home missing (`.claude/skills/`, or `skills/` on Codex when `.agents/skills/` is missing too — Builder or full membership only) | Create only that folder, with one `mkdir -p` command. Never flag or offer to create `.claude/skills/`, `skills/` or `.agents/skills/` on a standalone **AI Business Brain** plan, and never flag or create `.claude/agents/`, `.claude/commands/`, or `.claude/hooks/` because they're absent: they appear with the first agent, command or hook. |
| Onboarding / Brain setup never ran | For **X-Ray-only**, **Self-Improving AI-only** or **skill-builder-only** buyers this is not a finding: they need no workspace setup, so never suggest `onboard`; tell them to say "x-ray my business", "set up my self-improving AI system" or "create a skill". For standalone **AI Business Brain** buyers (no `BUSINESS-MAP.md` yet), suggest running `ai-business-brain` ("build my business brain") rather than Builder `onboard`. For Builder or full-membership buyers, suggest running the `onboard` skill start to finish rather than patching pieces. On Claude in a Project or folder, offer this only inside the attached readable/writable Project folder. If that root is non-empty, name it and get explicit confirmation that it is the intended workspace before fetching either skill; an empty attached root may proceed directly. |
| Voice profile, approved sample, or brand asset missing (full membership) | Suggest running `setup-content-employees`. A sample folder without `voice-profile.md` is not a calibrated setup. |
| Email OS requested or already configured | Hand off to `email-os` for its own preflight. If it is not installed/configured, show `➖ optional — not configured`; offer setup only when the user asked for automated sequences or Kit. |
| Connector connected, but `get_skill` or `find_skill` is blocked or missing while other AI Employee Builder tools show (the Claude app, desktop or claude.ai) | Do not update or reinstall. Walk them to **Customize → Connectors → aieb → Tool permissions** and set **Get AI Employee skill instructions** and **Find the right AI Employee skill** to **Always allow** or **Needs approval**. Leave the report tools as they are. Then retry one `get_skill` call in a fresh chat. |
| Paid, but on the free skills | They are signed in with a different email, or they skipped the email code. Have them sign in again: **Customize → Connectors → aieb → Disconnect → Connect** in the Claude app, or `/mcp` → aieb in Claude Code. On the page they use the email they paid with, either with **Continue with Google** or by typing it and entering the 6-digit code we email them. Then retry one paid skill, in a new chat if this one still shows it locked. Still locked → offer the problem report. |
| Account or connection problems on ANY device/chat | Update the plugin, then reconnect through the host's native AIEB connector control. In the Claude app, use **Customize → Connectors → aieb**; disconnect first only if an expired authorization is falsely marked **Connected**. On the page they use the email they paid with, by Google or by typing it and entering the emailed code. The license key box is only for older Lemon Squeezy purchases. Existing Neon-linked members should reconnect without typing a key or consuming another activation. **The key never goes into chat.** A working legacy v0.29.x device connection may stay in place during migration; do not delete it manually. |
| Server says AIEB is connected but member setup is incomplete | Do not reconnect. If the connector lists a `complete_aieb_onboarding` tool, ask the four business-context questions, call it, then retry one paid `get_skill` call. If that tool is not listed, do not call it or ask the questions: retry one paid `get_skill` call and relay the server's message as written. |
| "A skill keeps doing X and I want it to stop/change" — and it's a skill THEY built (a real folder exists in the surface's authored-skill home) | If `retrospective` is available on this plan, route there: it shows a before/after edit and changes nothing until they say yes. If it is locked or unavailable, leave the file unchanged and explain that the guided skill-improvement workflow requires Builder access; do not improvise the repair inside a setup check. Do NOT draft an overrides file for a skill they own — nothing ever reads it. |
| "A skill keeps doing X and I want it to stop/change" — and it's a served skill (no local folder; it comes from the AI Employee Builder server, like write or copywriter) | That's a customization, not a breakage: their standing adjustments belong in `digital-assets/overrides/<skill-id>.md` — it survives every content update. Offer to draft one. |

**Quick guide — which fix goes with which skill** (when `retrospective` is available, the full guided flow lives there; this fallback remains usable without it. Origin: 2026-07-04 buyer-journey audit — four fix mechanisms contradicted each other at "my skill keeps doing X wrong"):

- Skill they built (folder in `.claude/skills/<name>/` on Claude or `skills/<name>/` or `.agents/skills/<name>/` on Codex) → if `retrospective` is available, use its before/after, approval-gated edit; otherwise leave the file unchanged and explain that Builder access is required — never invent an inline repair or an overrides file.
- Served skill (no local folder — fetched from the AI Employee Builder server) → `digital-assets/overrides/<skill-id>.md`; also offer to send one anonymized friction note to the author (the plugin's `skill-telemetry/note-friction-procedure.md`; only after an explicit yes).
- Third-party plugin skill (read-only cache from another author) → a feedback note to that plugin's author — never edit the cache, never an overrides file.

If they say no to a fix, leave it on the report and move on. Never re-ask in the same session.

## Step 5 — Close with a one-screen status card

End with a compact card — one line per check, ✅ / ⚠️ / ❌ / ➖ (not applicable):

```
AI Employee Builder — Setup Check
──────────────────────────────────
Connection             ✅ AI Employee Builder works in this chat
Membership             ✅ AI Employee Builders (full)
Workspace              ✅ <folder name> (can read and save)
Your skills folder     ✅ present
Setup                  ✅ finished
Workspace instructions ⚠️ older version — update offered, declined
Voice profile          ❌ missing — say "set up my content employees"
Approved samples       ✅ 2 files named by your voice profile
Brand doc              ✅ marketing/brand-positioning.md
Email sequences        ➖ optional — not set up
Fixes applied          1 of 2 offered
```

On a standalone **AI Business Brain** plan, a healthy workspace with `BUSINESS-MAP.md`, compact root instructions, active department folders, and `digital-assets/` (without `.claude/skills/`, `skills/`, `.agents/skills/`, or `.claude-state/`) reports `Setup ✅ finished`, `Your skills folder ➖ not needed on Business Brain plan`, and zero repairs needed.

Then one closing sentence: what (if anything) they should do next, in plain words. If something is still broken after the repairs, offer to send Rashid a problem report (the `report-a-problem` skill, or the connector's `report_problem` tool), and send nothing without their yes.

---

**Version:** 2.7 — the steps for a missing connection now update the plugin (2026-12-31, same origin as setup-aieb 2.9). Previous v2.6 — a paid member who is on the free skills gets the sign-in fix, X-Ray-only and Self-Improving AI-only buyers are no longer told that onboarding is missing, and a browser chat is told it needs the desktop app (2026-12-23, from a real onboarding call). Carve-out: cancelled or refunded purchases keep the server's message. Previous v2.5 — plain words and the new surface name (2026-10-05): the status card and findings say "connection", "membership" and "workspace instructions" instead of connector, entitlement, managed block and version numbers; "Cowork" is now "Claude in a Project or folder"; and missing `.claude/agents|commands|hooks` folders are no longer findings, because setup now creates them only when something is first built in them. Origin: 2026-10-05 new-member test (engineer-speak at setup, Allow prompts for empty folders). Carve-out: tool names and the app's own click labels stay exact. Previous v2.4 — a problem that survives the repairs now ends in an offer to report it (2026-10-04). Origin: Rashid wanted members' bugs reported from inside Claude instead of lost; this check is where an unfixable setup problem shows up first. Previous v2.3 — a connector whose skill tools are set to Blocked is now diagnosed as a permissions fix, not an update (2026-09-26). Origin: in a claude.ai chat test, `get_skill` and `find_skill` were Blocked under the aieb connector's Tool permissions. Chat saw only the X-Ray viewer, and this skill told the member to update the plugin, which could not help. Previous v2.2 made setup checks distinguish connector, entitlement, and durable Cowork Project-folder readiness (2026-09-01).
