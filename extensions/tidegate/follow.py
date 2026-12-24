"""Build or test an upstream tag in a disposable tree. Never deploy or publish."""
import argparse
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile

HERE = Path(__file__).resolve().parent
REPO = "repos/Syh1906/axon-hub"


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("tag", help="Full Axon fork release tag")
    cli.add_argument("--check", action="store_true", help="Only run the host + plugin routing suite")
    args = cli.parse_args()
    tag = args.tag
    if not re.fullmatch(r"v[0-9]+[.][0-9]+[.][0-9]+[a-zA-Z0-9.-]*-fork[.][0-9]+", tag):
        cli.error("Expected a fork release tag, not a branch.")
    output = Path.cwd() / f"tidegate-{tag}-linux-amd64.tar.gz"
    if not args.check and output.exists():
        cli.error(f"Output exists: {output}")
    rev = subprocess.check_output(["gh", "api", f"{REPO}/commits/{tag}", "--jq", ".sha"],
                                  encoding="utf-8").strip()
    if not re.fullmatch("[a-f0-9]{40}", rev):
        cli.error("Cannot resolve the release.")
    print(f"Verifying {tag} @ {rev}", flush=True)
    # pnpm can create paths beyond MAX_PATH. Give Python's cleanup an
    # extended path on Windows, but keep ordinary paths for the build tools.
    parent = tempfile.gettempdir()
    prefix = "\\\\?\\" if os.name == "nt" and not parent.startswith("\\\\") else ""
    with tempfile.TemporaryDirectory(prefix="tidegate-follow-", dir=prefix + parent) as tmp:
        tmp = Path(tmp.removeprefix(prefix))
        archive = tmp / "upstream.tar.gz"
        with archive.open("xb") as stream:
            subprocess.run(["gh", "api", f"{REPO}/tarball/{rev}"], stdout=stream, check=True)
        with tarfile.open(archive) as files:
            root = files.next().name.split("/")[0]
            if not root.endswith("-" + rev[:7]):
                cli.error("Archive revision mismatch")
            # Do not expand historical design exports or unrelated tooling.
            for entry in files:
                parts = entry.name.split("/")
                if len(parts) >= 2 and parts[0] == root and parts[1] not in ("output", ".github"):
                    files.extract(entry, tmp, filter="data")
        src = tmp / root
        actual = (src / "internal/build/VERSION").read_text(encoding="utf-8").strip()
        if actual != tag:
            cli.error(f"Expected {tag}, found {actual}")
        cmd = [sys.executable, str(HERE / "plugin.py"), str(src)]
        if args.check:
            subprocess.run(cmd, check=True)
            return
        frontend = src / "frontend"
        env = dict(os.environ, CI="1", HUSKY="0", NODE_OPTIONS="--max-old-space-size=4096")
        pnpm = shutil.which("pnpm")
        if not pnpm:
            cli.error("pnpm is required to build the original frontend")
        for step in (["install", "--frozen-lockfile"], ["build"]):
            subprocess.run([pnpm, *step], cwd=frontend, env=env, check=True)
        shutil.copytree(frontend / "dist", src / "internal/server/static/dist", dirs_exist_ok=True)
        binary = tmp / "axonhub"
        subprocess.run(cmd + ["--revision", rev, "--output", str(binary)], check=True)
        with tarfile.open(output, "x:gz", compresslevel=5) as out:
            for file, mode in ((binary, 0o755), (HERE / "Dockerfile", 0o644)):
                info = tarfile.TarInfo(file.name)
                info.size, info.mode = file.stat().st_size, mode
                with file.open("rb") as stream:
                    out.addfile(info, stream)
    print(f"Ready: {output}\nUse the matching upstream image at revision {rev} as AXON_BASE.")


if __name__ == "__main__":
    main()
