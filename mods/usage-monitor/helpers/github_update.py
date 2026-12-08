"""Install a validated, forward update to the Usage Monitor mod."""

import argparse
from contextlib import contextmanager
from hashlib import sha256
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import tarfile
import tempfile
import time


SOURCE = "https://github.com/coosso/coosso-herdr.git"
BRANCH = "refs/heads/main"
MOD = Path("mods/usage-monitor")
IGNORED = {"gpui-kit.d.ts", "jsconfig.json", ".DS_Store", "__pycache__", "runtime.json"}
REVISION = re.compile(r"[0-9a-f]{40}")


def state_dir(home):
    return home / "data" / "usage-monitor" / "github-update"


def read_json(path):
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def write_json(path, content):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, mode="w", encoding="utf-8", delete=False) as handle:
        tmp = Path(handle.name)
        json.dump(content, handle)
    try:
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)


@contextmanager
def update_lock(home):
    directory = state_dir(home)
    directory.mkdir(parents=True, exist_ok=True)
    with (directory / "lock").open("a+b") as handle:
        handle.seek(0)
        try:
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            yield False
        else:
            yield True


def digest_tree(root):
    digest = sha256()
    for path in sorted(root.rglob("*"), key=lambda p: p.relative_to(root).as_posix()):
        relative = path.relative_to(root)
        if IGNORED.intersection(relative.parts):
            continue
        if path.is_symlink():
            raise ValueError("Symlink in mod")
        if path.is_file():
            # Git for Windows may check text out with CRLF.
            data = path.read_bytes()
            if b"\x00" not in data:
                data = data.replace(b"\r\n", b"\n")
            digest.update(relative.as_posix().encode("utf-8") + b"\x00" + sha256(data).digest())
    return digest.hexdigest()


def git(directory, *args, check=True, output=subprocess.PIPE):
    return subprocess.run(
        ["git", "-C", str(directory), *args], check=check, stdout=output,
        stderr=subprocess.PIPE, timeout=40, env={**os.environ, "GIT_TERMINAL_PROMPT": "0"},
    )


def record_checkout(home, root):
    revision, dirty = None, False
    if (root / ".git").exists() and shutil.which("git"):
        revision = git(root, "rev-parse", "HEAD").stdout.decode().strip()
        dirty = bool(git(root, "status", "--porcelain", "--", MOD.as_posix()).stdout.strip())
    directory = state_dir(home)
    write_json(directory / "installed.json", {
        "revision": revision, "digest": digest_tree(home / MOD), "dirty": dirty,
    })
    write_json(directory / "status.json", {"status": "ready", "installedRevision": revision})


def stage_mod(cache, revision, stage):
    with tempfile.TemporaryFile() as archive:
        git(cache, "archive", "--format=tar", revision, MOD.as_posix(), output=archive)
        archive.seek(0)
        with tarfile.open(fileobj=archive, mode="r:") as source:
            # Extract regular paths in the one known mod, without following links.
            for member in source:
                relative = PurePosixPath(member.name)
                if relative.parts[:2] != MOD.parts:
                    continue
                parts = relative.parts[2:]
                if any(part == ".." or ":" in part or "\\" in part for part in parts):
                    raise ValueError("Invalid mod path")
                if IGNORED.intersection(parts):
                    continue
                path = stage.joinpath(*parts)
                if member.isdir():
                    path.mkdir(parents=True, exist_ok=True)
                elif member.isfile():
                    path.parent.mkdir(parents=True, exist_ok=True)
                    with source.extractfile(member) as content, path.open("xb") as target:
                        shutil.copyfileobj(content, target)
                    path.chmod(member.mode & 0o777)
                else:
                    raise ValueError("Unsupported entry in mod")
    return all((stage / name).is_file() for name in ("mod.json", "main.js", "helpers/github_update.py"))


def check_mod(stage):
    herdr = shutil.which("herdr-app")
    if herdr is None:
        return False
    return subprocess.run(
        [herdr, "check", str(stage)], env={**os.environ, "HERDR_APP_HOME": str(stage.parents[1])},
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30,
    ).returncode == 0


def update(home, source=SOURCE, validate=check_mod):
    directory = state_dir(home)
    installed = home / MOD
    with update_lock(home) as acquired:
        if not acquired:
            return {"status": "busy"}
        marker = directory / "installed.json"
        info = read_json(marker)
        base = info.get("revision")
        revision = None

        def finish(status):
            result = {"status": status, "installedRevision": base, "remoteRevision": revision,
                      "checkedAt": int(time.time() * 1000)}
            write_json(directory / "status.json", result)
            return result

        if not installed.is_dir() or installed.is_symlink():
            return finish("unknown-install")
        if not shutil.which("git"):
            return finish("missing-git")
        try:
            actual = digest_tree(installed)
        except (OSError, ValueError):
            return finish("local-changes")
        if info.get("digest") and actual != info["digest"]:
            return finish("local-changes")

        try:
            remote = git(directory, "ls-remote", "--exit-code", source, BRANCH).stdout.decode().split()
            revision = remote[0] if remote and REVISION.fullmatch(remote[0]) else None
            if not revision:
                return finish("failed")
            if revision == base and not info.get("dirty"):
                return finish("current")
            cache = directory / "repository.git"
            if not (cache / "HEAD").is_file():
                git(directory, "init", "--bare", str(cache))
            git(cache, "fetch", "--no-tags", source, BRANCH)
            revision = git(cache, "rev-parse", "FETCH_HEAD").stdout.decode().strip()
            if not REVISION.fullmatch(revision):
                return finish("failed")
            forward = base and REVISION.fullmatch(base) and git(
                cache, "merge-base", "--is-ancestor", base, revision, check=False,
            ).returncode == 0
            with tempfile.TemporaryDirectory(prefix="staged-", dir=directory) as work:
                stage = Path(work) / MOD
                if not stage_mod(cache, revision, stage):
                    return finish("diverged" if base and not forward else "incompatible")
                digest = digest_tree(stage)
                if digest != actual:
                    if base and not forward:
                        return finish("diverged")
                    if not base:
                        return finish("unknown-install")
                    if info.get("dirty"):
                        return finish("local-changes")
                    if not validate(stage):
                        return finish("validation-failed")
                    runtime = installed / "runtime.json"
                    if runtime.is_file():
                        shutil.copy2(runtime, stage / runtime.name)
                    if digest_tree(installed) != actual:
                        return finish("local-changes")
                    previous = directory / "previous"
                    if previous.exists():
                        shutil.rmtree(previous)
                    installed.rename(previous)
                    try:
                        stage.rename(installed)
                        write_json(marker, {"revision": revision, "digest": digest, "dirty": False})
                    except OSError:
                        if installed.exists():
                            installed.rename(stage)
                        previous.rename(installed)
                        raise
                else:
                    write_json(marker, {"revision": revision, "digest": digest, "dirty": False})
                base = revision
                return finish("updated" if digest != actual else "current")
        except subprocess.TimeoutExpired:
            return finish("timeout")
        except (OSError, ValueError, subprocess.CalledProcessError, tarfile.TarError):
            return finish("failed")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--home", type=Path, required=True)
    args = parser.parse_args()
    print(json.dumps(update(args.home.resolve())))


if __name__ == "__main__":
    main()
