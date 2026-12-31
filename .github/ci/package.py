"""Create an installable HEAD archive and check it with AstrBot's real installer."""

import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
from contextlib import chdir
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

import yaml
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
PLUGIN = "astrbot_plugin_bilingual_tts"
GUIDE = "views/settings/guide-source.js"


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT)


def package_sources(archive: Path, commit: str) -> bytes:
    # A local commit can be absent from GitHub, even in a clone of the official repository.
    official = (
        os.environ.get("GITHUB_ACTIONS") == "true"
        and os.environ.get("GITHUB_REPOSITORY") == f"doubleyr/{PLUGIN}"
        and os.environ.get("GITHUB_SHA") == commit
    )
    paths = [".", ":(exclude).github"]
    if not official:
        paths.append(f":(exclude){GUIDE}")
    git("archive", "--format=zip", f"--prefix={PLUGIN}/", f"--output={archive}", commit, "--", *paths)
    if official:
        return (ROOT / GUIDE).read_bytes().replace(b"$Format:%H$", commit.encode(), 1)

    with ZipFile(archive, "a") as package:
        docs = {
            "readme": package.read(f"{PLUGIN}/README.md").decode("utf-8"),
            "worker": package.read(f"{PLUGIN}/docs/tts-worker.mjs").decode("utf-8"),
        }
        source = f"export default {json.dumps(docs)};\n".encode()
        package.writestr(f"{PLUGIN}/{GUIDE}", source, compress_type=ZIP_DEFLATED)
    return source


def build(output: Path):
    commit = git("rev-parse", "HEAD").decode().strip()
    if git("status", "--porcelain", "--untracked-files=no"):
        raise SystemExit("Commit tracked changes before building the HEAD archive.")
    output.mkdir(parents=True, exist_ok=False)
    archive = output / f"tts-refactor-{commit[:7]}.zip"
    guide_source = package_sources(archive, commit)

    with ZipFile(archive) as package:
        if package.comment != commit.encode() or package.testzip() is not None:
            raise SystemExit("Archive failed the Git revision or CRC check.")
        if any(not name.startswith(f"{PLUGIN}/") for name in package.namelist()):
            raise SystemExit("Expected a single plugin directory.")

    # Installation consumes the ZIP. Use a copy and keep bot data outside the checkout.
    plugin = output / PLUGIN
    with tempfile.TemporaryDirectory() as temp, chdir(temp):
        os.environ["ASTRBOT_ROOT"] = temp
        os.environ["ASTRBOT_DISABLE_METRICS"] = "1"
        from astrbot.core.star.updater import _PluginUpdater

        staged = shutil.copyfile(archive, Path(temp) / "input.zip")
        _PluginUpdater()._extract_plugin_archive(str(staged), str(plugin))

    tracked = git("ls-tree", "-rz", "--name-only", commit).decode().split("\0")
    expected = {name for name in tracked if name and not name.startswith(".github/")}
    installed = {p.relative_to(plugin).as_posix() for p in plugin.rglob("*") if p.is_file()}
    if installed != expected:
        raise SystemExit(f"Unexpected file list: {sorted(installed ^ expected)}")
    for name in sorted(expected):
        content = guide_source if name == GUIDE else (ROOT / name).read_bytes()
        if (plugin / name).read_bytes() != content:
            raise SystemExit(f"Installed file differs from checkout: {name}")

    required = {".gitignore", "LICENSE", "main.py", "views/settings/index.html", "_conf_schema.json"}
    if not required <= installed:
        raise SystemExit(f"Missing plugin files: {sorted(required - installed)}")
    metadata = yaml.safe_load((plugin / "metadata.yaml").read_text(encoding="utf-8"))
    if metadata["name"] != PLUGIN:
        raise SystemExit("Wrong plugin identifier.")
    with Image.open(plugin / "logo.png") as logo:
        if logo.size != (256, 256):
            raise SystemExit("Expected a 256 x 256 plugin logo.")
        logo.verify()
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    (output / "SHA256SUMS").write_text(f"{digest}  {archive.name}\n", encoding="ascii")
    print(f"{commit}: installed and verified {len(installed)} files from {archive.name}")


if __name__ == "__main__":
    build(Path(sys.argv[1]).resolve())
