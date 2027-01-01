import copy
import http.client
import json
import sys
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import coop_server


def snapshot(stage=0, epoch=1, shot=0):
    return {
        "stage": stage, "epoch": epoch, "phase": "coop", "turn": 2, "shotId": shot, "busy": False,
        "levelElapsed": 1, "score": 0, "aims": {"1": None, "2": None},
        "terrain": [[-400, 650], [900, 570], [2015, 650]],
        "blocks": [], "enemies": [], "boulders": [], "jellies": [], "clams": [], "flyingDolphins": [],
        "geysers": [{"x": 920, "w": 65, "bottomY": 650, "topY": 390, "height": 260, "forceY": -850, "forceX": 45}],
    }


def action(action_id=1, kind="up", **overrides):
    return {"id": action_id, "type": kind, "x": 1950, "y": 550, "epoch": 1, "shotId": 0, **overrides}


class CoopServerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = coop_server.ThreadingHTTPServer(("127.0.0.1", 0), coop_server.Handler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join()

    def setUp(self):
        with coop_server.rooms_lock:
            coop_server.rooms.clear()

    def post(self, path, data, headers=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=3)
        request_headers = {"Content-Type": "application/json"}
        request_headers.update(headers or {})
        connection.request("POST", path, json.dumps(data), request_headers)
        response = connection.getresponse()
        result = response.status, json.loads(response.read())
        connection.close()
        return result

    def host_sync(self, host, seq, *, state=None, generation=0, ack=0, prefix="/api", headers=None):
        return self.post(f"{prefix}/sync", {
            **host, "seq": seq, "guestGeneration": generation, "ack": ack,
            "snapshot": snapshot() if state is None else state,
        }, headers)

    def test_two_players_exchange_actions_and_snapshots_and_host_can_close(self):
        _, host = self.post("/api/create", {})
        _, guest = self.post("/api/join", {"room": host["room"].lower()})
        self.assertEqual((host["player"], guest["player"]), (1, 2))
        self.assertEqual(self.post("/api/join", {"room": host["room"]})[0], 409)

        guest_data = {"room": guest["room"], "token": guest["token"]}
        host_data = {"room": host["room"], "token": host["token"]}
        release = action()
        self.assertEqual(self.post("/api/sync", {**guest_data, "actions": [release]})[0], 200)
        status, host_sync = self.host_sync(host_data, 1)
        self.assertEqual(status, 200)
        self.assertTrue(host_sync["peer"])
        self.assertEqual(host_sync["actions"], [release])
        self.assertEqual(self.host_sync(host_data, 2, generation=host_sync["guestGeneration"], ack=1,
                                        state=snapshot(stage=2, epoch=2))[1]["actions"], [])
        guest_sync = self.post("/api/sync", {**guest_data, "actions": []})[1]
        self.assertEqual((guest_sync["ack"], guest_sync["snapshot"]["stage"]), (1, 2))
        self.assertEqual(self.post("/api/leave", host_data)[0], 200)
        self.assertEqual(self.post("/api/sync", {**guest_data, "actions": []})[0], 404)

    def test_lost_replies_and_reordered_host_posts_keep_latest_snapshot_and_ack(self):
        _, host = self.post("/api/create", {})
        _, guest = self.post("/api/join", {"room": host["room"]})
        controls = [action(1, "down"), action(2)]
        publish = lambda seq, **kwargs: self.host_sync(host, seq, **kwargs)
        submit = lambda actions: self.post("/api/sync", {**guest, "actions": actions})
        self.assertEqual(submit(controls)[1]["ack"], 0)

        # The first delivery is not acknowledged by the host; both sides can retry.
        generation = publish(1)[1]["guestGeneration"]
        self.assertEqual(submit(controls)[1]["ack"], 0)
        self.assertEqual(publish(1)[1]["actions"], controls)
        self.assertEqual(publish(2, generation=generation, ack=1)[1]["actions"], [controls[1]])
        self.assertEqual(submit(controls)[1]["ack"], 1)

        newest = snapshot(stage=1, epoch=2)
        self.assertEqual(publish(4, generation=generation, ack=2, state=newest)[1]["actions"], [])
        self.assertEqual(publish(3, generation=generation, ack=1)[1]["actions"], [])
        self.assertEqual(publish(4, generation=generation, ack=2, state=newest)[1]["actions"], [])
        reply = submit(controls)[1]
        self.assertEqual((reply["ack"], reply["snapshot"]), (2, newest))

    def test_guest_replacement_has_its_own_queue_and_ack(self):
        _, host = self.post("/api/create", {})
        _, old_guest = self.post("/api/join", {"room": host["room"]})
        self.assertEqual(self.post("/api/sync", {**old_guest, "actions": [action()]})[0], 200)
        old_generation = self.host_sync(host, 1)[1]["guestGeneration"]
        with coop_server.rooms_lock:
            coop_server.rooms[host["room"]]["guest_seen"] -= coop_server.PEER_TIMEOUT + 1
        _, guest = self.post("/api/join", {"room": host["room"]})
        self.assertEqual(self.post("/api/sync", {**old_guest, "actions": [action()]})[0], 403)
        new_action = action(kind="down")
        self.assertEqual(self.post("/api/sync", {**guest, "actions": [new_action]})[1]["ack"], 0)

        status, delivery = self.host_sync(host, 2, generation=old_generation, ack=1)
        self.assertEqual(status, 200)
        self.assertGreater(delivery["guestGeneration"], old_generation)
        self.assertEqual(delivery["actions"], [new_action])
        self.assertEqual(self.host_sync(host, 3, generation=delivery["guestGeneration"],
                                        ack=1)[1]["actions"], [])
        self.assertEqual(self.post("/api/sync", {**guest, "actions": []})[1]["ack"], 1)

    def test_action_gaps_and_window_overflow_do_not_change_the_queue(self):
        _, host = self.post("/api/create", {})
        _, guest = self.post("/api/join", {"room": host["room"]})
        submit = lambda actions: self.post("/api/sync", {**guest, "actions": actions})
        self.assertEqual(submit([action(2)])[0], 409)
        controls = [action(n) for n in range(1, coop_server.MAX_ACTIONS + 1)]
        self.assertEqual(submit(controls)[0], 200)
        self.assertEqual(submit(controls)[0], 200)
        self.assertEqual(submit([action(coop_server.MAX_ACTIONS + 1)])[0], 429)
        self.assertEqual(self.host_sync(host, 1)[1]["actions"], controls)

    def test_invalid_tokens_and_actions_are_rejected(self):
        _, host = self.post("/api/create", {})
        self.assertEqual(self.post("/api/sync", {
            "room": host["room"], "token": "wrong", "snapshot": {}
        })[0], 403)
        _, guest = self.post("/api/join", {"room": host["room"]})
        guest_data = {"room": guest["room"], "token": guest["token"]}
        for invalid in (action(x="bad"), action(x=float("inf")), action(x=10001),
                        action(shotId=True), action(epoch=0), action(coop=1)):
            with self.subTest(invalid=invalid):
                self.assertEqual(self.post("/api/sync", {**guest_data, "actions": [invalid]})[0], 400)
        self.assertEqual(self.host_sync(host, 1)[1]["actions"], [])

    def test_invalid_nested_snapshots_are_not_published(self):
        _, host = self.post("/api/create", {})
        _, guest = self.post("/api/join", {"room": host["room"]})
        accepted = snapshot()
        self.assertEqual(self.host_sync(host, 1, state=accepted)[0], 200)
        bad_values = [
            ("terrain", [[-400, 650], [900, 570], [900, 610], [2015, 650]]),
            ("aims", {"1": None, "2": {"x": 1}}),
            ("geysers", [dict(accepted["geysers"][0], w=-1)]),
            ("geysers", accepted["geysers"] * 9),
            ("flyingDolphins", [None]),
        ]
        for key, value in bad_values:
            with self.subTest(key=key, value=value):
                invalid = copy.deepcopy(accepted)
                invalid[key] = value
                self.assertEqual(self.host_sync(host, 2, state=invalid)[0], 400)
        self.assertEqual(self.post("/api/sync", {**guest, "actions": []})[1]["snapshot"], accepted)

    def test_expired_room_returns_not_found(self):
        _, host = self.post("/api/create", {})
        _, guest = self.post("/api/join", {"room": host["room"]})
        with coop_server.rooms_lock:
            coop_server.rooms[host["room"]]["host_seen"] = time.monotonic() - coop_server.ROOM_TTL - 1
        self.assertEqual(self.post("/api/sync", {**guest, "actions": []})[0], 404)

    def test_guest_can_request_next_stage(self):
        _, host = self.post("/api/create", {})
        _, guest = self.post("/api/join", {"room": host["room"]})
        advance = action(kind="next", x=0, y=0, shotId=2)
        self.assertEqual(self.post("/api/sync", {**guest, "actions": [advance]})[0], 200)
        status, result = self.host_sync(host, 1, state=snapshot(shot=2))
        self.assertEqual(status, 200)
        self.assertEqual(result["actions"], [advance])

    def test_https_reverse_proxy_routes_two_players_and_checks_origin(self):
        headers = {"Host": "game.example:443", "Origin": "https://game.example:443"}
        status, host = self.post("/angry-dolphins-api/create", {}, headers)
        self.assertEqual(status, 200)
        status, guest = self.post("/angry-dolphins-api/join", {"room": host["room"]}, headers)
        self.assertEqual(status, 200)
        guest_data = {"room": guest["room"], "token": guest["token"]}
        host_data = {"room": host["room"], "token": host["token"]}
        release = action()
        self.assertEqual(self.post("/angry-dolphins-api/sync", {**guest_data, "actions": [release]}, headers)[0], 200)
        status, result = self.host_sync(host_data, 1, prefix="/angry-dolphins-api", headers=headers)
        self.assertEqual(status, 200)
        self.assertEqual(result["actions"], [release])
        self.assertEqual(self.post("/angry-dolphins-api/create", {}, {
            "Host": "game.example", "Origin": "https://other.example"
        })[0], 403)
        self.assertEqual(self.post("/angry-dolphins-api/create", {}, {
            "Host": "game.example", "Origin": "http://game.example", "X-Forwarded-Proto": "https"
        })[0], 403)
        self.assertEqual(self.post("/angry-dolphins-api/create", {}, {
            "Content-Type": "text/plain", "Origin": "https://other.example"
        })[0], 415)

    def test_room_capacity_is_bounded(self):
        with patch.object(coop_server, "MAX_ROOMS", 1):
            self.assertEqual(self.post("/angry-dolphins-api/create", {})[0], 200)
            self.assertEqual(self.post("/angry-dolphins-api/create", {})[0], 503)

    def test_apache_limits_separate_room_creation_from_two_short_polling_clients(self):
        limits = coop_server.ProxyLimits()
        with patch.object(self.server, "proxy_limits", limits, create=True):
            prefix = "/angry-dolphins-api"
            self.assertEqual(self.post(prefix + "/create", {})[0], 403)
            prototype = {"X-Angry-Client-IP": "192.0.2.1"}
            with patch.object(coop_server.time, "monotonic", return_value=10):
                _, host = self.post(prefix + "/create", {}, prototype)
                _, guest = self.post(prefix + "/join", {"room": host["room"]}, prototype)
                for _ in range(4):
                    self.assertEqual(self.post(prefix + "/create", {}, prototype)[0], 200)
                self.assertEqual(self.post(prefix + "/create", {}, prototype)[0], 429)
                self.assertEqual(self.post(prefix + "/create", {}, {"X-Angry-Client-IP": "192.0.2.2"})[0], 200)
            for step in range(50):
                with patch.object(coop_server.time, "monotonic", return_value=10 + step / 10):
                    self.assertEqual(self.host_sync(host, step + 1, prefix=prefix, headers=prototype)[0], 200)
                    self.assertEqual(self.post(prefix + "/sync", {**guest, "actions": []}, prototype)[0], 200)


if __name__ == "__main__":
    unittest.main()
