import json
import os
import re
import urllib.parse
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import music_service

PORT = 8000
RANGE_RE = re.compile(r"bytes=(\d*)-(\d*)")
ROOT_DIR = Path(__file__).resolve().parent


class LocalBeatHandler(SimpleHTTPRequestHandler):
    def _send_json(self, code, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def end_headers(self):
        self.send_header("Accept-Ranges", "bytes")
        if self.path.startswith(("/covers/", "/vendor/")):
            self.send_header("Cache-Control", "public, max-age=86400")
        super().end_headers()

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)

        if parsed.path == "/api/search":
            qs = urllib.parse.parse_qs(parsed.query)
            q = (qs.get("q") or [""])[0].strip()
            source = (qs.get("source") or ["youtube"])[0].strip()
            if not q:
                return self._send_json(400, {"error": "Requête vide"})
            try:
                results = music_service.search_music(q, source=source)
                return self._send_json(200, {"results": results, "source": source})
            except Exception as exc:
                return self._send_json(502, {"error": str(exc)})

        if parsed.path == "/api/file":
            qs = urllib.parse.parse_qs(parsed.query)
            rel = (qs.get("path") or [""])[0]
            target = (ROOT_DIR / rel).resolve()
            allowed = (
                target.is_file()
                and (
                    target.is_relative_to((ROOT_DIR / "musiques").resolve())
                    or target.is_relative_to((ROOT_DIR / "covers").resolve())
                )
            )
            if not allowed:
                return self._send_json(404, {"error": "Fichier introuvable"})
            data = target.read_bytes()
            fname = urllib.parse.quote(target.name)
            self.send_response(200)
            self.send_header("Content-Type", self.guess_type(str(target)))
            self.send_header("Content-Disposition", f"attachment; filename*=UTF-8''{fname}")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            try:
                self.wfile.write(data)
            except (BrokenPipeError, ConnectionResetError):
                pass
            return

        path = self.translate_path(self.path)
        range_header = self.headers.get("Range")

        if not range_header or not os.path.isfile(path):
            try:
                return super().do_GET()
            except (BrokenPipeError, ConnectionResetError):
                return

        file_size = os.path.getsize(path)
        match = RANGE_RE.match(range_header.strip())
        if not match:
            return super().do_GET()

        start_str, end_str = match.groups()
        if start_str == "" and end_str != "":
            start = max(0, file_size - int(end_str))
            end = file_size - 1
        else:
            start = int(start_str) if start_str else 0
            end = int(end_str) if end_str else file_size - 1

        end = min(end, file_size - 1)
        if start >= file_size or start > end:
            self.send_response(416)
            self.send_header("Content-Range", f"bytes */{file_size}")
            self.end_headers()
            return

        length = end - start + 1
        self.send_response(206)
        self.send_header("Content-Type", self.guess_type(path))
        self.send_header("Content-Range", f"bytes {start}-{end}/{file_size}")
        self.send_header("Content-Length", str(length))
        self.end_headers()

        try:
            with open(path, "rb") as f:
                f.seek(start)
                remaining = length
                while remaining > 0:
                    chunk = f.read(min(65536, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path != "/api/download":
            return self._send_json(404, {"error": "Endpoint inconnu"})
        try:
            length = int(self.headers.get("Content-Length") or 0)
            raw = self.rfile.read(length)
            payload = json.loads(raw.decode("utf-8"))
            track = music_service.download_track(payload)
            return self._send_json(200, {"track": track})
        except Exception as exc:
            return self._send_json(500, {"error": str(exc)})

    def log_message(self, format, *args):
        # Keep console output minimal
        pass


if __name__ == "__main__":
    server = ThreadingHTTPServer(("0.0.0.0", PORT), LocalBeatHandler)
    print(f"LocalBeat server running on http://0.0.0.0:{PORT}")
    server.serve_forever()
