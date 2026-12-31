#!/usr/bin/env python3
"""Angry Dolphins cooperative relay; use a TLS reverse proxy for internet access."""

import argparse
import json
import math
import secrets
import string
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit


HTML_FILE = Path(__file__).with_name("angry_dolphins.html")
MAX_BODY = 256_000
MAX_ROOMS = 200
ROOM_TTL = 120
PEER_TIMEOUT = 8
rooms = {}
rooms_lock = threading.Lock()


class APIError(Exception):
    def __init__(self, status, message):
        self.status = status
        self.message = message


def new_code():
    alphabet = string.ascii_uppercase + string.digits
    while True:
        code = "".join(secrets.choice(alphabet) for _ in range(6))
        if code not in rooms:
            return code


def clean_rooms(now):
    for code, room in list(rooms.items()):
        if now - room["host_seen"] > ROOM_TTL:
            del rooms[code]


def reject_nonfinite(value):
    raise ValueError(f"Invalid JSON number: {value}")


def room_for(data):
    code = str(data.get("room", "")).upper()
    room = rooms.get(code)
    if not room:
        raise APIError(404, "방이 없거나 호스트 연결이 종료되었습니다.")
    token = data.get("token")
    if not isinstance(token, str) or not token.isascii():
        raise APIError(403, "방 참가 정보를 확인할 수 없습니다.")
    if secrets.compare_digest(token, room["host_token"]):
        return code, room, "host"
    if room["guest_token"] and secrets.compare_digest(token, room["guest_token"]):
        return code, room, "guest"
    raise APIError(403, "방 참가 정보가 올바르지 않습니다.")


class Handler(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(15)

    def send_json(self, status, data):
        payload = json.dumps(data, ensure_ascii=False, allow_nan=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self):
        if urlsplit(self.path).path not in ("/", "/angry_dolphins.html"):
            self.send_error(404)
            return
        payload = HTML_FILE.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(payload)

    def do_POST(self):
        try:
            if self.headers.get_content_type() != "application/json":
                raise APIError(415, "JSON 요청만 허용됩니다.")
            origin = self.headers.get("Origin")
            if origin:
                parsed = urlsplit(origin)
                forwarded_proto = self.headers.get("X-Forwarded-Proto")
                if (parsed.scheme not in ("http", "https") or
                        (forwarded_proto and parsed.scheme != forwarded_proto) or
                        parsed.netloc.lower() != self.headers.get("Host", "").lower() or
                        parsed.path or parsed.query or parsed.fragment):
                    raise APIError(403, "게임을 연 주소에서만 요청할 수 있습니다.")
            if self.headers.get("Transfer-Encoding"):
                raise APIError(400, "요청 형식이 올바르지 않습니다.")
            length = int(self.headers.get("Content-Length", "0"))
            if length <= 0 or length > MAX_BODY:
                raise APIError(413, "요청 크기가 올바르지 않습니다.")
            data = json.loads(self.rfile.read(length), parse_constant=reject_nonfinite)
            if not isinstance(data, dict):
                raise APIError(400, "요청 형식이 올바르지 않습니다.")
            with rooms_lock:
                now = time.monotonic()
                clean_rooms(now)
                path = urlsplit(self.path).path
                if path.startswith("/angry-dolphins-api/"):
                    path = "/api/" + path[len("/angry-dolphins-api/"):]
                result = self.handle_api(path, data, now)
            self.send_json(200, result)
        except APIError as error:
            self.send_json(error.status, {"error": error.message})
        except (ValueError, json.JSONDecodeError):
            self.send_json(400, {"error": "요청 형식이 올바르지 않습니다."})

    def handle_api(self, path, data, now):
        if path == "/api/create":
            if len(rooms) >= MAX_ROOMS:
                raise APIError(503, "현재 방이 가득 찼습니다. 잠시 후 다시 시도하세요.")
            code = new_code()
            token = secrets.token_urlsafe(24)
            rooms[code] = {
                "host_token": token, "guest_token": None, "host_seen": now,
                "guest_seen": 0, "snapshot": None, "actions": []
            }
            return {"room": code, "token": token, "player": 1}
        if path == "/api/join":
            code = str(data.get("room", "")).strip().upper()
            room = rooms.get(code)
            if not room:
                raise APIError(404, "방 코드를 확인해 주세요.")
            if room["guest_token"] and now - room["guest_seen"] <= PEER_TIMEOUT:
                raise APIError(409, "이미 두 명이 참가한 방입니다.")
            token = secrets.token_urlsafe(24)
            room["guest_token"] = token
            room["guest_seen"] = now
            room["actions"] = []
            return {"room": code, "token": token, "player": 2}
        code, room, role = room_for(data)
        if path == "/api/leave":
            if role == "host":
                del rooms[code]
            else:
                room["guest_token"] = None
                room["guest_seen"] = 0
                room["actions"] = []
            return {"ok": True}
        if path != "/api/sync":
            raise APIError(404, "지원하지 않는 요청입니다.")
        if role == "host":
            snapshot = data.get("snapshot")
            if not isinstance(snapshot, dict):
                raise APIError(400, "게임 상태가 올바르지 않습니다.")
            room["host_seen"] = now
            room["snapshot"] = snapshot
            actions = room["actions"]
            room["actions"] = []
            return {"peer": bool(room["guest_token"]) and now - room["guest_seen"] <= PEER_TIMEOUT,
                    "actions": actions}
        actions = data.get("actions", [])
        if not isinstance(actions, list) or len(actions) > 40:
            raise APIError(400, "조작 요청이 너무 많습니다.")
        if len(room["actions"]) + len(actions) > 200:
            raise APIError(429, "호스트 연결이 느립니다. 잠시 후 다시 시도하세요.")
        for action in actions:
            if (not isinstance(action, dict) or action.get("type") not in ("down", "move", "up", "cancel", "next")
                    or not isinstance(action.get("x"), (int, float))
                    or not isinstance(action.get("y"), (int, float))
                    or not math.isfinite(action["x"]) or not math.isfinite(action["y"])):
                raise APIError(400, "조작 데이터가 올바르지 않습니다.")
        room["guest_seen"] = now
        room["actions"].extend(actions)
        return {"peer": now - room["host_seen"] <= PEER_TIMEOUT, "snapshot": room["snapshot"]}

    def log_message(self, fmt, *args):
        pass


def main():
    parser = argparse.ArgumentParser(description="Angry Dolphins cooperative server")
    parser.add_argument("--host", default="127.0.0.1", help="bind address (default: localhost only)")
    parser.add_argument("--port", type=int, default=8000)
    args = parser.parse_args()
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"서버 실행 중: http://{args.host}:{args.port}/", flush=True)
    print("외부 접속은 HTTPS 역방향 프록시로 연결하세요. 상세 설정은 README.md를 참고하세요.", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n서버 종료")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
