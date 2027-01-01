#!/usr/bin/env python3
"""Angry Dolphins cooperative relay; use a TLS reverse proxy for internet access."""

import argparse
import ipaddress
import json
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
MAX_ID = 2**53 - 1
MAX_ACTIONS = 40
rooms = {}
rooms_lock = threading.Lock()


class APIError(Exception):
    def __init__(self, status, message):
        self.status = status
        self.message = message


class ProxyLimits:
    """Per-client request buckets and in-flight cap for the Apache deployment."""

    def __init__(self):
        self.clients = {}
        self.lock = threading.Lock()
        self.next_cleanup = 0

    def enter(self, address, room_request, now):
        rate, burst = (0.2, 6) if room_request else (35, 31)
        with self.lock:
            if now >= self.next_cleanup:
                self.clients = {key: client for key, client in self.clients.items()
                                if client["active"] or now - client["seen"] <= ROOM_TTL}
                self.next_cleanup = now + 30
            if address not in self.clients:
                if len(self.clients) >= 4096:
                    raise APIError(429, "연결이 너무 많습니다. 잠시 후 다시 시도하세요.")
                self.clients[address] = {"active": 0, "seen": now, "buckets": {}}
            client = self.clients[address]
            tokens, last = client["buckets"].get(room_request, (burst, now))
            tokens = min(burst, tokens + max(0, now - last) * rate)
            if tokens < 1 or client["active"] >= 20:
                raise APIError(429, "요청이 너무 많습니다. 잠시 후 다시 시도하세요.")
            client["buckets"][room_request] = (tokens - 1, max(last, now))
            client["seen"] = max(client["seen"], now)
            client["active"] += 1

    def leave(self, address):
        with self.lock:
            self.clients[address]["active"] -= 1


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


def integer(low, high=MAX_ID):
    return lambda value: type(value) is int and low <= value <= high


def number(low, high):
    return lambda value: type(value) in (int, float) and low <= value <= high


def choice(*values):
    return lambda value: value in values


def array_of(check, high, low=0):
    return lambda value: isinstance(value, list) and low <= len(value) <= high and all(map(check, value))


def record(required, optional=None):
    optional = optional or {}
    fields = required.keys() | optional.keys()
    return lambda value: (
        isinstance(value, dict) and value.keys() <= fields and
        all(key in value and check(value[key]) for key, check in required.items()) and
        all(key not in value or check(value[key]) for key, check in optional.items())
    )


# Keep the co-op wire schema in sync with the guest's validators in the HTML.
positive_id = integer(1)
cursor = integer(0)
player = integer(1, 2)
coordinate = number(-10_000, 10_000)
dimension = number(1, 512)
unit = number(0, 1)
elapsed = number(0, 1_000_000_000)
point = record({"x": coordinate, "y": coordinate})
boolean = lambda value: type(value) is bool
editor_id = lambda value: isinstance(value, str) and 0 < len(value) <= 80 and value.isascii() and value.isprintable()
aim = lambda value: value is None or point(value)
trail = array_of(record({"x": coordinate, "y": coordinate, "r": dimension}), 26)
body_fields = {
    "id": positive_id, "x": coordinate, "y": coordinate,
    **dict.fromkeys(("vx", "vy", "va", "angle", "hp"), number(-1_000_000, 1_000_000)),
    "w": number(0, 512), "h": number(0, 512), "r": number(0, 512),
    "mass": number(0, 1_000), "invMass": number(0, 1_000),
    "inertia": number(0, 100_000_000), "invInertia": number(0, 1_000),
    "friction": unit, "restitution": unit, "maxHp": number(1, 1_000_000),
    **dict.fromkeys(("indestructible", "isStatic", "sleeping", "dead", "abilityUsed",
                     "isActiveDolphin", "hasHit"), boolean),
    "sleepTimer": elapsed, "age": elapsed, "hurtTimer": number(-1, 1), "blinkTimer": number(-1, 8),
    "spinBoost": number(0, 1000), "impactFlash": unit,
}


def body(kind, shape, material, *, enemy=choice(None), dolphin=choice(None), extra=None, optional=None):
    validate = record({
        **body_fields, "kind": choice(kind), "shape": choice(shape), "material": material,
        "enemyType": enemy, "dolphinType": dolphin,
        "trail": trail if kind == "dolphin" else array_of(point, 0),
        **(extra or {}),
    }, optional)

    def check(value):
        if not validate(value):
            return False
        if shape == "box":
            if value["w"] < 1 or value["h"] < 1 or value["r"] != 0:
                return False
        elif value["r"] < 1 or value["w"] != 0 or value["h"] != 0:
            return False
        mass, inverse_mass = value["mass"], value["invMass"]
        inertia, inverse_inertia = value["inertia"], value["invInertia"]
        if value["isStatic"]:
            return mass == inverse_mass == inertia == inverse_inertia == 0
        return abs(mass * inverse_mass - 1) < 1e-6 and abs(inertia * inverse_inertia - 1) < 1e-6

    return check


def terrain(value):
    x_bound, y_bound = number(-400, 2015), number(300, 1020)
    return (array_of(lambda p: isinstance(p, list) and len(p) == 2 and x_bound(p[0]) and y_bound(p[1]), 32, 2)(value)
            and value[0][0] == -400 and value[-1][0] == 2015
            and all(right[0] - left[0] >= 1 for left, right in zip(value, value[1:])))


valid_snapshot = record({
    "stage": integer(0, 5), "epoch": positive_id, "phase": choice("coop", "coop-won"),
    "turn": player, "shotId": cursor, "busy": boolean, "levelElapsed": elapsed, "score": cursor,
    "aims": record({"1": aim, "2": aim}), "terrain": terrain,
    "blocks": array_of(body("block", "box", choice("wood", "ice", "stone", "steel", "tnt"),
                            extra={"editorId": editor_id}, optional={"mechanism": choice("reef")}), 40),
    "enemies": array_of(body("enemy", "circle", choice("wood"), enemy=choice("puffer"),
                             extra={"editorId": editor_id, "debrisType": choice("bottle", "can", "bag")}), 20),
    "boulders": array_of(body("boulder", "circle", choice("boulder")), 8),
    "clams": array_of(point, 0),  # No clams in the co-op layouts.
    "flyingDolphins": array_of(body("dolphin", "circle", choice("wood"), dolphin=choice("classic", "turbo"),
                                    extra={"coopPlayer": player}), 1),
    "jellies": array_of(record({
        "kind": choice("jelly"), "x": coordinate, "y": coordinate, "baseX": coordinate, "baseY": coordinate,
        "r": dimension, "nx": number(-1, 1), "ny": number(-1, 1), "power": number(1, 3_000),
        "squash": unit, "phase": number(0, 7), "axis": choice("x", "y"), "range": number(0, 256),
        "editorId": editor_id,
    }), 8),
    "geysers": array_of(record({
        "x": coordinate, "w": dimension, "bottomY": coordinate, "topY": coordinate,
        "height": dimension, "forceY": number(-3_000, 0), "forceX": number(-3_000, 3_000),
    }), 8),
})

valid_action = record({
    "id": positive_id, "type": choice("down", "move", "up", "cancel", "next"),
    "epoch": positive_id, "shotId": cursor, "x": coordinate, "y": coordinate,
})
valid_action_list = array_of(valid_action, MAX_ACTIONS)


def valid_batch(actions):
    return valid_action_list(actions) and all(
        right["id"] == left["id"] + 1 for left, right in zip(actions, actions[1:])
    )


def reset_guest(room, token, now):
    room.update(guest_token=token, guest_seen=now, guestGeneration=room["guestGeneration"] + 1,
                ack=0, actions=[])


def room_for(data):
    raw_code = data.get("room")
    code = raw_code.upper() if isinstance(raw_code, str) and len(raw_code) == 6 else ""
    room = rooms.get(code)
    if not room:
        raise APIError(404, "방이 없거나 호스트 연결이 종료되었습니다.")
    token = data.get("token")
    if not isinstance(token, str) or len(token) != 32 or not token.isascii():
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
        limits = getattr(self.server, "proxy_limits", None)
        client = None
        try:
            path = urlsplit(self.path).path
            if path.startswith("/angry-dolphins-api/"):
                path = "/api/" + path[len("/angry-dolphins-api/"):]
            if limits is not None:
                address = self.headers.get("X-Angry-Client-IP", "")
                if self.client_address[0] != "127.0.0.1" or not address or len(address) > 45 or "%" in address:
                    raise APIError(403, "프록시 연결을 확인할 수 없습니다.")
                try:
                    address = ipaddress.ip_address(address)
                except ValueError:
                    raise APIError(403, "프록시 연결을 확인할 수 없습니다.") from None
                limits.enter(address, path in ("/api/create", "/api/join"), time.monotonic())
                client = address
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
                result = self.handle_api(path, data, now)
            self.send_json(200, result)
        except APIError as error:
            self.send_json(error.status, {"error": error.message})
        except (ValueError, RecursionError):
            self.send_json(400, {"error": "요청 형식이 올바르지 않습니다."})
        finally:
            if client is not None:
                limits.leave(client)

    def handle_api(self, path, data, now):
        if path == "/api/create":
            if len(rooms) >= MAX_ROOMS:
                raise APIError(503, "현재 방이 가득 찼습니다. 잠시 후 다시 시도하세요.")
            code = new_code()
            token = secrets.token_urlsafe(24)
            rooms[code] = {
                "host_token": token, "guest_token": None, "host_seen": now,
                "guest_seen": 0, "host_seq": 0, "snapshot": None,
                "guestGeneration": 0, "ack": 0, "actions": []
            }
            return {"room": code, "token": token, "player": 1}
        if path == "/api/join":
            raw_code = data.get("room")
            code = raw_code.strip().upper() if isinstance(raw_code, str) else ""
            room = rooms.get(code)
            if not room:
                raise APIError(404, "방 코드를 확인해 주세요.")
            if room["guest_token"] and now - room["guest_seen"] <= PEER_TIMEOUT:
                raise APIError(409, "이미 두 명이 참가한 방입니다.")
            token = secrets.token_urlsafe(24)
            reset_guest(room, token, now)
            return {"room": code, "token": token, "player": 2}
        code, room, role = room_for(data)
        if path == "/api/leave":
            if role == "host":
                del rooms[code]
            else:
                reset_guest(room, None, 0)
            return {"ok": True}
        if path != "/api/sync":
            raise APIError(404, "지원하지 않는 요청입니다.")
        if role == "host":
            return self.sync_host(room, data, now)
        actions = data.get("actions")
        if not valid_batch(actions):
            raise APIError(400, "조작 데이터가 올바르지 않습니다.")
        received = room["ack"] + len(room["actions"])
        new_actions = [action for action in actions if action["id"] > received]
        if new_actions and new_actions[0]["id"] != received + 1:
            raise APIError(409, "조작 요청 순서가 올바르지 않습니다.")
        if len(room["actions"]) + len(new_actions) > MAX_ACTIONS:
            raise APIError(429, "호스트 연결이 느립니다. 잠시 후 다시 시도하세요.")
        room["guest_seen"] = now
        room["actions"] = room["actions"] + new_actions
        return {"peer": now - room["host_seen"] <= PEER_TIMEOUT,
                "ack": room["ack"], "snapshot": room["snapshot"]}

    def sync_host(self, room, data, now):
        seq, generation, ack = data.get("seq"), data.get("guestGeneration"), data.get("ack")
        if not positive_id(seq) or not cursor(generation) or not cursor(ack):
            raise APIError(400, "동기화 번호가 올바르지 않습니다.")
        if seq > room["host_seq"]:
            snapshot = data.get("snapshot")
            if not valid_snapshot(snapshot):
                raise APIError(400, "게임 상태가 올바르지 않습니다.")
            previous = room["snapshot"]
            if previous and (snapshot["epoch"] < previous["epoch"] or
                             (snapshot["epoch"] == previous["epoch"] and
                              (snapshot["stage"] != previous["stage"] or snapshot["shotId"] < previous["shotId"]))):
                raise APIError(400, "게임 상태가 이전으로 돌아갈 수 없습니다.")
            # Publish the snapshot and its applied cursor together. A retired guest's
            # acknowledgment must never consume actions belonging to a replacement.
            if generation == room["guestGeneration"]:
                confirmed = ack - room["ack"]
                if not 0 <= confirmed <= len(room["actions"]):
                    raise APIError(400, "조작 확인 번호가 올바르지 않습니다.")
                room["actions"] = room["actions"][confirmed:]
                room["ack"] = ack
            room.update(host_seen=now, host_seq=seq, snapshot=snapshot)
        peer = bool(room["guest_token"]) and now - room["guest_seen"] <= PEER_TIMEOUT
        return {"peer": peer, "guestGeneration": room["guestGeneration"],
                "actions": room["actions"] if peer else []}

    def log_message(self, fmt, *args):
        pass


def main():
    parser = argparse.ArgumentParser(description="Angry Dolphins cooperative server")
    parser.add_argument("--host", default="127.0.0.1", help="bind address (default: localhost only)")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--trusted-proxy-limits", action="store_true",
                        help="limit requests by the client IP set by the trusted localhost Apache proxy")
    args = parser.parse_args()
    if args.trusted_proxy_limits and args.host != "127.0.0.1":
        parser.error("--trusted-proxy-limits requires --host 127.0.0.1")
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    if args.trusted_proxy_limits:
        server.proxy_limits = ProxyLimits()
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
