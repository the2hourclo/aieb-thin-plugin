"""Run with the Hermes venv: python -m unittest discover -s tests -v."""
import contextlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
UPDATE = "hermes plugins install the2hourclo/aieb-thin-plugin/hermes --force"
spec = importlib.util.spec_from_file_location("aieb_under_test", ROOT / "__init__.py")
plugin = importlib.util.module_from_spec(spec)
spec.loader.exec_module(plugin)


class FakeContext:
    def __init__(self):
        self.hooks = {}

    def register_hook(self, name, callback):
        assert name not in self.hooks
        self.hooks[name] = callback


class PluginTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="aieb-hermes-")
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name)
        self.cwd = self.base / "workspace"
        self.cwd.mkdir()
        self.home = self.base / "custom hermes home"
        self.env = patch.dict(os.environ, {"HERMES_HOME": str(self.home), "TERMINAL_CWD": str(self.cwd)})
        self.env.start()
        self.addCleanup(self.env.stop)
        # Tests pass the explicit cwd seam; production uses Hermes' task resolver.
        self.kw = dict(session_id="session-1", cwd=str(self.cwd))
        self.ctx = FakeContext()
        plugin.register(self.ctx)
        self.assertEqual(len(self.ctx.hooks), 5, "Node.js is required for these tests")
        self.adapter = self.ctx.hooks["pre_llm_call"].__self__

    def call(self, event, **kw):
        return self.ctx.hooks[event](**dict(self.kw, **kw))

    def auto_bets(self, on=True):
        settings = self.cwd / "digital-assets/systems-thinking/SETTINGS.md"
        settings.parent.mkdir(parents=True, exist_ok=True)
        settings.write_text("- 2026-11-28 · auto bets · " + ("yes" if on else "no"), encoding="utf-8")

    def start(self):
        # No network or unrelated nudges in stop-policy tests.
        with patch.object(plugin, "START_SCRIPTS", ()):
            self.call("pre_llm_call", user_message="Build a page")

    def changed(self, **extra):
        (self.cwd / "page.md").write_text("done", encoding="utf-8")
        self.call("post_tool_call", tool_name="write_file", args={"path": "page.md", "content": "done"}, result='{"success":true}', **extra)

    def test_guard_managed_write_and_normal_file(self):
        managed = self.home / "plugins/aieb/skills/write/SKILL.md"
        deny = self.call("pre_tool_call", tool_name="write_file", args={"path": str(managed)})
        self.assertEqual(deny["action"], "block")
        self.assertIn("managed plugin skills", deny["message"])
        self.assertIsNone(self.call("pre_tool_call", tool_name="write_file", args={"path": "notes.md"}))
        self.assertIsNone(self.call("pre_tool_call", tool_name="patch", args={"path": ".hermes/skills/my-skill/SKILL.md"}))

    def test_guard_patch_moves_and_shell_tools(self):
        managed = str(self.home / "plugins/aieb/skills/write/SKILL.md")
        Path(managed).parent.mkdir(parents=True)
        cases = [
            ("patch", {"mode": "patch", "patch": "*** Update File: notes.md\n*** Move to: " + managed}),
            ("patch", {"path": ".hermes/plugins/aieb/skills/write/SKILL.md"}),
            ("terminal", {"command": 'echo bad > "' + managed + '"'}),
            ("execute_code", {"code": 'open("' + managed.replace("\\", "/") + '","w")'}),
            ("terminal", {"command": "echo bad > .hermes/plugins/aieb/skills/write/SKILL.md"}),
            ("terminal", {"command": 'echo bad > "$env:HERMES_HOME/plugins/aieb/skills/write/SKILL.md"'}),
            ("terminal", {"command": "echo bad > SKILL.md", "workdir": str(self.home / "plugins/aieb/skills/write")}),
            ("skill_manage", {"action": "edit", "name": "ai-employee-builders:write"}),
        ]
        for tool, args in cases:
            with self.subTest(tool=tool, args=args):
                self.assertEqual(self.call("pre_tool_call", tool_name=tool, args=args)["action"], "block")
        self.assertIsNone(self.call("pre_tool_call", tool_name="terminal", args={"command": "python app.py"}))
        self.assertIsNone(self.call("pre_tool_call", tool_name="read_file", args={"path": managed}))

    def test_guard_resolves_traversal_and_custom_home(self):
        path = self.home / "plugins/aieb/skills/write/../write/SKILL.md"
        self.assertEqual(self.call("pre_tool_call", tool_name="patch", args={"path": str(path)})["action"], "block")

    def assert_windows_path_namespaces(self):
        for home in ("C:/review-home", "//?/C:/review-home", "//./C:/review-home"):
            with patch.dict(os.environ, HERMES_HOME=home):
                self.assertEqual(self.call("pre_tool_call", tool_name="terminal",
                                           args={"command": "cd C:/review-home/plugins; npm test | tail -5"})["action"],
                                 "block")
                for prefix in ("\\\\?\\", "\\\\.\\"):
                    for suffix, blocked in (
                        (r"C:\review-home\plugins\aieb\skills\write\SKILL.md", True),
                        (r"c:\REVIEW-HOME/plugins\aieb\skills\write\..\write\SKILL.md", True),
                        (r"C:\proj\notes.md", False),
                    ):
                        target = prefix + suffix
                        for tool, args in (("write_file", {"path": target}),
                                           ("patch", {"patch": f"***Update File: {target}\n@@\n-old\n+new"})):
                            with self.subTest(home=home, tool=tool, target=target):
                                result = self.call("pre_tool_call", tool_name=tool, args=args)
                                if blocked:
                                    self.assertEqual(result["action"], "block")
                                    self.assertIn("managed plugin skills", result["message"])
                                else:
                                    self.assertIsNone(result)

    @unittest.skipUnless(os.name == "nt", "Native Windows path namespaces")
    def test_guard_windows_path_namespaces(self):
        self.assert_windows_path_namespaces()

    @unittest.skipUnless(os.name == "nt", "Native Windows path namespaces")
    def test_guard_windows_path_namespaces_without_hermes_resolver(self):
        with patch.dict(sys.modules, {"tools.file_tools": None}):
            self.assert_windows_path_namespaces()

    @unittest.skipUnless(os.name == "nt", "Native Windows path namespaces")
    def test_namespace_unc_normalization_before_hermes_resolver(self):
        with patch("tools.file_tools._resolve_path", side_effect=lambda path, task: path) as resolve:
            for prefix in ("\\\\?\\UNC\\", "\\\\.\\UNC\\", "//?/unc/"):
                self.assertEqual(plugin._resolve_candidate(prefix + r"server\share\notes.md", self.cwd),
                                 Path(r"\\server\share\notes.md"))
                resolve.assert_called_with("//server/share/notes.md", "default")

    def assert_hermes_patch_headers(self):
        managed = (self.home / "plugins/aieb/skills/write/SKILL.md").as_posix()
        for header in (f"***Update File: {managed}\n@@\n-old\n+new",
                       f"***Delete File: {managed}",
                       f"***Add File: {managed}\n+new",
                       f"*** Move File: notes.md -> {managed}",
                       f"***Move File: {managed} -> notes.md"):
            for tool in ("patch", "apply_patch"):
                with self.subTest(header=header, tool=tool):
                    result = self.call("pre_tool_call", tool_name=tool,
                                       args={"patch": "*** Begin Patch\n" + header + "\n*** End Patch"})
                    self.assertEqual(result["action"], "block")
                    self.assertIn("managed plugin skills", result["message"])
        for header in ("*** Move File: notes.md -> other.md",
                       "***Update File: notes.md\n@@\n-old\n+new",
                       "***Delete File: notes.md"):
            self.assertIsNone(self.call("pre_tool_call", tool_name="patch", args={"patch": header}))

    def test_guard_uses_hermes_patch_parser(self):
        from tools import patch_parser
        with patch.object(patch_parser, "parse_v4a_patch", wraps=patch_parser.parse_v4a_patch) as parse:
            self.assert_hermes_patch_headers()
            self.assertGreater(parse.call_count, 0)

    def test_guard_patch_parser_import_failure_falls_back(self):
        with patch.dict(sys.modules, {"tools.patch_parser": None, "tools.file_tools": None}):
            self.assert_hermes_patch_headers()
            for header in ("*** Unreadable File: notes.md", "*** Move File: notes.md",
                           "***Update File:"):
                self.assertEqual(self.call("pre_tool_call", tool_name="patch",
                                           args={"patch": header})["action"], "block")

    def test_guard_patch_parser_errors_fall_back(self):
        with patch("tools.patch_parser.parse_v4a_patch", return_value=([], "parse error")):
            self.assert_hermes_patch_headers()
            self.assertEqual(self.call("pre_tool_call", tool_name="patch",
                                       args={"patch": "*** Unknown: notes.md"})["action"], "block")
        with patch("tools.patch_parser.parse_v4a_patch", side_effect=RuntimeError("parser failed")):
            self.assert_hermes_patch_headers()

    def assert_windows_drive_aliases(self):
        with patch.dict(os.environ, HERMES_HOME="C:/review-home"):
            for prefix in ("/c", "/cygdrive/c", "/mnt/c"):
                for target, blocked in ((f"{prefix}/review-home/plugins/aieb/skills/write/SKILL.md", True),
                                        (f"{prefix}/proj/notes.md", False)):
                    for tool, args in (("write_file", {"path": target}),
                                       ("patch", {"patch": f"***Update File: {target}\n@@\n-old\n+new"}),
                                       ("terminal", {"command": f"echo bad > {target}"}),
                                       ("PowerShell", {"command": f"writer --output={target}"}),
                                       ("terminal", {"command": f"cd {target.rsplit('/', 1)[0]}; echo bad > {target.rsplit('/', 1)[1]}"})):
                        with self.subTest(tool=tool, args=args):
                            result = self.call("pre_tool_call", tool_name=tool, args=args, task_id="round-7")
                            if blocked:
                                self.assertEqual(result["action"], "block")
                            else:
                                self.assertIsNone(result)

    @unittest.skipUnless(os.name == "nt", "Native Windows drive aliases")
    def test_guard_uses_hermes_path_resolver(self):
        from tools import file_tools
        with patch.object(file_tools, "_resolve_path", wraps=file_tools._resolve_path) as resolve:
            self.assert_windows_drive_aliases()
            self.assertIn(unittest.mock.call("/c/review-home/plugins/aieb/skills/write/SKILL.md", "round-7"),
                          resolve.call_args_list)

    @unittest.skipUnless(os.name == "nt", "Native Windows drive aliases")
    def test_guard_drive_alias_import_failure_falls_back(self):
        with patch.dict(sys.modules, {"tools.patch_parser": None, "tools.file_tools": None}):
            self.assert_windows_drive_aliases()

    @unittest.skipUnless(os.name == "nt", "Native Windows drive aliases")
    def test_guard_path_resolver_failure_is_contained(self):
        with patch("tools.file_tools._resolve_path", side_effect=RuntimeError("resolver failed")):
            self.assert_windows_drive_aliases()

    def test_guard_parameter_bound_and_bare_paths(self):
        with patch.dict(os.environ, HERMES_HOME="C:/review-home"):
            managed = "C:/review-home/plugins/aieb/skills/write/SKILL.md"
            for command in (f"Set-Content -LiteralPath:{managed} bad",
                            f"Set-Content -Path={managed} bad",
                            f"writer --output={managed}",
                            f"echo bad | Out-File -FilePath:{managed}",
                            f"Set-Content -LiteralPath {managed} bad",
                            f"writer --output {managed}",
                            f"writer --destination:{managed}"):
                with self.subTest(command=command):
                    result = self.call("pre_tool_call", tool_name="PowerShell", args={"command": command})
                    self.assertEqual(result["action"], "block")
                    self.assertIn("Direct edits to managed plugin skills are blocked", result["message"])
            self.assertIsNone(self.call("pre_tool_call", tool_name="PowerShell",
                                       args={"command": "Set-Content -Path:C:/proj/notes.md x"}))

    def test_guard_parameter_paths_follow_directory_changes(self):
        with patch.dict(os.environ, HERMES_HOME="C:/review-home"):
            for verb, parameter in (("Set-Content", "-Path"), ("Set-Content", "-LiteralPath"),
                                    ("Out-File", "-FilePath"), ("writer", "--output")):
                for separator in (":", "=", " "):
                    for destination, target, blocked in (
                        ("C:/review-home/plugins/aieb", "skills/write/SKILL.md", True),
                        ("C:/proj", "notes.md", False),
                    ):
                        command = f"cd {destination}; {verb} {parameter}{separator}{target} bad"
                        with self.subTest(command=command):
                            result = self.call("pre_tool_call", tool_name="PowerShell", args={"command": command})
                            if blocked:
                                self.assertEqual(result["action"], "block")
                            else:
                                self.assertIsNone(result)

    def test_guard_bound_paths_keep_starting_cwd_and_fail_closed(self):
        managed = self.home / "plugins/aieb"
        for separator in (":", "=", " "):
            for command, workdir in (
                (f'cd "{self.cwd.as_posix()}"; Set-Content -Path{separator}skills/write/SKILL.md bad', managed),
                (f'cd "$destination"; Set-Content -Path{separator}skills/write/SKILL.md bad', self.cwd),
                (f'cd "{managed.as_posix()}"; cd skills; cd write; Set-Content -Path{separator}SKILL.md bad', self.cwd),
                (f'cd "{managed.as_posix()}"; cd "$destination"; Set-Content -Path{separator}notes.md bad', self.cwd),
            ):
                with self.subTest(command=command):
                    result = self.call("pre_tool_call", tool_name="terminal",
                                       args={"command": command, "workdir": str(workdir)})
                    self.assertEqual(result["action"], "block")

    def test_guard_directory_change_aliases_and_chains(self):
        managed = self.home / "plugins/aieb"
        direct = self.call("pre_tool_call", tool_name="write_file", args={"path": str(managed / "skills/write/SKILL.md")})
        for verb in ("cd", "Set-Location", "pushd", "sl", "chdir", "cd /d", "Set-Location -LiteralPath"):
            for join in ("; ", " && ", "\n"):
                command = f'{verb} "{managed.as_posix()}"{join}Set-Content skills/write/SKILL.md bad'
                with self.subTest(command=command):
                    self.assertEqual(self.call("pre_tool_call", tool_name="terminal", args={"command": command}), direct)

    def test_guard_directory_change_all_shell_tools_and_mutations(self):
        managed = (self.home / "plugins/aieb").as_posix()
        for tool in sorted(plugin.SHELL_TOOLS):
            for mutation in ("echo bad > skills/write/SKILL.md", "mv notes.md skills/write/SKILL.md",
                             "Remove-Item skills/write/SKILL.md", "rm -rf skills/write"):
                with self.subTest(tool=tool, mutation=mutation):
                    key = "code" if tool == "execute_code" else "command"
                    result = self.call("pre_tool_call", tool_name=tool, args={key: f'cd "{managed}"; {mutation}'})
                    self.assertEqual(result["action"], "block")
                    self.assertIn("Direct edits to managed plugin skills are blocked", result["message"])

    def test_guard_tracks_multiple_relative_changes_and_workdir(self):
        managed = self.home / "plugins/aieb"
        commands = (
            ('cd skills; cd write && echo bad > SKILL.md', managed),
            ('cd skills/write; echo bad > SKILL.md', managed),
            (f'cd "{managed.as_posix()}"; cd skills; cd write; rm SKILL.md', self.cwd),
            ('cd "$env:HERMES_HOME/plugins/aieb"; Set-Content skills/write/SKILL.md bad', self.cwd),
        )
        for command, workdir in commands:
            with self.subTest(command=command):
                result = self.call("pre_tool_call", tool_name="terminal", args={"command": command, "workdir": str(workdir)})
                self.assertEqual(result["action"], "block")

    def test_guard_unresolved_directory_changes_mentioning_skills_fail_closed(self):
        for command in (
            'cd "$destination"; Set-Content skills/write/SKILL.md bad',
            'cd "$destination"; Set-Content PLUGINS/aieb/notes.md bad',
            'Set-Location FileSystem::unknown; Set-Content skills/write/SKILL.md bad',
            '(cd somewhere; echo bad > skills/write/SKILL.md)',
            'cmd /c cd somewhere && Set-Content skills/write/SKILL.md bad',
            'os.chdir(destination); open("skills/write/SKILL.md", "w")',
            'cd "unclosed; rm skills/write/SKILL.md',
            'cd somewhere; Set-Content "skills/$target" bad',
        ):
            with self.subTest(command=command):
                result = self.call("pre_tool_call", tool_name="terminal", args={"command": command})
                self.assertEqual(result["action"], "block")
                self.assertIn("Direct edits to managed plugin skills are blocked", result["message"])

    def test_guard_unresolved_ordinary_directory_changes_stay_allowed(self):
        for command in (
            'Set-Location (Get-Content destination.txt); Set-Content notes.md bad',
            'pushd $(cat destination); mv notes.md output.md',
            'sl %UNKNOWN_REVIEW_DIRECTORY%; rm notes.md',
            'chdir ~/unknown; echo bad > notes.md',
            'cd /d C:relative; Set-Content notes.md bad',
            'cd -; rm notes.md', 'cd; rm notes.md', 'popd; rm notes.md',
            'cd somewhere || cd elsewhere; rm notes.md',
            'cd somewhere | Set-Content notes.md bad',
            'if true; then cd somewhere; fi; rm notes.md',
            'bash -c "cd somewhere; rm notes.md"',
            'cd somewhere; Set-Content "$target" bad',
            '(cd src; ls *.py)', 'cd src && python -m pytest 2>&1',
        ):
            with self.subTest(command=command):
                self.assertIsNone(self.call("pre_tool_call", tool_name="terminal", args={"command": command}))

    def test_guard_pm_ordinary_shell_probes_stay_allowed(self):
        (self.cwd / "src").mkdir()
        # Exercise both native Windows backslashes and unquoted C:/ drive paths.
        for project in {str(self.cwd), self.cwd.as_posix()}:
            for command in (
                'npm test | tail -5',
                f'cd {project} && npm test',
                f'cd {project} && npm test | tail -5',
                'cd src && ls *.py',
                f'cd {project}; git status',
                f'cd {project} && python -m pytest 2>&1',
            ):
                with self.subTest(command=command):
                    self.assertIsNone(self.call("pre_tool_call", tool_name="terminal", args={"command": command}))
        # Ensure the literal absolute cd is actually resolved, not just exempted
        # from failure. The old shlex defaults split C:/... into C, :, /... .
        paths, destinations, unresolved = plugin._shell_directory_targets(
            f'cd {self.cwd.as_posix()} && npm test', self.cwd)
        self.assertFalse(unresolved)
        self.assertIn(self.cwd.resolve(), destinations)
        self.assertIn(str(self.cwd / "npm"), paths)

    def test_guard_unresolved_commands_after_managed_cd_fail_closed(self):
        for destination in (self.home / "plugins", self.home / "plugins/aieb",
                            self.home / "plugins/aieb/skills/write",
                            self.cwd / ".hermes/plugins/aieb", ROOT / "skills/write"):
            for suffix in ('npm test | tail -5', 'ls *.py', 'Set-Content "$target" bad',
                           'cd "$destination"; rm notes.md', 'echo "unclosed'):
                command = f'cd "{destination.as_posix()}"; {suffix}'
                with self.subTest(command=command):
                    result = self.call("pre_tool_call", tool_name="terminal", args={"command": command})
                    self.assertEqual(result["action"], "block")
                    self.assertIn("Direct edits to managed plugin skills are blocked", result["message"])

    def test_guard_literal_changes_to_authored_skills_stay_allowed(self):
        for command in ('cd .agents; Set-Content skills/write/SKILL.md good',
                        'pushd notes && echo good > plan.md', 'cd /d notes; rm plan.md',
                        'Set-Location "notes with spaces"; Set-Content plan.md good',
                        'cd notes; cd ../.agents; Set-Content skills/write/SKILL.md good'):
            with self.subTest(command=command):
                self.assertIsNone(self.call("pre_tool_call", tool_name="terminal", args={"command": command}))

    def test_guard_commands_without_directory_changes_keep_existing_behavior(self):
        for command in ('Set-Content notes.md "cd notes"', 'echo "cd notes"',
                        'python -c "print(\'cd\')"', 'Set-Content "$target" bad',
                        'echo cd notes', 'python app.py'):
            with self.subTest(command=command):
                self.assertIsNone(self.call("pre_tool_call", tool_name="terminal", args={"command": command}))

    def test_guard_failed_cd_keeps_previous_possible_directory(self):
        workdir = self.home / "plugins/aieb"
        command = f'cd "{self.cwd.as_posix()}"; Set-Content skills/write/SKILL.md bad'
        self.assertEqual(self.call("pre_tool_call", tool_name="terminal", args={"command": command, "workdir": str(workdir)})["action"], "block")

    def test_guard_directory_change_resolves_symlink(self):
        managed = self.home / "plugins/aieb"
        managed.mkdir(parents=True)
        link = self.cwd / "linked-plugin"
        try:
            link.symlink_to(managed, target_is_directory=True)
        except OSError:
            # Windows junctions do not need the symlink privilege.
            if os.name != "nt":
                raise
            subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(managed)], check=True, capture_output=True)
        if os.name == "nt":
            for prefix in ("\\\\?\\", "\\\\.\\"):
                target = prefix + str(link / "skills/write/SKILL.md")
                self.assertEqual(self.call("pre_tool_call", tool_name="write_file",
                                           args={"path": target})["action"], "block")
        for command in ('cd linked-plugin; Set-Content skills/write/SKILL.md bad',
                        'cd linked-plugin; npm test | tail -5',
                        '(cd linked-plugin; rm "$target")'):
            with self.subTest(command=command):
                result = self.call("pre_tool_call", tool_name="terminal", args={"command": command})
                self.assertEqual(result["action"], "block")
        link.unlink() if link.is_symlink() else link.rmdir()

    def test_guard_failure_is_closed(self):
        for failure in (OSError("crash"), subprocess.TimeoutExpired("node", 10)):
            with patch.object(plugin.subprocess, "run", side_effect=failure):
                self.assertEqual(self.call("pre_tool_call", tool_name="write_file", args={"path": "notes.md"})["action"], "block")
        for output in (" ", "\n", "not json", "[]", "{}", "null", "false", "0", '{"unexpected":true}'):
            with patch.object(plugin.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, output, "")):
                self.assertEqual(self.call("pre_tool_call", tool_name="patch", args={"path": "notes.md"}),
                                 {"action": "block", "message": plugin.GUARD_ERROR})
        with patch.object(plugin.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, "", "")):
            self.assertIsNone(self.call("pre_tool_call", tool_name="patch", args={"path": "notes.md"}))

    def test_session_nudges_once_and_new_session(self):
        results = {"hookSpecificOutput": {"additionalContext": "a reminder"}}
        with patch.object(self.adapter, "run", return_value=results) as run:
            first = self.call("pre_llm_call", user_message="hello")
            self.assertEqual(first["context"].count("a reminder"), 5)
            self.assertIsNone(self.call("pre_llm_call", user_message="again"))
            self.assertEqual(run.call_count, 5)
            self.assertIsNotNone(self.call("pre_llm_call", session_id="session-2"))
            self.assertEqual(run.call_count, 10)

    def test_resumed_plugin_does_not_repeat_session_nudges(self):
        with patch.object(self.adapter, "run", return_value=None):
            self.call("pre_llm_call")
        other = plugin.Adapter(shutil.which("node"))
        with patch.object(other, "run") as run:
            self.assertIsNone(other.pre_llm_call(**self.kw))
            run.assert_not_called()

    def test_concurrent_start_is_once(self):
        with patch.object(self.adapter, "run", return_value=None) as run:
            threads = [threading.Thread(target=self.call, args=("pre_llm_call",)) for _ in range(6)]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join()
            self.assertEqual(run.call_count, 5)

    def test_crashing_reminder_silent_and_not_retried(self):
        output = io.StringIO()
        with contextlib.redirect_stdout(output), patch.object(plugin.subprocess, "run", side_effect=OSError("crash")) as run:
            self.assertIsNone(self.call("pre_llm_call"))
            self.assertIsNone(self.call("pre_llm_call"))
            self.assertEqual(run.call_count, 5)
        self.assertEqual(output.getvalue(), "")

    def test_actual_crashing_node_reminder_is_silent(self):
        root = self.base / "crashing-plugin"
        (root / "hooks").mkdir(parents=True)
        shutil.copy2(ROOT / "plugin.yaml", root / "plugin.yaml")
        (root / "hooks/crash.mjs").write_text('throw new Error("test crash");', encoding="utf-8")
        output = io.StringIO()
        with patch.object(plugin, "ROOT", root), patch.object(plugin, "START_SCRIPTS", ("crash",)), contextlib.redirect_stdout(output):
            self.assertIsNone(self.call("pre_llm_call"))
        self.assertEqual(output.getvalue(), "")

    def test_real_onboard_nudge_injects_once(self):
        with patch.object(plugin, "START_SCRIPTS", ("onboard_nudge",)):
            first = self.call("pre_llm_call", user_message="hello")
            self.assertIn("onboard", first["context"].lower())
            self.assertIsNone(self.call("pre_llm_call", user_message="again"))

    def test_real_hermes_retro_reads_prior_user_feedback(self):
        self.start()
        self.call("pre_llm_call", user_message="That skill got it wrong. I had to redo it.")
        prior = self.adapter.state(self.kw)["transcript"]
        os.utime(prior, (prior.stat().st_mtime - 3600,) * 2)
        with patch.object(plugin, "START_SCRIPTS", ("retro_nudge",)):
            result = self.call("pre_llm_call", session_id="next-session", user_message="hello")
        self.assertIn("FRICTION:", result["context"])
        self.assertNotIn("That skill got it wrong", result["context"])
        self.assertFalse((self.cwd / ".aieb/retrospective/ledger.jsonl").exists())

    def update_server(self, response):
        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(json.dumps(response).encode())

            def log_message(self, *args):
                pass
        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return "http://127.0.0.1:" + str(server.server_port) + "/version"

    def test_update_uses_hermes_version_and_commands(self):
        url = self.update_server({"latest": "99.0.0", "hermes": {"latest": "0.2.0", "min": "0.1.0", "update_commands": [UPDATE]}})
        with patch.dict(os.environ, AIEB_VERSION_URL=url), patch.object(plugin, "START_SCRIPTS", ("update_ping",)):
            result = self.call("pre_llm_call")
        self.assertIn("v0.2.0", result["context"])
        self.assertIn("v0.1.0", result["context"])
        self.assertIn(UPDATE, result["context"])
        self.assertNotIn("99.0.0", result["context"])
        self.assertNotIn("codex plugin", result["context"])

    def test_update_ignores_other_hosts_newer_version(self):
        url = self.update_server({"latest": "99.0.0", "hermes": {"latest": "0.1.0", "min": "0.1.0", "update_commands": [UPDATE]}})
        with patch.dict(os.environ, AIEB_VERSION_URL=url), patch.object(plugin, "START_SCRIPTS", ("update_ping",)):
            self.assertIsNone(self.call("pre_llm_call"))

    def test_update_below_hermes_minimum_uses_feed_commands(self):
        url = self.update_server({"hermes": {"latest": "0.3.0", "min": "0.2.0", "update_commands": [UPDATE]}})
        with patch.dict(os.environ, AIEB_VERSION_URL=url), patch.object(plugin, "START_SCRIPTS", ("update_ping",)):
            result = self.call("pre_llm_call")
        self.assertIn("below the minimum supported v0.2.0", result["context"])
        self.assertIn(UPDATE, result["context"])

    def test_update_rejects_inexact_commands_without_recording_success(self):
        for index, command in enumerate((UPDATE.removesuffix(" --force"), UPDATE + "'",
                                         UPDATE + " --auth oauth", '"' + UPDATE + '"')):
            url = self.update_server({"hermes": {"latest": "0.3.0", "min": "0.2.0", "update_commands": [command]}})
            data = self.base / ("invalid-update-" + str(index))
            with self.subTest(command=command), patch.dict(os.environ, AIEB_VERSION_URL=url):
                result = self.adapter.run("update_ping", dict(cwd=str(self.cwd)), data)
                self.assertIsNone(result)
                self.assertFalse((data / ".clo-os-state/ai-employee-builder-update-ping.json").exists())

    def test_update_absent_or_malformed_hermes_channel_is_silent(self):
        (self.cwd / "AGENTS.md").write_text("managed-by-ai-employee-builder:intro:start v=0", encoding="utf-8")
        for index, channel in enumerate((None, [], "0.2.0", {}, {"latest": "0.2.0", "min": "0.2.0"},
                                         {"latest": "0.2.0", "min": "0.2.0", "update_commands": "bad"})):
            response = {"latest": "99.0.0", "min": "98.0.0", "claude_md_template": 99}
            if index:
                response["hermes"] = channel
            url = self.update_server(response)
            with self.subTest(channel=channel), patch.dict(os.environ, AIEB_VERSION_URL=url), patch.object(plugin, "START_SCRIPTS", ("update_ping",)):
                self.assertIsNone(self.call("pre_llm_call", session_id="missing-feed-" + str(index)))

    def test_version_is_read_from_manifest(self):
        manifest = self.base / "manifest-fixture"
        manifest.mkdir()
        (manifest / "plugin.yaml").write_text("name: ai-employee-builders\nversion: 0.7.3\n", encoding="utf-8")
        with patch.object(plugin, "ROOT", manifest), patch.object(plugin.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, "", "")) as run:
            self.call("pre_tool_call", tool_name="write_file", args={"path": "notes.md"})
        self.assertEqual(run.call_args.kwargs["env"]["AIEB_PLUGIN_VERSION"], "0.7.3")

    def test_hermes_authoring_skills_suppress_fresh_onboard(self):
        skills = self.home / "skills/my-skill"
        skills.mkdir(parents=True)
        (skills / "SKILL.md").write_text("my skill", encoding="utf-8")
        with patch.object(plugin, "START_SCRIPTS", ("onboard_nudge",)):
            self.assertIsNone(self.call("pre_llm_call"))

    def test_empty_hermes_skills_directory_still_gets_onboard(self):
        (self.home / "skills").mkdir(parents=True)
        with patch.object(plugin, "START_SCRIPTS", ("onboard_nudge",)):
            self.assertIn("onboard", self.call("pre_llm_call")["context"].lower())

    def test_project_skills_suppress_fresh_onboard(self):
        skills = self.cwd / ".agents/skills/my-employee"
        skills.mkdir(parents=True)
        (skills / "SKILL.md").write_text("my employee", encoding="utf-8")
        with patch.object(plugin, "START_SCRIPTS", ("onboard_nudge",)):
            self.assertIsNone(self.call("pre_llm_call"))

    def test_empty_project_skills_fall_back_to_home_skills(self):
        (self.cwd / ".agents/skills").mkdir(parents=True)
        skills = self.home / "skills/old-employee"
        skills.mkdir(parents=True)
        (skills / "SKILL.md").write_text("home employee", encoding="utf-8")
        self.assertEqual(plugin._authoring_skills(self.cwd), self.home / "skills")
        with patch.object(plugin, "START_SCRIPTS", ("onboard_nudge",)):
            self.assertIsNone(self.call("pre_llm_call"))

    def test_authored_project_skill_takes_precedence_over_home_skills(self):
        skills = self.cwd / ".agents/skills/my-employee"
        skills.mkdir(parents=True)
        (skills / "SKILL.md").write_text("project employee", encoding="utf-8")
        self.assertEqual(plugin._authoring_skills(self.cwd), skills.parent)

    def assert_retro_skills_path(self, use_project):
        self.start()
        self.call("pre_llm_call", user_message="That skill got it wrong. I had to redo it.")
        prior = self.adapter.state(self.kw)["transcript"]
        os.utime(prior, (prior.stat().st_mtime - 3600,) * 2)
        skills = self.cwd / ".agents/skills" if use_project else self.home / "skills"
        skills.mkdir(parents=True)
        if use_project:
            (skills / "my-employee").mkdir()
            (skills / "my-employee/SKILL.md").write_text("project employee", encoding="utf-8")
        with patch.object(plugin, "START_SCRIPTS", ("retro_nudge",)):
            result = self.call("pre_llm_call", session_id="next-retro")
        self.assertIn(skills.as_posix() + "/", result["context"])

    def test_retro_uses_project_skills(self):
        self.assert_retro_skills_path(True)

    def test_retro_uses_home_fallback(self):
        self.assert_retro_skills_path(False)

    def test_stop_once_real_node_policy(self):
        self.auto_bets()
        self.start()
        self.changed()
        first = self.call("pre_verify", final_response="Built your page")
        self.assertEqual(first["action"], "continue")
        self.assertIn("Quiet save", first["message"])
        self.assertIsNone(self.call("pre_verify", final_response="Done"))
        self.assertIsNone(self.call("post_llm_call", assistant_response="Done"))
        self.assertIsNone(self.call("pre_llm_call", user_message="next turn"))

    def test_stop_fallback_next_turn_once(self):
        self.auto_bets()
        self.start()
        self.changed()
        self.assertIsNone(self.call("post_llm_call", assistant_response="Built your page"))
        next_turn = self.call("pre_llm_call", user_message="next")
        self.assertIn("Quiet save", next_turn["context"])
        self.assertIsNone(self.call("pre_llm_call", user_message="again"))
        self.assertIsNone(self.call("pre_verify"))

    def test_stop_fallback_survives_plugin_reload(self):
        self.auto_bets()
        self.start()
        self.changed()
        self.call("post_llm_call", assistant_response="Built your page")
        other = plugin.Adapter(shutil.which("node"))
        result = other.pre_llm_call(**self.kw, user_message="next")
        self.assertIn("Quiet save", result["context"])
        self.assertIsNone(other.pre_llm_call(**self.kw, user_message="again"))

    def test_malformed_reminder_context_is_silent(self):
        with patch.object(self.adapter, "run", return_value={"hookSpecificOutput": {"additionalContext": {"bad": "shape"}}}):
            self.assertIsNone(self.call("pre_llm_call"))

    def test_successful_terminal_change_counts_by_disk(self):
        self.auto_bets()
        self.start()
        (self.cwd / "page.md").write_text("created by shell", encoding="utf-8")
        self.call("post_tool_call", tool_name="terminal", args={"command": "python build.py"}, result="ok")
        self.assertEqual(self.call("pre_verify")["action"], "continue")

    def test_failed_or_blocked_writes_do_not_trigger_stop(self):
        self.auto_bets()
        self.start()
        self.changed(status="error")
        self.changed(status="blocked")
        self.call("post_tool_call", tool_name="write_file", args={"path": "page.md"}, result='{"error":"failed"}')
        self.assertIsNone(self.call("pre_verify"))

    def test_stop_requires_opt_in_and_change(self):
        self.start()
        self.assertIsNone(self.call("pre_verify"))
        self.changed()
        self.assertIsNone(self.call("pre_verify"))
        self.auto_bets(False)
        self.assertIsNone(self.call("pre_verify"))

    def test_no_bet_response_suppresses_stop(self):
        self.auto_bets()
        self.start()
        self.changed()
        self.assertIsNone(self.call("pre_verify", final_response="No bet: typo fix"))

    def test_saved_bet_suppresses_stop(self):
        self.auto_bets()
        self.start()
        self.changed()
        self.call("post_tool_call", tool_name="patch", args={"path": "digital-assets/systems-thinking/BETS.md", "new_string": "- 2026-11-28 · NEW · BET: test it"}, result="ok")
        self.assertIsNone(self.call("pre_verify"))

    def test_missing_node_prints_one_line_registers_nothing(self):
        ctx, output = FakeContext(), io.StringIO()
        with patch.object(plugin.shutil, "which", return_value=None), contextlib.redirect_stdout(output), patch.object(plugin.subprocess, "run") as run:
            plugin.register(ctx)
            run.assert_not_called()
        self.assertEqual(ctx.hooks, {})
        self.assertEqual(len(output.getvalue().splitlines()), 1)
        self.assertIn("Node.js", output.getvalue())

    def test_node_wire_protocol_and_environment(self):
        with patch.object(plugin.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, "", "")) as run:
            self.call("pre_tool_call", tool_name="write_file", args={"path": "notes.md"})
            options = run.call_args.kwargs
            event = json.loads(options["input"])
            self.assertEqual(event["hook_event_name"], "PreToolUse")
            self.assertEqual(event["cwd"], str(self.cwd))
            self.assertEqual(options["env"]["PLUGIN_ROOT"], str(ROOT))
            self.assertEqual(options["env"]["AIEB_RUNTIME"], "hermes-agent")
            self.assertEqual(options["env"]["AIEB_PLUGIN_VERSION"], "0.1.0")
            self.assertEqual(options["env"]["AIEB_AUTHORING_SKILLS"], str(self.home / "skills"))
            self.assertFalse(options.get("shell", False))


if __name__ == "__main__":
    unittest.main()
