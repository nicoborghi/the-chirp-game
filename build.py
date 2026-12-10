"""Package the static files and version the offline cache."""

from hashlib import sha256
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DIST = ROOT / "dist"
ASSETS = (
    "index.html",
    "style.css",
    "app.mjs",
    "signal.mjs",
    "capture.mjs",
    "plot.mjs",
    "i18n.mjs",
    "voices.mjs",
    "icon.svg",
    "fonts/audiowide-latin.woff2",
    "fonts/jetbrains-mono-latin.woff2",
    "fonts/OFL-Audiowide.txt",
    "fonts/OFL-JetBrainsMono.txt",
)


def build():
    DIST.mkdir(exist_ok=True)
    digest = sha256()
    for name in ASSETS:
        contents = (ROOT / name).read_bytes()
        digest.update(name.encode())
        digest.update(contents)
        (DIST / name).parent.mkdir(parents=True, exist_ok=True)
        (DIST / name).write_bytes(contents)
    worker = (ROOT / "sw.js").read_text(encoding="utf-8")
    digest.update(worker.encode())
    (DIST / "sw.js").write_text(
        worker.replace("__CHIRP_BUILD__", digest.hexdigest()[:16]), encoding="utf-8"
    )


if __name__ == "__main__":
    build()
