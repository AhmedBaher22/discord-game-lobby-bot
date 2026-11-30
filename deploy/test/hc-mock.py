"""A stand-in for Healthchecks.io: records every ping as "METHOD path body" in /srv/hc.log."""

from http.server import BaseHTTPRequestHandler, HTTPServer


class Ping(BaseHTTPRequestHandler):
    def _record(self) -> None:
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length).decode("utf-8", "replace") if length else ""
        with open("/srv/hc.log", "a", encoding="utf-8") as log:
            log.write(f"{self.command} {self.path} {body}\n")
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"OK")

    do_GET = do_POST = do_HEAD = _record

    def log_message(self, *args) -> None:
        pass


HTTPServer(("127.0.0.1", 8099), Ping).serve_forever()
