"""Install the manifest-listed workboard component into one named Git checkout."""

import argparse
from contextlib import contextmanager, nullcontext
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile


SOURCE = Path(__file__).resolve().parents[2]
COMPONENT = Path("scripts/agent-workboard")
EVENTS = ("SessionStart", "UserPromptSubmit", "PostToolUse", "Stop", "SessionEnd",
          "SubagentStart", "SubagentStop")


def load_object(data):
    def unique(pairs):
        obj = dict(pairs)
        if len(obj) != len(pairs):
            raise ValueError("duplicate JSON keys")
        return obj

    def invalid_constant(value):
        raise ValueError(f"invalid JSON constant: {value}")

    value = json.loads(data.decode("utf-8-sig"), object_pairs_hook=unique,
                       parse_constant=invalid_constant)
    if not isinstance(value, dict):
        raise ValueError("expected a JSON object")
    return value


def member(root, name):
    path = root / name
    # Reject redirects even inside the checkout: two manifest names must not
    # refer to the same file, and a config link may belong to another component.
    if Path(name).anchor or ".." in Path(name).parts or path.resolve() != path:
        raise ValueError(f"unsafe component path: {path}")
    return path


def registrations(provider):
    # Git runs shell aliases at the worktree root on Windows and POSIX.
    # The -c option defines this alias for this process only.
    # In a linked checkout Git exports GIT_DIR for the alias. Clear it so
    # the board's own git -C <payload.cwd> resolves that path independently.
    command = ('git -c "alias.agent-workboard-hook=!unset GIT_DIR GIT_WORK_TREE GIT_PREFIX; exec python -B '
               'scripts/agent-workboard/board.py hook" agent-workboard-hook ' + provider)
    for event in EVENTS:
        handler = {"type": "command", "command": command,
                   "timeout": 3 if event == "SessionEnd" else 15}
        group = {"hooks": [handler]}
        if event == "PostToolUse":
            group["matcher"] = ("^(Bash|PowerShell|Edit|Write|NotebookEdit)$"
                                if provider == "claude" else "^(Bash|apply_patch|Edit|Write)$")
        yield event, group


def merged_config(original, provider):
    settings = load_object(original) if original is not None else {}
    hooks = settings.setdefault("hooks", {})
    if not isinstance(hooks, dict):
        raise ValueError("expected an object under hooks")
    changed = False
    for event, group in registrations(provider):
        groups = hooks.setdefault(event, [])
        if not isinstance(groups, list):
            raise ValueError(f"expected a list under hooks.{event}")
        found = False
        for existing in groups:
            if not isinstance(existing, dict) or not isinstance(existing.get("hooks"), list):
                raise ValueError(f"invalid matcher group under hooks.{event}")
            for handler in existing["hooks"]:
                if not isinstance(handler, dict):
                    raise ValueError(f"invalid handler under hooks.{event}")
                command = handler.get("command", "")
                if command == group["hooks"][0]["command"]:
                    same_match = ({k: v for k, v in existing.items() if k != "hooks"} ==
                                  {k: v for k, v in group.items() if k != "hooks"})
                    if found or not same_match or handler != group["hooks"][0]:
                        raise ValueError(f"conflicting workboard registration under hooks.{event}")
                    found = True
                elif isinstance(command, str):
                    normalized = command.replace("\\", "/")
                    if ("alias.agent-workboard-hook=" in command or
                        ("agent-workboard/board.py" in normalized and f"hook {provider}" in normalized)):
                        raise ValueError(f"existing workboard command differs under hooks.{event}")
        if not found:
            groups.append(group)
            changed = True
    if not changed:
        return original
    text = json.dumps(settings, ensure_ascii=False, indent=2) + "\n"
    if original and b"\r\n" in original:
        text = text.replace("\n", "\r\n")
    encoding = "utf-8-sig" if original and original.startswith(b"\xef\xbb\xbf") else "utf-8"
    return text.encode(encoding)


def current(path):
    try:
        return path.read_bytes()
    except FileNotFoundError:
        return None


def install_plan(target):
    manifest = load_object((SOURCE / COMPONENT / "manifest.json").read_bytes())
    changes = []
    for name in manifest["files"]:
        dest = member(target, name)
        data = member(SOURCE, name).read_bytes()
        before = current(dest)
        if before is None:
            changes.append((dest, None, data))
        elif before != data:
            raise ValueError(f"component file differs; reconcile before installing: {dest}")
    for provider, name in manifest["registrations"].items():
        dest = member(target, name)
        before = current(dest)
        try:
            data = merged_config(before, provider)
        except ValueError as error:
            raise ValueError(f"{dest}: {error}") from error
        if before != data:
            changes.append((dest, before, data))
    return changes


def write_change(path, before, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".workboard-", delete=False) as file:
        stage = Path(file.name)
    try:
        stage.write_bytes(data)
        if before is None:
            # Publish the complete file without replacing a concurrent creation.
            if os.name == "nt":
                os.rename(stage, path)
            else:
                os.link(stage, path)
        else:
            stage.chmod(path.stat().st_mode)
            if current(path) != before:
                raise ValueError(f"file changed during installation; rerun: {path}")
            os.replace(stage, path)
    finally:
        stage.unlink(missing_ok=True)


def target_env():
    # The installer can itself be called by a Git alias or parent Git process.
    # Ask Git to discover the explicitly named target using its own metadata.
    env = os.environ.copy()
    for key in ("GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_PREFIX",
                "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"):
        env.pop(key, None)
    return env


def git_path(root, option):
    result = subprocess.run(["git", "-C", str(root), "rev-parse", option],
                            env=target_env(), capture_output=True, check=False)
    if result.returncode:
        raise ValueError(f"expected an existing Git checkout: {root}")
    return Path(os.fsdecode(result.stdout).rstrip("\r\n")).resolve()


@contextmanager
def install_lock(root):
    lock = git_path(root, "--absolute-git-dir") / "agent-workboard-install.lock"
    try:
        handle = lock.open("x")
    except FileExistsError:
        raise ValueError(f"another installation holds {lock}; check before retrying") from None
    try:
        with handle:
            handle.write(f"{os.getpid()}\n")
        yield
    finally:
        lock.unlink()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", required=True, type=Path, help="existing Git worktree root")
    parser.add_argument("--dry-run", action="store_true", help="preview files and registrations")
    parser.add_argument("--no-start", action="store_true", help="defer startup to a trusted session")
    args = parser.parse_args()
    target = args.target.resolve(strict=True)
    if git_path(target, "--show-toplevel") != target:
        raise ValueError(f"--target must name the worktree root: {target}")
    with nullcontext() if args.dry_run else install_lock(target):
        changes = install_plan(target)
        for path, before, data in changes:
            print(f"{'merge' if before is not None else 'add'} {path.relative_to(target)}")
            if not args.dry_run:
                write_change(path, before, data)
    if not changes:
        print(f"Component files and registrations are current in {target}")
    if not args.no_start:
        if args.dry_run:
            print(f"Would start Agent Workboard in {target}")
        else:
            subprocess.run([sys.executable, "-B", str(target / COMPONENT / "board.py"),
                            "--root", str(target), "start"], cwd=target, env=target_env(), check=True)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        sys.exit(f"Workboard install: {error}")
