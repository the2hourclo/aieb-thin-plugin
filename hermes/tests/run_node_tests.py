"""Run every copied upstream test with upstream-only layout fixtures off-package.

python tests/run_node_tests.py --reference <read-only Claude plugin export>
"""
import argparse
import json
from pathlib import Path
import os
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reference", type=Path, required=True)
    args = parser.parse_args()
    runtime = ROOT / ".test-runtime"
    runtime.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=runtime) as temp:
        stage = Path(temp)
        shutil.copytree(ROOT / "hooks", stage / "hooks")
        # Two original tests also check the Claude/Codex distribution's manifest
        # and agent definitions. These fixtures never ship in this Hermes plugin.
        # Runtime-gate checks exercise both hosts, so retain both manifests.
        shutil.copytree(args.reference / ".claude-plugin", stage / ".claude-plugin")
        codex = stage / ".codex-plugin"
        if (args.reference / ".codex-plugin").is_dir():
            shutil.copytree(args.reference / ".codex-plugin", codex)
        else:
            # The supplied hooks-only export has the released Claude manifest.
            # Provide the same version plus Codex's hook pointer as a test fixture.
            manifest = json.loads((args.reference / ".claude-plugin/plugin.json").read_text(encoding="utf-8"))
            manifest["hooks"] = "./hooks/hooks.json"
            codex.mkdir()
            (codex / "plugin.json").write_text(json.dumps(manifest), encoding="utf-8")
        if (args.reference / "agents").is_dir():
            shutil.copytree(args.reference / "agents", stage / "agents")
        env = dict(os.environ, TMP=str(stage), TEMP=str(stage))
        # Test the original hosts' defaults; Hermes-specific tests run separately.
        for name in ("AIEB_RUNTIME", "AIEB_PLUGIN_VERSION", "AIEB_AUTHORING_SKILLS"):
            env.pop(name, None)
        tests = sorted(str(p) for p in (stage / "hooks/lib").glob("*.test.mjs"))
        if not (stage / "agents").exists():
            excluded = stage / "hooks/lib/review-fix-thin-plugin.test.mjs"
            tests.remove(str(excluded))
            # Run ALL hook assertions from this mixed hook/agent packaging test.
            # The copied source remains unchanged; only this disposable test slice
            # excludes the final, unrelated source-distribution checks.
            source = excluded.read_text(encoding="utf-8")
            hook_tests, separator, _ = source.partition("// ---- stale tool references")
            assert separator, "Upstream test layout changed; review the extraction boundary"
            extracted = stage / "hooks/lib/review-fix-hooks.test.mjs"
            extracted.write_text(hook_tests, encoding="utf-8")
            tests.append(str(extracted))
            print("SKIP review-fix source-distribution/agent checks: supplied export omits agent fixtures. ALL hook assertions still run unchanged.", flush=True)
        print(f"Running {len(tests)} Node test files (copied hook assertions, isolated layout fixtures).", flush=True)
        return subprocess.call([shutil.which("node") or "node", "--test", *tests], cwd=stage, env=env)


if __name__ == "__main__":
    sys.exit(main())
