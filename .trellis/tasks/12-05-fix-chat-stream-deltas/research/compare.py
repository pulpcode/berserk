"""Run from harness-lab: python3 /path/to/compare.py /path/to/probe.mjs LABEL > samples.jsonl"""
import http.client
import json
import socket
import subprocess
import sys
import time
import urllib.parse

server = subprocess.Popen(["node", "--import", "tsx", sys.argv[1]], stdout=subprocess.PIPE, text=True)
try:
    port = urllib.parse.urlparse(server.stdout.readline().strip()).port
    assert port

    def call(method, path):
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=15)
        conn.request(method, path)
        response = conn.getresponse()
        assert response.status == 200, response.status
        data = json.load(response)
        conn.close()
        return data

    def run(name, chunks, gap, pause, session=None):
        sid = session or call("POST", "/api/sessions")["id"]
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=15)
        sock = socket.socket()
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 8192)
        sock.settimeout(15)
        sock.connect(("127.0.0.1", port))
        conn.sock = sock
        body = json.dumps({"text": f"ab-{chunks}-{gap}"})
        conn.request("POST", f"/api/sessions/{sid}/messages", body, {
            "Content-Type": "application/json", "x-axon-chat-stream": "block-deltas",
        })
        response = conn.getresponse()
        assert response.status == 200
        if pause:
            time.sleep(pause)
        received = bytearray()
        try:
            while block := response.read(8192):
                received.extend(block)
        except http.client.IncompleteRead as exc:
            received.extend(exc.partial)
        except ConnectionResetError:
            pass
        conn.close()
        for _ in range(100):
            measured = call("GET", "/probe/" + sid)
            if not measured["active"]:
                break
            time.sleep(.05)
        assert measured["exact"] and measured["status"] == "succeeded" and not measured["active"], measured
        frames = received.split(b'\n\n')[:-1]
        last = next((json.loads(line[6:])["type"] for line in reversed(frames) if line.startswith(b"data: ")), None)
        print(json.dumps(dict(label=sys.argv[2], case=name, received=len(received), last=last, **measured)), flush=True)
        return sid

    for _ in range(5):
        run("paced32", 32, 18, 0)
        run("burst32", 32, 0, 0)
        run("paced96", 96, 10, 0)
        run("pause96", 96, 10, 1.8)
    history = run("history1", 32, 18, 0)
    for depth in range(2, 6):
        run("history" + str(depth), 32, 18, 0, history)
finally:
    server.terminate()
    server.wait(timeout=15)
