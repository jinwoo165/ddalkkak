#!/usr/bin/env python3
"""Build /goyo/ outside Ddalkkak's /ddalkkak/ install scope.

Source stays in this repository. Licensed audio stays at its existing URLs so
same-origin CacheStorage and localStorage survive the installation move without
duplicating 169 MB. The new repository hosts this small application shell only.
"""
import argparse
import json
from pathlib import Path
import shutil

SOURCE = Path(__file__).resolve().parents[1] / "docs" / "goyo"
APP_URL = "https://jinwoo165.github.io/goyo/"
AUDIO_URL = "https://jinwoo165.github.io/ddalkkak/goyo/"
AUDIO_CACHE = "goyo-%2Fddalkkak%2Fgoyo%2F-audio-v1"
FILES = [
    "index.html", "style.css", "app.js", "player.js", "offline.js", "sw.js",
    "manifest.webmanifest", "tracks.json", "credits.html",
    "icons/icon.svg", "icons/icon-192.png", "icons/icon-512.png",
    "assets/audio-credits.md", "assets/licenses/CC-BY-4.0.txt",
    "assets/licenses/CC-BY-3.0.txt", "assets/licenses/CC-BY-2.5.txt",
]


def replace_once(path, old, new):
    content = path.read_text()
    if content.count(old) != 1:
        raise ValueError(f"Expected exactly one deployment marker in {path.name}: {old}")
    path.write_text(content.replace(old, new))


def build(destination):
    destination = destination.resolve()
    if destination == SOURCE or SOURCE in destination.parents or destination in SOURCE.parents:
        raise ValueError("Build output must be separate from the source application")
    if destination.exists() and any(destination.iterdir()):
        raise ValueError("Build output must be empty; existing files are never removed")
    for relative in FILES:
        output = destination / relative
        output.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(SOURCE / relative, output)
    manifest_path = destination / "manifest.webmanifest"
    manifest = json.loads(manifest_path.read_text())
    manifest["id"] = "/goyo/"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")
    tracks_path = destination / "tracks.json"
    tracks = json.loads(tracks_path.read_text())
    if len(tracks) < 50:
        raise ValueError("Incomplete catalogue")
    for track in tracks:
        if not track["src"].startswith("assets/audio-v2/") or ".." in track["src"]:
            raise ValueError(f"Unexpected source URL for {track['id']}")
        track["src"] = AUDIO_URL + track["src"]
    tracks_path.write_text(json.dumps(tracks, ensure_ascii=False, indent=2) + "\n")
    replace_once(destination / "app.js", "store=new OfflineStore(tracks);",
                 f"store=new OfflineStore(tracks,{{cacheName:'{AUDIO_CACHE}'}});")
    replace_once(destination / "sw.js", "const AUDIO_SCOPE = SCOPE;",
                 f"const AUDIO_SCOPE = new URL('{AUDIO_URL}');")
    replace_once(destination / "index.html", '<span class="version">고요 2.0</span>',
                 '<span class="version">고요 2.0.2</span>')
    credits = destination / "credits.html"
    credits.write_text(credits.read_text().replace('href="assets/audio-v2/',
                                                 f'href="{AUDIO_URL}assets/audio-v2/'))
    (destination / ".nojekyll").write_text("")
    return {"app_url": APP_URL, "audio_url": AUDIO_URL,
            "tracks": len(tracks), "audio_cache": AUDIO_CACHE, "output": str(destination)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    print(json.dumps(build(args.output), ensure_ascii=False))
