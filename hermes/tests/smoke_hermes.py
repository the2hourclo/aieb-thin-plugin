"""Real Hermes discovery/load + the actual `plugins list` handler; no install.

Run with the Hermes venv's Python. All writes stay under .test-runtime.
HERMES_HOME is the requested external test home, read-only for this check.
"""
import argparse
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
from types import SimpleNamespace
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
NAME = "ai-employee-builders"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--home", default=os.environ.get("HERMES_HOME", os.path.expanduser("~/.hermes")))
    args = parser.parse_args()
    runtime = ROOT / ".test-runtime"
    runtime.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=runtime) as temp:
        stage = Path(temp)
        plugins = stage / "plugins"
        target = plugins / NAME
        target.mkdir(parents=True)
        for name in ("plugin.yaml", "__init__.py"):
            shutil.copy2(ROOT / name, target / name)
        shutil.copytree(ROOT / "hooks", target / "hooks")
        # In-memory config emulates opt-in without writing the test home's config.
        config = {"plugins": {"enabled": [NAME], "disabled": []}}
        # Enforce the no-external-writes promise, including imported Hermes code.
        def check_path(path):
            if isinstance(path, (str, bytes, os.PathLike)):
                resolved = Path(os.fsdecode(path)).resolve()
                if resolved != ROOT and ROOT not in resolved.parents:
                    raise PermissionError(f"smoke check forbids writes outside worktree: {resolved}")

        def audit(event, values):
            if event == "open":
                path, mode, flags = values
                if (isinstance(mode, str) and any(x in mode for x in "wax+")) or (flags & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC)):
                    check_path(path)
            elif event in {"os.mkdir", "os.remove", "os.rmdir", "os.chmod", "os.utime"}:
                check_path(values[0])
            elif event in {"os.rename", "os.link", "os.symlink"}:
                check_path(values[0])
                check_path(values[1])

        sys.addaudithook(audit)
        with patch.dict(os.environ, HERMES_HOME=str(Path(args.home)), HERMES_BUNDLED_PLUGINS=str(plugins), PYTHONDONTWRITEBYTECODE="1"):
            import hermes_cli.config as cfg
            import hermes_cli.plugins as loader
            import hermes_cli.plugins_cmd as cli
            with patch.object(cfg, "load_config", return_value=config), patch.object(cfg, "load_config_readonly", return_value=config):
                manager = loader.PluginManager()
                manager.discover_and_load()
                entry = next(p for p in manager.list_plugins() if p["name"] == NAME)
                assert entry["enabled"] and entry["hooks"] == 5 and not entry["error"], entry
                actual = set(manager._hooks)
                assert actual == {"pre_tool_call", "post_tool_call", "pre_llm_call", "post_llm_call", "pre_verify"}, actual
                print("HERMES_HOME=" + os.environ["HERMES_HOME"])
                print("Real PluginManager load: " + json.dumps(entry))
                print("hermes plugins list --plain (actual CLI handler, in-memory opt-in):")
                cli.cmd_list(SimpleNamespace(plain=True, json=False, no_bundled=False, enabled=False, disabled=False, source=None))
                # The real dispatcher understands the adapter's block contract.
                workspace = stage / "workspace"
                workspace.mkdir()
                with patch.object(loader, "_plugin_manager", manager), patch.dict(os.environ, TERMINAL_CWD=str(workspace)):
                    managed = str(Path(args.home) / "plugins/aieb/skills/write/SKILL.md")
                    blocked = loader.get_pre_tool_call_block_message("write_file", {"path": managed}, session_id="smoke")
                    assert blocked and "managed plugin skills" in blocked, blocked
                    assert loader.get_pre_tool_call_block_message("write_file", {"path": "notes.md"}, session_id="smoke") is None
                print("Real dispatcher: managed write BLOCKED; normal write ALLOWED.")
                print("PASS: no install, no gateway/service, no external writes.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
