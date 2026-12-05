"""From harness-lab: python3 path/to/compare.py > samples.jsonl"""
import http.client
import json
from pathlib import Path
import socket
import subprocess
import urllib.parse
import uuid
import time

probe = Path(__file__).with_name("probe.mjs")
server = subprocess.Popen(["node", "--import", "tsx", probe], stdout=subprocess.PIPE, text=True)
try:
    port = urllib.parse.urlparse(server.stdout.readline().strip()).port
    assert port

    def call(method, path, body=None):
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=20)
        headers = {"Content-Type": "application/json"} if body is not None else {}
        conn.request(method, path, json.dumps(body) if body is not None else None, headers)
        response = conn.getresponse()
        data = response.read()
        conn.close()
        assert response.status in (200, 201, 202), (response.status, data)
        return json.loads(data), len(data)

    def run(name, chunks, gap, pause=0, sid=None):
        if sid is None:
            sid = call("POST", "/api/sessions")[0]["id"]
        base = "/api/sessions/" + sid
        receipt, ack_bytes = call("POST", base + "/submissions", {
            "submissionId": str(uuid.uuid4()), "text": f"ab-{chunks}-{gap}"})
        path = base + "/requests/" + receipt["requestId"]
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=20)
        sock = socket.socket()
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 8192)
        sock.settimeout(20)
        sock.connect(("127.0.0.1", port))
        conn.sock = sock
        conn.request("GET", path + "/events")
        response = conn.getresponse()
        assert response.status == 200
        if pause:
            time.sleep(pause)
        sse = ready = end = 0
        states = []
        while line := response.readline():
            sse += len(line)
            if not line.startswith(b"data:"):
                continue
            frame = json.loads(line.split(b":", 1)[1])
            if frame["type"] == "ready":
                ready = len(line) + 1
                states.append(call("GET", path + "/state")[1])
            if frame["type"] == "settled":
                end = len(line) + 1
        conn.close()
        assert ready and end and len(states) == 1, (name, ready, end, states)
        state, size = call("GET", path + "/state")
        states.append(size)
        answer = state["snapshot"]["messages"][-1]["text"]
        assert state["status"] == "succeeded" and answer == "begin\n" + "a" * (32768 - 10) + "\nend"
        print(json.dumps(dict(case=name, sse=sse, ready=ready, settled=end,
                              ack=ack_bytes, states=states, total=sse + sum(states) + ack_bytes)), flush=True)
        return sid

    for _ in range(5):
        run("paced32", 32, 18)
        run("burst32", 32, 0)
        run("paced96", 96, 10)
        run("pause96", 96, 10, 1.8)
    history = None
    for depth in range(1, 6):
        history = run("history" + str(depth), 32, 18, sid=history)
finally:
    server.terminate()
    server.wait(timeout=15)
