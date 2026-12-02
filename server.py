import os
import re
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

PORT = 8000
RANGE_RE = re.compile(r"bytes=(\d*)-(\d*)")


class LocalBeatHandler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Accept-Ranges", "bytes")
        if self.path.startswith(("/covers/", "/vendor/")):
            self.send_header("Cache-Control", "public, max-age=86400")
        super().end_headers()

    def do_GET(self):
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

    def log_message(self, format, *args):
        # Keep console output minimal
        pass


if __name__ == "__main__":
    server = ThreadingHTTPServer(("0.0.0.0", PORT), LocalBeatHandler)
    print(f"LocalBeat server running on http://0.0.0.0:{PORT}")
    server.serve_forever()
