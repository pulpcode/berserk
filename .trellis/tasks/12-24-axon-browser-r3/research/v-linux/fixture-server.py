#!/usr/bin/env python3
"""Offline test fixture HTTP server for Axon R3 V-LINUX container verification.

Serves deterministic local pages (Chinese table/form, heavy Canvas+WebGL scroll,
password login hint, inline PDF & iframe PDF, oversized PDF, loopback proxy-bypass
probe, and isolated small-limit OOM allocator). Zero external network calls.
"""
import http.server
import json
import os
import socketserver
import sys

SAMPLE_PDF = (
    b"%PDF-1.4\n"
    b"1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n"
    b"2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n"
    b"3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj\n"
    b"trailer << /Root 1 0 R >>\n"
    b"%%EOF\n"
)

HIT_LOG: list[str] = []


class FixtureHandler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt: str, *args: object) -> None:
        pass

    def _send(self, status: int, content_type: str, body: bytes, extra_headers: dict[str, str] | None = None) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Connection", "close")
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        path = self.path.split("?", 1)[0]
        HIT_LOG.append(path)

        if path == "/health":
            self._send(200, "application/json", json.dumps({"ok": True, "hits": len(HIT_LOG)}).encode("utf-8"))
            return

        if path == "/hits":
            self._send(200, "application/json", json.dumps({"hits": HIT_LOG}).encode("utf-8"))
            return

        if path in ("/", "/ops"):
            html = """<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>水情监测测试站</title>
<style>
  body { font-family: "Noto Sans CJK SC", sans-serif; margin: 16px; background: #f8fafc; color: #0f172a; }
  table { border-collapse: collapse; width: 100%; background: #fff; }
  th, td { border: 1px solid #cbd5e1; padding: 8px; text-align: left; }
  .feed { height: 2400px; background: linear-gradient(180deg, #e0f2fe 0%, #fef9c3 50%, #dcfce7 100%); margin-top: 16px; padding: 12px; }
</style>
</head>
<body>
  <h1>水情监测列表（离线验证页）</h1>
  <table>
    <thead><tr><th>测站</th><th>水位(m)</th><th>警戒状态</th></tr></thead>
    <tbody>
      <tr><td>汉口站</td><td>24.68</td><td>正常</td></tr>
      <tr><td>宜昌站</td><td>41.15</td><td>关注</td></tr>
    </tbody>
  </table>
  <form role="search" style="margin-top:12px">
    <input id="q" aria-label="测站筛选" type="text" placeholder="输入测站名" />
    <button id="go" type="button" onclick="document.getElementById('status').textContent='已筛选:' + document.getElementById('q').value">查询</button>
  </form>
  <div id="status" style="margin-top:8px;font-weight:bold;">初始状态</div>
  <div class="feed">滚动测试区域 — 中文渲染与清晰度验证</div>
</body>
</html>"""
            self._send(200, "text/html; charset=utf-8", html.encode("utf-8"))
            return

        if path == "/heavy":
            rows = "".join(
                f"<tr><td>ST-{i:03d}</td><td>长江断面{i}号站</td><td>{20 + (i % 15) * 0.37:.2f}</td><td>{1200 + i * 17}</td></tr>"
                for i in range(1, 201)
            )
            html = f"""<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>重型态势与表格压力页</title>
<style>
  body {{ font-family: "Noto Sans CJK SC", sans-serif; margin: 12px; background: #0f172a; color: #e2e8f0; }}
  canvas {{ display: block; border: 1px solid #334155; margin-bottom: 12px; }}
  table {{ border-collapse: collapse; width: 100%; font-size: 13px; }}
  th, td {{ border: 1px solid #334155; padding: 4px 8px; }}
</style>
</head>
<body>
  <h1>重型态势与表格压力页（WebGL + 2D Canvas + 200 行中文表）</h1>
  <canvas id="gl" width="960" height="320"></canvas>
  <canvas id="c2d" width="960" height="200"></canvas>
  <table>
    <thead><tr><th>编码</th><th>站点名称</th><th>水位(m)</th><th>流量(m3/s)</th></tr></thead>
    <tbody>{rows}</tbody>
  </table>
  <script>
    (function() {{
      const glCanvas = document.getElementById('gl');
      const gl = glCanvas.getContext('webgl') || glCanvas.getContext('experimental-webgl');
      const c2 = document.getElementById('c2d').getContext('2d');
      let tick = 0;
      function draw() {{
        tick++;
        if (gl) {{
          gl.clearColor(0.05 + 0.05 * Math.sin(tick * 0.05), 0.18, 0.32, 1.0);
          gl.clear(gl.COLOR_BUFFER_BIT);
        }}
        if (c2) {{
          c2.fillStyle = '#1e293b';
          c2.fillRect(0, 0, 960, 200);
          for (let i = 0; i < 40; i++) {{
            c2.fillStyle = i % 2 === 0 ? '#38bdf8' : '#34d399';
            c2.fillRect(((i * 25 + tick * 2) % 940), 20 + (i % 5) * 32, 18, 22);
          }}
          c2.fillStyle = '#f8fafc';
          c2.font = '16px sans-serif';
          c2.fillText('实时态势帧 #' + tick + ' | 滚动偏移 ' + Math.round(window.scrollY), 16, 190);
        }}
      }}
      draw();
      setInterval(draw, 120);
    }})();
  </script>
</body>
</html>"""
            self._send(200, "text/html; charset=utf-8", html.encode("utf-8"))
            return

        if path == "/login":
            html = """<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>统一身份认证登录</title></head>
<body>
  <h1>业务系统登录</h1>
  <form>
    <input id="user" type="text" aria-label="账号" />
    <input id="pass" type="password" aria-label="密码" />
    <button type="button">登录</button>
  </form>
</body>
</html>"""
            self._send(200, "text/html; charset=utf-8", html.encode("utf-8"))
            return

        if path == "/inline.pdf":
            self._send(
                200,
                "application/pdf",
                SAMPLE_PDF,
                {"Content-Disposition": 'inline; filename="report.pdf"'},
            )
            return

        if path == "/iframe-pdf":
            html = """<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>内嵌PDF公文页</title></head>
<body>
  <h1>内嵌 PDF 公文预览</h1>
  <iframe src="/inline.pdf" width="600" height="400"></iframe>
</body>
</html>"""
            self._send(200, "text/html; charset=utf-8", html.encode("utf-8"))
            return

        if path == "/oversized.pdf":
            body = b"%PDF-1.4\n" + (b"A" * 60_000) + b"\n%%EOF\n"
            self._send(
                200,
                "application/pdf",
                body,
                {"Content-Disposition": 'attachment; filename="oversized.pdf"'},
            )
            return

        if path == "/loopback-probe":
            html = """<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>回环代理绕过防御探针</title></head>
<body>
  <h1>回环防御探针</h1>
  <img id="img-cdp" src="http://127.0.0.1:9222/json/version" />
  <img id="img-localhost" src="http://localhost:9222/json/list" />
  <img id="img-proxy" src="http://127.0.0.1:18080/self" />
  <iframe id="iframe-cdp" src="http://127.0.0.1:9222/json/version"></iframe>
  <script>
    window.__PROBE_READY__ = false;
    window.__PROBE_RESULTS__ = {};
    (async function() {
      const targets = [
        ['cdp_ip', 'http://127.0.0.1:9222/json/version'],
        ['cdp_localhost', 'http://localhost:9222/json/version'],
        ['cdp_ipv6', 'http://[::1]:9222/json/version'],
        ['proxy_self', 'http://127.0.0.1:18080/self'],
        ['metadata', 'http://169.254.169.254/latest/meta-data/'],
      ];
      for (const [name, url] of targets) {
        try {
          const r = await fetch(url, { mode: 'cors' });
          window.__PROBE_RESULTS__[name] = { status: r.status, body: (await r.text()).slice(0, 120) };
        } catch (err) {
          window.__PROBE_RESULTS__[name] = { blocked: true, error: String(err) };
        }
      }
      window.__PROBE_RESULTS__.ws_cdp = await new Promise(resolve => {
        try {
          const ws = new WebSocket('ws://127.0.0.1:9222/devtools/browser/test');
          const t = setTimeout(() => { try { ws.close(); } catch {} resolve({ blocked: true, reason: 'timeout' }); }, 1500);
          ws.onopen = () => { clearTimeout(t); ws.close(); resolve({ blocked: false, opened: true }); };
          ws.onerror = () => { clearTimeout(t); resolve({ blocked: true, reason: 'onerror' }); };
          ws.onclose = ev => { clearTimeout(t); resolve({ blocked: true, code: ev.code }); };
        } catch (e) {
          resolve({ blocked: true, error: String(e) });
        }
      });
      window.__PROBE_READY__ = true;
    })();
  </script>
</body>
</html>"""
            self._send(200, "text/html; charset=utf-8", html.encode("utf-8"))
            return

        if path == "/oom-alloc":
            html = """<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>受控小限额单容器 OOM 触发页</title></head>
<body>
  <h1>OOM Allocator</h1>
  <script>
    window.__HOG__ = [];
    setInterval(() => {
      for (let i = 0; i < 4; i++) {
        const buf = new Uint8Array(8 * 1024 * 1024);
        for (let j = 0; j < buf.length; j += 4096) buf[j] = (j & 255) ^ 0x5a;
        window.__HOG__.push(buf);
      }
    }, 80);
  </script>
</body>
</html>"""
            self._send(200, "text/html; charset=utf-8", html.encode("utf-8"))
            return

        self._send(404, "text/plain; charset=utf-8", b"not found\n")


class ReusableServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    allow_reuse_address = True
    daemon_threads = True


def main() -> int:
    host = os.environ.get("FIXTURE_HOST", "0.0.0.0")
    port = int(os.environ.get("FIXTURE_PORT", "18980"))
    server = ReusableServer((host, port), FixtureHandler)
    sys.stdout.write(f"fixture listening on {host}:{port}\n")
    sys.stdout.flush()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
