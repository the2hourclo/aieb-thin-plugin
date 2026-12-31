---
description: Connect or verify AI Employee Builder through the remote OAuth connector. Members sign in with the email they paid with, by Google or an emailed code; a license key never belongs in chat.
allowed-tools: [Read, Write, Edit, Bash(mkdir *), Bash(git status *), Bash(git diff *), Bash(git init *), Bash(git branch *), Bash(git add *), Bash(git commit *)]
---

# Set Up AI Employee Builder

Load and follow the local `setup-aieb` skill. Do not recreate the retired local device-code flow.

From your very first line, talk to the member in plain words: say "your AI Employee Builder connection" and "your membership"; never "connector", "AIEB", "MCP" or "entitlement". (Origin: 2026-10-05 setup test — the first line, written before the skill loaded, said "checking that your connector gives paid access".)

This command pre-approves only reading and saving files plus the exact `mkdir` and git commands setup uses, and only for this turn. Every other command asks the member first. Don't run `gh` or reach anything outside the workspace during setup. (Origin: 2026-10-05 new-member test — a bare `Bash` grant let `gh auth status` run silently before the member was asked about a backup.)

The shortest buyer path is:

1. Confirm AI Employee Builder plugin v0.31.4 or later is installed. In the Claude desktop app, update the marketplace through **Browse plugins → Personal → aieb-thin-plugin → ⋯ → Check for updates**, then open **Customize → Plugins → AI Employee Builder → Update** if that button appears. Start a fresh session, type `/ai-employee-builder:setup-aieb`, choose the namespaced plugin skill, then press Enter or start the task. The selected chip may shorten to `/setup-aieb`; that is expected. The user can also say **set up AI Employee Builder** instead.
2. When the host asks to authorize the AI Employee Builder connection, the member clicks **Connect**. In the Claude app, an expired authorization is repaired under **Customize → Connectors → aieb**. Reconnect there; disconnect first only if the host falsely leaves the expired connector marked **Connected**.
3. On the sign-in page, use the email they paid with, either with **Continue with Google** or by typing it and entering the 6-digit code we email them. The license key box is only for older Lemon Squeezy purchases.
4. Return here and follow the local `setup-aieb` skill for the plan-aware access probe (verifying access to member setup via the server's `check-setup`, or standalone `ai-business-brain` / `business-x-ray` / `self-improving-ai` / `meta-create-skill` access when that is locked) and any server-prompted member-setup completion.
5. Before reading state or fetching onboarding, follow `setup-aieb` Step 4 to verify the workspace folder boundary (on Claude in a Project or folder, require an attached readable/writable Project folder and confirm any non-empty root first).
6. Follow `setup-aieb` Step 5's plan-aware routing: standalone **AI Business Brain** buyers route directly to `ai-business-brain` (never `onboard`), X-Ray-only, Self-Improving AI-only or skill-builder-only buyers go to the skill they bought (never `onboard` either), while Builder or full-membership buyers resume or begin workspace onboarding from `.claude-state/progress-state.yaml`.

Never request a key in chat, place one in a command, or ask the buyer to edit a connector configuration file.
