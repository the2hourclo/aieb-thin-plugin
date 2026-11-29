---
name: agent-board
description: "Builder employee · Keeps one shared board in the owner's folder of who is working on what, what is decided and what is left, so a new chat, a second person or many agents carry on without the owner explaining again. USE WHEN user says 'set up my agent board', 'what's in progress', 'who is working on what', 'carry on with the launch', 'pick up where we left off', 'park this', 'that one is done', 'is anyone else touching this', or when a job will continue in another chat, be shared with another person or agent, or end in something being sent, published or deployed. Do NOT use for bets and weekly reviews (`self-improving-ai`), the ordered steps of one big job (a Run Plan, in `meta-create-skill`), or picking the next thing to build (`whats-next`)."
---

# agent-board — MCP loader

Load the licensed instructions before doing this job:

`get_skill(skill_id="agent-board", path="SKILL.md", section="contents")`

The tool prefix varies by host. Search available and lazy-loaded tools for any name ending in `get_skill`. If none exists, run the local `check-setup` skill and follow its repair. Do not improvise install commands or versions, and never ask for a license key in chat.

Follow the returned routing map. Fetch only the section this run needs, then fetch each workflow, reference, template, example, or script it names with the same `skill_id` and exact remote path. Those files live on the AIEB server, not local disk. If a fetched instruction says to run a script, fetch it first and follow its safety instructions.

If the server returns a 🔒, entitlement, or setup message, relay its explanation and next action once. Do not retry a locked call, reconstruct paid content, or claim setup is fixed before a live fetch succeeds.
