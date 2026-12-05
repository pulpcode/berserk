"""Run from harness-lab. Reuse the phase-two deterministic Pi + HTTP server."""
from pathlib import Path
import argparse
import http.client
import json
import subprocess
import urllib.parse
import uuid

parser = argparse.ArgumentParser()
parser.add_argument("--extra-history", action="store_true", help="add 4 KiB to each of the first four user prompts")
args = parser.parse_args()

probe = Path(__file__).resolve().parents[2] / "12-05-chat-stream-reconnect/research/probe.mjs"
process = subprocess.Popen(["node", "--import", "tsx", probe], stdout=subprocess.PIPE, text=True)
try:
    port = urllib.parse.urlsplit(process.stdout.readline().strip()).port
    def call(method, path, body=None):
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=20)
        headers = {"Content-Type": "application/json"} if body is not None else {}
        conn.request(method, path, json.dumps(body) if body is not None else None, headers)
        response = conn.getresponse()
        data = response.read()
        conn.close()
        assert response.status in (200, 201, 202), (response.status, data[:512])
        return json.loads(data), len(data)

    base = "/api/sessions/" + call("POST", "/api/sessions")[0]["id"]
    leaf = call("GET", base)[0]["historyLeaf"]
    for depth in range(1, 6):
        prompt = "ab-32-18" + ("x" * 4096 if args.extra_history and 1 < depth < 5 else "")
        if args.extra_history and depth == 1:
            prompt += "\n" + "x" * 4096
        receipt, ack = call("POST", base + "/submissions", {"submissionId":str(uuid.uuid4()),"text": prompt})
        path = base + "/requests/" + receipt["requestId"]
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=20)
        conn.request("GET", path + "/events")
        response = conn.getresponse()
        sizes = []
        sse = 0
        for line in response:
            sse += len(line)
            if not line.startswith(b"data:"):
                continue
            frame = json.loads(line.partition(b":")[2])
            if frame["type"] not in ("ready", "settled"):
                continue
            if frame["type"] == "ready":
                assert frame["historyLeaf"] == leaf
            state, size = call("GET", path + "/state?" + urllib.parse.urlencode({"scope":"turn","baseLeaf":leaf or ""}))
            assert state["scope"] == "turn" and state["baseLeaf"] == leaf, state.keys()
            sizes.append(size)
            if frame["type"] == "settled":
                assert state["status"] == "succeeded"
                messages = state["turn"]["messages"]
                assert messages[-1]["text"] == "begin\n" + "a" * (32768 - 10) + "\nend"
                assert all(m["requestId"] == receipt["requestId"] for m in messages)
                leaf = state["historyLeaf"]
        conn.close()
        assert len(sizes) == 2
        print(json.dumps({"depth":depth,"states":sizes,"stateBytes":sum(sizes), "sse":sse, "ack":ack, "total":sum(sizes)+sse+ack}), flush=True)
finally:
    process.terminate()
    process.wait(timeout=15)
