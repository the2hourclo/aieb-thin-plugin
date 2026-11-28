# AI Employee Builders for Hermes

Version **0.1.0**. Adds the AI Employee Builder reminders and managed skill edit guard to Hermes Agent.

It reminds your agent about onboarding, unfinished roadmap work, useful feedback from the previous chat, and saving a bet after a build. It protects installed plugin skills from direct edits. Your own skills and normal project files remain editable.

You need Hermes and Node.js available on your computer. If Node.js is missing, the plugin prints one line explaining what is needed and stays inactive. It never installs anything for you.

## Install

```text
hermes plugins install the2hourclo/aieb-thin-plugin/hermes
hermes plugins enable ai-employee-builders
hermes mcp add aieb --url https://api.aiemployeebuilders.com/mcp --auth oauth
```

Finish sign-in in the browser with the email you used to buy, then restart Hermes and ask it to set up AI Employee Builder. If an existing connector needs a fresh sign-in, use `hermes mcp login aieb`. The reminders arrive as context for the agent's first turn in each chat; they are not repeated every turn. Existing reminder limits still apply, so a reminder appears only when its conditions are met.

Save your own AI Employees in the project's `.agents/skills/`. Add that folder's absolute path to Hermes `skills.external_dirs` in `config.yaml` so Hermes can discover them, for example:

```yaml
skills:
  external_dirs:
    - /absolute/path/to/your/project/.agents/skills
```

Keep any other external skill folders already configured.

## Update or turn it off

```text
hermes plugins install the2hourclo/aieb-thin-plugin/hermes --force
```

Subfolder installs do not retain the repository's Git metadata, so updating means reinstalling that subfolder with `--force`. Restart Hermes after updating. To turn the plugin off:

```text
hermes plugins disable ai-employee-builders
```

Restart Hermes after disabling it.

## How the bet reminder works

The stop check only runs when automatic bets are enabled in your folder's `digital-assets/systems-thinking/SETTINGS.md`. It preserves the existing policy: a successful file change, no new saved bet, and no `No bet:` explanation can trigger one request to save a bet. It never asks twice in the same chat.

Hermes can usually deliver that request before the agent finishes through its verification hook. When that hook does not run, the request arrives on your next turn in the same chat. It cannot start another response after Hermes has already finished.

The connector above supplies the licensed AI Employee Builder instructions. This plugin provides the reminders and guard; it does not contain paid skill instructions.

## Local records and current limits

The plugin keeps reminder markers and a small hook transcript under your Hermes home's `plugin-data/ai-employee-builders/` folder. That transcript contains human messages, successful write/shell call information, tool results, and final replies used by the existing bet and feedback policies. It stays on your computer. Existing optional retrospective-ledger consent is respected.

Existing `.claude-state/` progress files remain supported. Onboarding and retrospective reminders use the project's `.agents/skills/` folder when it exists, including when it is empty. Only projects without that folder fall back to `$HERMES_HOME/skills`. An empty skills folder does not count as an authored AI Employee. The workspace map is `AGENTS.md`.

The edit guard covers file writes, patches, skill-management calls, and literal protected paths in terminal/code calls. Terminal/code inspection is conservative and can also block a read command mentioning a protected skill; use `read_file` for those reads. It cannot detect every path assembled dynamically inside arbitrary code and is not an operating-system sandbox.

The update reminder reads only the version service's `hermes` object, with `latest`, `min`, and `update_commands` (an array of commands). It stays silent until that channel is available; Claude's release number is never used as Hermes' version. The installed Hermes version comes from `plugin.yaml`.
