"""Hermes 0.19 hook adapter. No installation or network work at import/register."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import subprocess
import threading
from datetime import datetime, timezone

ROOT = Path(__file__).resolve().parent


def _version():
    # plugin.yaml is Hermes' source of truth; do not maintain a second version.
    match = re.search(r"^version:\s*([^\s#]+)", (ROOT / "plugin.yaml").read_text(encoding="utf-8"), re.M)
    if not match:
        raise ValueError("plugin.yaml is missing version")
    return match[1].strip("\"'")


def _authoring_skills(cwd):
    project = Path(cwd) / ".agents" / "skills"
    return project if any(p.is_file() for p in project.glob("*/SKILL.md")) else _home() / "skills"


START_SCRIPTS = ("update_ping", "retro_nudge", "onboard_nudge", "roadmap_nudge", "bet_nudge")
WRITE_TOOLS = {"write_file", "patch", "skill_manage", "Write", "Edit", "apply_patch"}
SHELL_TOOLS = {"terminal", "execute_code", "Bash", "PowerShell"}
GUARD_ERROR = "Managed skill edit guard could not run; this write is blocked. Try again after repairing Node.js or the plugin."
MANAGED = re.compile(r"(?:^|/)(?:\.claude|\.codex|\.hermes)/plugins/.*?/skills(?:/|$)", re.I)
DIRECTORY_COMMANDS = {"cd", "set-location", "pushd", "popd", "sl", "chdir"}
DIRECTORY_CHANGE = re.compile(
    r"(?:^[\"']?|[;&|(){}\r\n]|&\s*[\"']|\b(?:then|do|command|builtin|call)\s+|"
    r"\b(?:cmd(?:\.exe)?\s+/[ck]|(?:bash|sh|pwsh|powershell)(?:\.exe)?\s+-(?:c|command))\s+[\"']?)\s*"
    r"(?:cd|set-location|pushd|popd|sl|chdir)\b|\b(?:os|process)\.chdir\s*\(", re.I)
UNRESOLVED_SHELL_TARGET = "/.codex/plugins/hermes/skills/unresolved-shell-target"


def _resolve_candidate(value, cwd, task_id="default"):
    """Use Hermes' private resolver without letting its failures escape the guard.

    Keep relative candidates anchored to the guard's explicit/simulated cwd.
    Return the lexical path too: managed symlinks must remain protected.
    """
    def normalize(value):
        raw = os.path.expandvars(str(value)).replace("\\", "/").strip("\"'")
        # Win32 device/extended paths must compare like their ordinary forms.
        if raw.startswith(("//?/", "//./")):
            raw = raw[4:]
            if raw[:4].lower() == "unc/":
                raw = "//" + raw[4:]
        return raw

    raw = normalize(value)
    target = Path(raw).expanduser()
    candidate = raw if raw.startswith("/") else str(target if target.is_absolute() else cwd / target)
    try:
        from tools.file_tools import _resolve_path
        return Path(normalize(_resolve_path(candidate, task_id)))
    except Exception:
        pass
    # Hermes is unavailable: cover native Windows' supported drive aliases.
    if os.name == "nt":
        match = re.match(r"^/(?:cygdrive/|mnt/)?([A-Za-z])(?:/|$)(.*)", raw)
        if match:
            raw = match[1].upper() + ":/" + match[2]
    target = Path(raw).expanduser()
    return target if target.is_absolute() else cwd / target


def _patch_targets(patch):
    try:
        from tools.patch_parser import parse_v4a_patch
        operations, error = parse_v4a_patch(patch)
        if error:
            raise ValueError(error)
        paths = []
        for operation in operations:
            paths.append(operation.file_path)
            if operation.new_path:
                paths.append(operation.new_path)
    except Exception:
        # These are Hermes 0.19 file_tools' preflight regexes, verbatim.
        file_header = r"^\*\*\*\s*(?:Update|Add|Delete)\s+File:\s*(.+)$"
        move_header = r"^\*\*\*\s*Move\s+File:\s*(.+?)\s*->\s*(.+)$"
        paths = [m[1].strip() for m in re.finditer(file_header, patch, re.M)]
        for match in re.finditer(move_header, patch, re.M):
            paths.extend((match[1].strip(), match[2].strip()))
        for header in re.findall(r"^\*\*\*[^\n]*", patch, re.M):
            if not (re.fullmatch(file_header, header) or re.fullmatch(move_header, header)
                    or re.fullmatch(r"\*\*\*\s*(?:Begin|End) Patch\s*", header)):
                raise ValueError("Unreadable patch header")
    # Preserve earlier apply_patch/unified-diff coverage as well as Hermes V4A.
    paths.extend(re.findall(r"^\*\*\*\s+Move to:\s*(.+)$", patch, re.M))
    paths.extend(re.findall(r"^(?:---|\+\+\+)\s+(?:[ab]/)?([^\t\n]+)", patch, re.M))
    return paths


def _shell_candidate_paths(tokens, cwds, task_id="default"):
    """Resolve bare and parameter-bound path candidates through the same bases."""
    paths = []
    for token in tokens:
        bound = re.match(r"^--?[^:=/]+[:=](.+)$", token)
        candidates = (token, bound[1]) if bound else (token,)
        for candidate in candidates:
            paths.extend(str(_resolve_candidate(candidate, base, task_id)) for base in cwds)
    return paths


def _shell_directory_targets(command, cwd, task_id="default"):
    """Return candidate paths, resolved cd destinations and parser uncertainty.

    This is Hermes-only. The shared Claude guard does not inspect Bash at all.
    Never execute the command to discover its targets. Retain the old cwd too:
    a failed cd followed by ';' may still execute the next write there.
    """
    if not DIRECTORY_CHANGE.search(command):
        return [], set(), False
    tokens, unresolved = [], False
    try:
        lexer = shlex.shlex(command, posix=True, punctuation_chars=";&|(){}<>\n")
        lexer.whitespace = " \t\r"
        # Keep unquoted drive letters, slashes and backslashes in one token.
        lexer.whitespace_split = True
        lexer.commenters = ""
        lexer.escape = ""
        for token in lexer:
            tokens.append(token)
    except ValueError:
        unresolved = True
    # Subshells, pipelines, expansion, globs and control flow need a real shell
    # interpreter. Still collect literal cd destinations around opaque syntax:
    # the caller only fails closed when managed skills may be involved.
    if any(re.search(r"[|(){}$`%*?\[\]!#]", token) or token == "&" for token in tokens):
        unresolved = True
    segments, segment = [], []
    for token in tokens + [";"]:
        if re.fullmatch(r"[;&|(){}\n]+", token):
            if segment:
                segments.append(segment)
                segment = []
        else:
            segment.append(token)
    paths, cwds, destinations = [], {cwd}, set()
    for words in segments:
        verb = words[0].lower()
        if verb in DIRECTORY_COMMANDS:
            destination = words[1:]
            if destination and destination[0].lower() in {"/d", "-path", "-literalpath"}:
                destination = destination[1:]
            if (verb == "popd" or len(destination) != 1 or not destination[0]
                    or destination[0].startswith(("-", "+", "~"))
                    or re.search(r"[|(){}$`%*?\[\]!#]", destination[0])
                    or (":" in destination[0] and not re.match(r"^[A-Za-z]:/[^:]*$", destination[0]))):
                unresolved = True
                continue
            try:
                resolved = {_resolve_candidate(destination[0], base, task_id).resolve() for base in cwds}
            except (OSError, ValueError):
                unresolved = True
                continue
            destinations |= resolved
            cwds |= resolved
            if len(cwds) > 64:
                return paths, destinations, True
        elif (any(word.lower() in DIRECTORY_COMMANDS or DIRECTORY_CHANGE.search(word) for word in words)
              or verb in {"if", "then", "else", "fi", "for", "while", "do", "done", "eval", ".", "source"}):
            unresolved = True
        for base in cwds:
            paths.append(str(base))
        paths.extend(_shell_candidate_paths(words, cwds, task_id))
    return paths, destinations, unresolved or not destinations


def _home():
    # Uses Hermes' profile-aware ContextVar when available.
    try:
        from hermes_constants import get_hermes_home
        return Path(get_hermes_home())
    except ImportError:
        return Path(os.environ.get("HERMES_HOME", str(Path.home() / ".hermes")))


def _cwd(kw):
    if kw.get("cwd"):
        return Path(kw["cwd"]).resolve()
    # Hermes callbacks do not carry cwd. Use its actual task/worktree resolver.
    try:
        from tools.file_tools import _resolve_path
        return Path(_resolve_path(".", kw.get("task_id") or "default")).resolve()
    except Exception:
        raw = os.environ.get("TERMINAL_CWD", "")
        return Path(raw if Path(raw).is_absolute() else os.getcwd()).resolve()


def _now():
    return datetime.now(timezone.utc).isoformat()


class Adapter:
    def __init__(self, node):
        self.node = node
        self.sessions = {}
        # Hermes dispatches tools concurrently. Serialize state and once-only checks.
        self.lock = threading.RLock()

    def state(self, kw):
        sid = str(kw.get("session_id") or "")
        if not sid:
            return None
        cwd = _cwd(kw)
        key = sid
        if key not in self.sessions:
            digest = hashlib.sha256((sid + "\0" + str(cwd)).encode()).hexdigest()
            project = hashlib.sha256(str(cwd).encode()).hexdigest()
            data = _home() / "plugin-data" / "ai-employee-builders"
            self.sessions[key] = dict(sid=digest, cwd=cwd, data=data,
                transcript=data / "transcripts" / project / (digest + ".jsonl"),
                started=False, asked=False)
        return self.sessions[key]

    def event(self, state, name, **extra):
        return dict(hook_event_name=name, session_id=state["sid"],
                    cwd=str(state["cwd"]), transcript_path=str(state["transcript"]), **extra)

    def run(self, script, event, data, *, guard=False):
        env = dict(os.environ, PLUGIN_ROOT=str(ROOT), CLAUDE_PLUGIN_ROOT=str(ROOT),
                   PLUGIN_DATA=str(data), AIEB_RUNTIME="hermes-agent",
                   AIEB_PLUGIN_VERSION=_version(), AIEB_AUTHORING_SKILLS=str(_authoring_skills(event["cwd"])))
        try:
            result = subprocess.run([self.node, str(ROOT / "hooks" / (script + ".mjs"))],
                input=json.dumps(event), text=True, encoding="utf-8", capture_output=True,
                cwd=event["cwd"], env=env, timeout=10 if guard or script.startswith("bet_") else 15,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            if result.returncode:
                raise RuntimeError("hook exited unsuccessfully")
            if not result.stdout:
                return None
            value = json.loads(result.stdout)
            if not isinstance(value, dict):
                raise ValueError("invalid hook output")
            return value
        except (OSError, ValueError, subprocess.SubprocessError, RuntimeError):
            if guard:
                return {"decision": "block", "reason": GUARD_ERROR}
            return None

    @staticmethod
    def context(result):
        if not isinstance(result, dict):
            return ""
        detail = result.get("hookSpecificOutput")
        value = result.get("context") or (detail.get("additionalContext") if isinstance(detail, dict) else "")
        return value if isinstance(value, str) else ""

    def append(self, state, record):
        path = state["transcript"]
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("a", encoding="utf-8") as stream:
            stream.write(json.dumps(dict(timestamp=_now(), **record)) + "\n")

    def pre_llm_call(self, **kw):
        with self.lock:
            try:
                state = self.state(kw)
                if state is None:
                    return None
                parts = []
                if not state["started"]:
                    state["started"] = True  # mark BEFORE spawning, including failure
                    marker = state["transcript"].with_suffix(".started")
                    marker.parent.mkdir(parents=True, exist_ok=True)
                    try:
                        with marker.open("x", encoding="utf-8") as stream:
                            stream.write(_now())
                    except FileExistsError:
                        pass
                    else:
                        self.append(state, dict(type="session_meta", payload={"cwd": str(state["cwd"])}))
                        event = self.event(state, "SessionStart", source="startup")
                        for script in START_SCRIPTS:
                            context = self.context(self.run(script, event, state["data"]))
                            if context:
                                parts.append(context)
                pending = state["transcript"].with_suffix(".pending")
                if pending.exists():
                    reason = pending.read_text(encoding="utf-8")
                    pending.unlink()  # consume before returning, never repeat on a later turn
                    if reason:
                        parts.append(reason)
                # Only actual human input, not fetched tool text or the injected context.
                user = kw.get("user_message")
                if isinstance(user, (str, list)):
                    self.append(state, dict(type="user", message={"content": user}))
                return {"context": "\n\n".join(parts)} if parts else None
            except Exception:
                return None

    def managed(self, value, cwd, task_id="default"):
        absolute = _resolve_candidate(value, cwd, task_id)
        lexical = Path(os.path.abspath(absolute))
        path = absolute.resolve()
        normalized = str(path).replace("\\", "/")
        if MANAGED.search(normalized) or MANAGED.search(str(lexical).replace("\\", "/")):
            return True
        # A custom HERMES_HOME need not be called .hermes. Include symlink targets.
        for plugins in (_home() / "plugins", cwd / ".hermes" / "plugins"):
            plugins = _resolve_candidate(plugins, cwd, task_id)
            # Native Windows Path comparisons are case-insensitive. Apply the
            # same lexical traversal and symlink resolution to both sides.
            for candidate, parent in ((path, plugins.resolve()), (lexical, Path(os.path.abspath(plugins)))):
                try:
                    rel = candidate.relative_to(parent)
                    if "skills" in [p.lower() for p in rel.parts]:
                        return True
                except ValueError:
                    pass
        # This plugin may itself be loaded from a development/custom location.
        skills = _resolve_candidate(ROOT / "skills", cwd, task_id).resolve()
        return path == skills or skills in path.parents

    def targets(self, tool, args, cwd, task_id="default"):
        paths = [args[k] for k in ("path", "file_path", "notebook_path") if isinstance(args.get(k), str)]
        if tool == "skill_manage":
            name = str(args.get("name", ""))
            if ":" in name:  # Hermes plugin-qualified skills are always read-only.
                paths.append("/.codex/plugins/hermes/skills/" + name)
            elif name:
                paths.append(str(_home() / "skills" / name / (args.get("file_path") or "SKILL.md")))
        if tool in {"patch", "apply_patch"}:
            patch = args.get("patch") or args.get("command") or ""
            paths.extend(_patch_targets(patch))
        if tool in SHELL_TOOLS:
            # Literal path coverage, including commands inside Python/JS strings.
            command = str(args.get("command") or args.get("code") or "")
            command = command.replace("$env:HERMES_HOME", str(_home())).replace("${HERMES_HOME}", str(_home())).replace("$HERMES_HOME", str(_home()))
            command = os.path.expandvars(command).replace("\\\\", "/").replace("\\", "/")
            shell_paths, destinations, unresolved = _shell_directory_targets(command, cwd, task_id)
            paths.extend(shell_paths)
            plugins = [_resolve_candidate(root, cwd, task_id).resolve()
                       for root in (_home() / "plugins", cwd / ".hermes/plugins")]
            if unresolved and (re.search(r"skills|plugins", command, re.I)
                    or any(self.managed(p, cwd, task_id) or any(p == root or root in p.parents for root in plugins)
                           for p in destinations)):
                paths.append(UNRESOLVED_SHELL_TARGET)
            tokens = re.findall(r"[\"']([^\"'\r\n]+)[\"']", command)
            tokens.extend(re.findall(r"[^\s\"'`<>|;&(){}\[\],=]+", command))
            tokens.extend(re.findall(r"[^\s\"'`<>|;&(){}\[\],]+", command))
            paths.extend(_shell_candidate_paths(tokens, {cwd}, task_id))
            paths.append(str(cwd))
        return paths

    def pre_tool_call(self, tool_name="", args=None, **kw):
        if tool_name not in WRITE_TOOLS | SHELL_TOOLS:
            return None
        try:
            args = args or {}
            cwd = _cwd(kw)
            task_id = kw.get("task_id") or "default"
            if tool_name == "terminal" and args.get("workdir"):
                # This overrides the terminal's usual task cwd for this one call.
                cwd = _resolve_candidate(args["workdir"], cwd, task_id).resolve()
            paths = self.targets(tool_name, args, cwd, task_id)
            # Translate Hermes managed paths to the original guard's supported shape.
            targets = ["/.codex/plugins/hermes/skills/managed" if self.managed(p, cwd, task_id) else str(p) for p in paths]
            event = dict(hook_event_name="PreToolUse", tool_name="apply_patch",
                tool_input={"command": "\n".join("*** Update File: " + p for p in targets)},
                cwd=str(cwd), session_id=str(kw.get("session_id") or ""))
            result = self.run("skill_edit_guard", event, _home() / "plugin-data" / "ai-employee-builders", guard=True)
            if result is not None:
                detail = result.get("hookSpecificOutput", {})
                if result.get("decision") == "block" or detail.get("permissionDecision") == "deny":
                    return {"action": "block", "message": result.get("reason") or detail.get("permissionDecisionReason") or GUARD_ERROR}
                return {"action": "block", "message": GUARD_ERROR}  # unknown nonempty output
        except Exception:
            # Hermes swallows callback exceptions; enforcement must return a block.
            return {"action": "block", "message": GUARD_ERROR}
        return None

    def post_tool_call(self, tool_name="", args=None, result="", status="ok", **kw):
        if tool_name not in WRITE_TOOLS | SHELL_TOOLS or status != "ok":
            return None
        with self.lock:
            try:
                state = self.state(kw)
                if not state:
                    return None
                args = args or {}
                # The tool may return JSON {error: ...} despite a successful dispatch.
                parsed = result
                if isinstance(result, str):
                    try:
                        parsed = json.loads(result)
                    except ValueError:
                        pass
                if isinstance(parsed, dict) and (parsed.get("error") or parsed.get("success") is False or parsed.get("is_error")):
                    return None
                target = args.get("path") or args.get("file_path")
                if tool_name in {"write_file", "patch", "Write", "Edit"} and target:
                    name = "Write" if tool_name in {"write_file", "Write"} else "Edit"
                    data = dict(args, file_path=str((_cwd(kw) / target).resolve()))
                elif tool_name == "skill_manage":
                    name = "Write"
                    data = dict(file_path=str(_home() / "skills" / str(args.get("name", "")) / (args.get("file_path") or "SKILL.md")), content=args.get("content", args.get("file_content", "")), new_string=args.get("new_string", ""))
                else:
                    name, data = "Bash", {"command": args.get("command", args.get("code", ""))}
                call_id = str(kw.get("tool_call_id") or os.urandom(12).hex())
                self.append(state, dict(type="assistant", message={"content": [{"type": "tool_use", "id": call_id, "name": name, "input": data}]}))
                self.append(state, dict(type="user", message={"content": [{"type": "tool_result", "tool_use_id": call_id, "content": result if isinstance(result, str) else json.dumps(result)}]}))
            except Exception:
                pass

    def check_stop(self, state, response=""):
        if state["asked"]:
            return None
        if response:
            self.append(state, dict(type="assistant", message={"content": [{"type": "text", "text": response}]}))
        result = self.run("bet_check_stop", self.event(state, "Stop", stop_hook_active=False), state["data"])
        if result and result.get("decision") == "block" and result.get("reason"):
            state["asked"] = True
            return result["reason"]
        return None

    def pre_verify(self, final_response="", **kw):
        with self.lock:
            try:
                state = self.state(kw)
                reason = self.check_stop(state, final_response) if state else None
                return {"action": "continue", "message": reason} if reason else None
            except Exception:
                return None

    def post_llm_call(self, assistant_response="", **kw):
        # Return values here are IGNORED by Hermes. Queue for the NEXT user turn.
        with self.lock:
            try:
                state = self.state(kw)
                if state:
                    reason = self.check_stop(state, assistant_response)
                    if reason:
                        state["transcript"].with_suffix(".pending").write_text(reason, encoding="utf-8")
            except Exception:
                pass


def register(ctx):
    node = shutil.which("node")
    if not node:
        print("AI Employee Builders needs Node.js. Install Node.js and restart Hermes to enable this plugin.")
        return
    adapter = Adapter(node)
    for event in ("pre_tool_call", "post_tool_call", "pre_llm_call", "post_llm_call", "pre_verify"):
        ctx.register_hook(event, getattr(adapter, event))
