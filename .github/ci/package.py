"""Create an installable HEAD archive and check it with AstrBot's real installer."""

import hashlib
import os
import shutil
import subprocess
import sys
import tempfile
from contextlib import chdir
from pathlib import Path
from zipfile import ZipFile

import yaml
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
PLUGIN = "astrbot_plugin_bilingual_tts"


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT)


def build(output: Path):
    commit = git("rev-parse", "HEAD").decode().strip()
    if git("status", "--porcelain", "--untracked-files=no"):
        raise SystemExit("Commit tracked changes before building the HEAD archive.")
    output.mkdir(parents=True, exist_ok=False)
    archive = output / f"tts-refactor-{commit[:7]}.zip"
    git("archive", "--format=zip", f"--prefix={PLUGIN}/", f"--output={archive}",
        commit, "--", ".", ":(exclude).github")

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
        content = (ROOT / name).read_bytes()
        if name == "views/settings/components.js":
            # .gitattributes expands only the documentation revision in this file.
            content = content.replace(b"$Format:%H$", commit.encode(), 1)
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
