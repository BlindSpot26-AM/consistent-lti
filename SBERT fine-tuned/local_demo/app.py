"""Standalone, local-only browser demo for the saved v2 writing model."""

import json
import os
import secrets
import sys
import threading
import webbrowser
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

if not getattr(sys, "frozen", False):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from inference_v2 import MODEL_PATH, author_match_probability


MAX_TEXT_LENGTH = 16_000
MAX_HISTORY = 10
MAX_REQUEST_BYTES = 180_000
PAGE = (Path(__file__).resolve().parent / "index.html").read_text(encoding="utf-8")
TOKEN = secrets.token_urlsafe(32)


def interpretation(probability):
    if probability >= 0.9:
        return "Very likely to match the past writing samples"
    if probability >= 0.7:
        return "Likely to match the past writing samples"
    if probability <= 0.1:
        return "Very unlikely to match the past writing samples"
    if probability <= 0.3:
        return "Unlikely to match the past writing samples"
    return "Inconclusive match to the past writing samples"


def validate_text(value, label):
    if not isinstance(value, str) or len(value) > MAX_TEXT_LENGTH:
        raise ValueError(f"{label} must be text of at most 16,000 characters.")
    if len(value.split()) < 80:
        raise ValueError(f"{label} needs at least 80 words.")
    return value


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        # Never log essay text or request bodies.
        pass

    def respond(self, status, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path != "/":
            self.respond(404, {"error": "Page not found"})
            return
        body = PAGE.replace("__DEMO_TOKEN__", TOKEN).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Security-Policy", "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'none'")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        if self.path != "/api/compare" or self.headers.get("X-Demo-Token") != TOKEN:
            self.respond(403, {"error": "Request denied"})
            return
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if size < 1 or size > MAX_REQUEST_BYTES:
                raise ValueError("Request is too large.")
            payload = json.loads(self.rfile.read(size))
            if not isinstance(payload, dict):
                raise ValueError("Invalid input.")
            history = payload.get("history")
            if not isinstance(history, list) or not 1 <= len(history) <= MAX_HISTORY:
                raise ValueError("Add 1 to 10 past writing samples.")
            history = [validate_text(value, f"Past sample {index + 1}") for index, value in enumerate(history)]
            current = validate_text(payload.get("current"), "New sample")
            probability = author_match_probability(current, history, same_author_prior=0.5)
            self.respond(200, {
                "probability": round(probability * 100, 1),
                "interpretation": interpretation(probability),
                "compared_samples": len(history),
            })
        except (ValueError, TypeError, json.JSONDecodeError) as error:
            self.respond(422, {"error": str(error)})
        except Exception:
            self.respond(500, {"error": "Model inference failed. See the local app window for details."})


def main():
    if not (MODEL_PATH / "model.safetensors").is_file():
        raise SystemExit("The v2 model files are missing from this download.")
    server = HTTPServer(("127.0.0.1", 0), Handler)
    url = f"http://127.0.0.1:{server.server_port}/"
    print(f"Writing Fingerprint local demo: {url}", flush=True)
    print("All text stays on this Mac. Close this window or press Control-C to stop.", flush=True)
    if os.environ.get("WF_NO_BROWSER") != "1":
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
