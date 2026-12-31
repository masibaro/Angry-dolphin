import http.client
import json
import sys
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import coop_server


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

    def test_two_players_exchange_actions_and_snapshots_and_host_can_close(self):
        _, host = self.post("/api/create", {})
        _, guest = self.post("/api/join", {"room": host["room"].lower()})
        self.assertEqual((host["player"], guest["player"]), (1, 2))
        self.assertEqual(self.post("/api/join", {"room": host["room"]})[0], 409)

        guest_data = {"room": guest["room"], "token": guest["token"]}
        host_data = {"room": host["room"], "token": host["token"]}
        action = {"type": "up", "x": 1950, "y": 550}
        self.assertEqual(self.post("/api/sync", {**guest_data, "actions": [action]})[0], 200)
        status, host_sync = self.post("/api/sync", {**host_data, "snapshot": {"stage": 1}})
        self.assertEqual(status, 200)
        self.assertTrue(host_sync["peer"])
        self.assertEqual(host_sync["actions"], [action])
        self.assertEqual(self.post("/api/sync", {**host_data, "snapshot": {"stage": 2}})[1]["actions"], [])
        self.assertEqual(self.post("/api/sync", {**guest_data, "actions": []})[1]["snapshot"]["stage"], 2)
        self.assertEqual(self.post("/api/leave", host_data)[0], 200)
        self.assertEqual(self.post("/api/sync", {**guest_data, "actions": []})[0], 404)

    def test_invalid_tokens_and_actions_are_rejected(self):
        _, host = self.post("/api/create", {})
        self.assertEqual(self.post("/api/sync", {
            "room": host["room"], "token": "wrong", "snapshot": {}
        })[0], 403)
        _, guest = self.post("/api/join", {"room": host["room"]})
        guest_data = {"room": guest["room"], "token": guest["token"]}
        self.assertEqual(self.post("/api/sync", {**guest_data, "actions": [
            {"type": "up", "x": "bad", "y": 2}
        ]})[0], 400)
        self.assertEqual(self.post("/api/sync", {**guest_data, "actions": [
            {"type": "up", "x": float("inf"), "y": 2}
        ]})[0], 400)
        self.assertEqual(self.post("/api/sync", {**host, "snapshot": {}})[1]["actions"], [])

    def test_guest_can_request_next_stage(self):
        _, host = self.post("/api/create", {})
        _, guest = self.post("/api/join", {"room": host["room"]})
        action = {"type": "next", "x": 0, "y": 0, "epoch": 1, "shotId": 2}
        self.assertEqual(self.post("/api/sync", {**guest, "actions": [action]})[0], 200)
        status, result = self.post("/api/sync", {**host, "snapshot": {"stage": 0}})
        self.assertEqual(status, 200)
        self.assertEqual(result["actions"], [action])

    def test_https_reverse_proxy_routes_two_players_and_checks_origin(self):
        headers = {"Host": "game.example:443", "Origin": "https://game.example:443"}
        status, host = self.post("/angry-dolphins-api/create", {}, headers)
        self.assertEqual(status, 200)
        status, guest = self.post("/angry-dolphins-api/join", {"room": host["room"]}, headers)
        self.assertEqual(status, 200)
        guest_data = {"room": guest["room"], "token": guest["token"]}
        host_data = {"room": host["room"], "token": host["token"]}
        action = {"type": "up", "x": 1950, "y": 550}
        self.assertEqual(self.post("/angry-dolphins-api/sync", {**guest_data, "actions": [action]}, headers)[0], 200)
        status, result = self.post("/angry-dolphins-api/sync", {**host_data, "snapshot": {"stage": 1}}, headers)
        self.assertEqual(status, 200)
        self.assertEqual(result["actions"], [action])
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


if __name__ == "__main__":
    unittest.main()
