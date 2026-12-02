import hashlib
import json
import os
import re
from pathlib import Path
from mutagen import File as MutagenFile

MUSIC_DIR = Path("musiques")
COVERS_DIR = Path("covers")
OUTPUT_FILE = Path("catalogue.json")
AUDIO_EXTS = {".mp3", ".m4a", ".ogg", ".wav", ".flac"}
LRC_PATTERN = re.compile(r"\[(\d+):(\d+(?:\.\d+)?)\](.*)")


def parse_lrc(text):
    lines = []
    for raw in text.splitlines():
        matches = list(LRC_PATTERN.finditer(raw))
        if not matches:
            continue
        lyric = raw[matches[-1].end():].strip()
        for m in matches:
            mins, secs = int(m.group(1)), float(m.group(2))
            lines.append({"time": round(mins * 60 + secs, 2), "text": lyric})
    lines.sort(key=lambda x: x["time"])
    return lines


def find_lyrics(audio_path, raw_audio):
    # 1. Chercher un fichier .lrc à côté (ex: titre.en.lrc ou titre.lrc)
    stem = audio_path.stem
    for candidate in sorted(audio_path.parent.glob("*.lrc")):
        if candidate.stem == stem or candidate.stem.startswith(stem + "."):
            content = candidate.read_text(encoding="utf-8", errors="ignore")
            synced = parse_lrc(content)
            if synced:
                return {"synced": synced, "plain": ""}
            return {"synced": [], "plain": content.strip()}

    # 2. Sinon chercher les paroles intégrées (ID3 USLT ou MP4)
    if raw_audio and raw_audio.tags:
        for key, val in raw_audio.tags.items():
            if key.startswith("USLT"):
                text = getattr(val, "text", str(val))
                synced = parse_lrc(text)
                return {"synced": synced, "plain": "" if synced else text.strip()}
        if "\xa9lyr" in raw_audio.tags:
            text = str(raw_audio.tags["\xa9lyr"][0])
            synced = parse_lrc(text)
            return {"synced": synced, "plain": "" if synced else text.strip()}

    return {"synced": [], "plain": ""}


def extract_cover(raw_audio, track_id):
    if not raw_audio or not raw_audio.tags:
        return None
    img_data, ext = None, ".jpg"

    for key, val in raw_audio.tags.items():
        if key.startswith("APIC"):
            img_data = val.data
            if "png" in val.mime.lower():
                ext = ".png"
            break
    if img_data is None and "covr" in raw_audio.tags:
        cover = raw_audio.tags["covr"][0]
        img_data = bytes(cover)
        if getattr(cover, "imageformat", None) == 14:
            ext = ".png"

    if img_data:
        COVERS_DIR.mkdir(exist_ok=True)
        out = COVERS_DIR / f"{track_id}{ext}"
        out.write_bytes(img_data)
        return out.as_posix()
    return None


def scan():
    tracks = []
    if not MUSIC_DIR.exists():
        print("Dossier musiques/ introuvable.")
        return

    for root, _, files in os.walk(MUSIC_DIR):
        for fname in sorted(files):
            path = Path(root) / fname
            if path.suffix.lower() not in AUDIO_EXTS:
                continue

            rel_audio = path.as_posix()
            track_id = hashlib.md5(rel_audio.encode("utf-8")).hexdigest()[:12]

            easy = MutagenFile(path, easy=True)
            raw = MutagenFile(path)

            def get_tag(name, default=""):
                if easy and name in easy and easy[name]:
                    return str(easy[name][0]).strip()
                return default

            fallback_artist = "Artiste inconnu"
            fallback_title = path.stem
            if " - " in path.stem:
                parts = path.stem.split(" - ", 1)
                if parts[0].lower() != "na":
                    fallback_artist = parts[0].strip()
                fallback_title = parts[1].strip()

            duration = int(raw.info.length) if raw and raw.info else 0
            cover = extract_cover(raw, track_id)
            lyrics = find_lyrics(path, raw)

            tracks.append({
                "id": track_id,
                "title": get_tag("title", fallback_title),
                "artist": get_tag("artist", fallback_artist),
                "album": get_tag("album", ""),
                "genre": get_tag("genre", ""),
                "duration": duration,
                "audio": rel_audio,
                "cover": cover,
                "lyricsSynced": lyrics["synced"],
                "lyricsPlain": lyrics["plain"],
            })

    OUTPUT_FILE.write_text(
        json.dumps(tracks, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(f"{len(tracks)} morceaux indexés dans {OUTPUT_FILE}.")


if __name__ == "__main__":
    scan()
