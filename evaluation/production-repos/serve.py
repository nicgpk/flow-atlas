"""Serve the prepared release fixtures on loopback with a configurable connection queue."""
import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Security-Policy",
                         "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; "
                         "style-src 'self' 'unsafe-inline'; connect-src 'self' data: blob:; "
                         "frame-src 'self' blob: data:; object-src 'self' blob: data:")
        super().end_headers()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sites", type=Path)
    parser.add_argument("--queue", type=int, default=128)
    parser.add_argument("--port", type=int, default=8000)
    args = parser.parse_args()
    if not args.sites.is_dir() or args.queue < 1:
        parser.error("Provide the existing sites directory and a positive queue size")

    class FixtureServer(ThreadingHTTPServer):
        request_queue_size = args.queue

    with FixtureServer(("127.0.0.1", args.port), partial(Handler, directory=args.sites)) as server:
        print(f"Serving {args.sites} on http://127.0.0.1:{server.server_port}/ with queue {args.queue}", flush=True)
        server.serve_forever()
