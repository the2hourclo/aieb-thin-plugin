---
name: ai-business-brain
description: "The Business Brain Skill. Installs a real Business OS workspace in ~20 minutes from a few plain questions plus anything the owner already has (business map, CLAUDE.md + AGENTS.md, departments, file indexes, client records, 1 verified read-only connection), finds how any part of the business really works and builds the smallest record or data home that fixes it, and saves approved rules in one place. USE WHEN user says 'build my business brain', 'set up my business brain', 'update my business brain', 'save this to my business brain', 'add a department', 'build my infrastructure', 'this keeps getting stuck', 'what should I build for this', 'map my data', 'do I need a CRM', 'make a leads ledger', 'my AI can't find a file', 'tidy my business brain', 'export my business brain for ChatGPT', or wants AI to know their business across chats. Do NOT use for draw.io workflow audits (route to business-x-ray), building custom AI Employees (route to meta-create-skill), or free readiness audits (route to ai-employee-map)."
---

# ai-business-brain — MCP loader

Load the licensed instructions before doing this job:

`get_skill(skill_id="ai-business-brain", path="SKILL.md", section="contents")`

The tool prefix varies by host. Search available and lazy-loaded tools for any name ending in `get_skill`. If none exists, run the local `check-setup` skill and follow its repair. Do not improvise install commands or versions, and never ask for a license key in chat.

Follow the returned routing map. Fetch only the section this run needs, then fetch each workflow or reference it names (`workflows/setup-brain.md`, `workflows/capture-correction.md`, `workflows/build-records.md`, `workflows/design-data.md`, `workflows/tidy-brain.md`, `references/gold-example-northstar.md`, `references/records-catalog.md`, `references/data-patterns.md`) with the same `skill_id` and exact remote path. Those files live on the AIEB server, not local disk.

If the server returns a 🔒, entitlement, or setup message, relay its explanation and next action once. Do not retry a locked call, reconstruct paid content, or claim setup is fixed before a live fetch succeeds.
