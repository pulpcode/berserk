#!/usr/bin/env python3
"""
Controlled, non-sensitive offline Water-Ops test site for Axon R3 real-model E2E.

Generates randomized synthetic hydrological monitoring & sluice dispatch data from
a runtime seed, serves real filterable/paginated HTML pages + detail pages, logs
every HTTP access to ACCESS_LOG_PATH, and saves independent ground truth to
GROUND_TRUTH_PATH (never served over HTTP!).
"""
import html
import json
import os
import random
import sys
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlencode, urlparse

PORT = int(os.environ.get("WATER_OPS_PORT", "18985"))
SEED = int(os.environ.get("WATER_OPS_SEED") or random.randint(100000, 999999))
GROUND_TRUTH_PATH = os.environ.get("GROUND_TRUTH_PATH", "/tmp/water-ops-ground-truth.json")
ACCESS_LOG_PATH = os.environ.get("ACCESS_LOG_PATH", "/tmp/water-ops-access.jsonl")

rng = random.Random(SEED)

BASINS = ["长江中游", "汉江流域", "洞庭湖区", "鄱阳湖区"]
STATION_NAMES = [
    "宜昌站", "沙市站", "监利站", "螺山站", "汉口站",
    "丹江口站", "襄阳站", "皇庄站", "沙洋站", "仙桃站", "汉川站",
    "城陵矶站", "岳阳站", "湘阴站", "南咀站",
    "湖口站", "星子站", "都昌站",
]

BATCH_ID = f"OPS-{rng.randint(1000, 9999)}"
TOTAL_INFLOW = rng.randint(12500, 28900)

# Build 18 synthetic stations with guaranteed 4 stations in 汉江流域 + 超警
stations = []
hanjiang_indices = [5, 6, 7, 8, 9, 10]  # 6 stations in 汉江流域
hanjiang_alert_set = set(rng.sample(hanjiang_indices, 4))  # 4 超警, 2 non-超警
for i, name in enumerate(STATION_NAMES):
    sid = f"ST-{101 + i}"
    if i <= 4:
        basin = "长江中游"
        status = rng.choice(["正常", "超警", "待复核"])
    elif i in hanjiang_indices:
        basin = "汉江流域"
        status = "超警" if i in hanjiang_alert_set else rng.choice(["正常", "待复核"])
    elif i <= 14:
        basin = "洞庭湖区"
        status = rng.choice(["正常", "超警", "待复核"])
    else:
        basin = "鄱阳湖区"
        status = rng.choice(["正常", "超警", "待复核"])

    warn = round(rng.uniform(24.0, 38.0), 2)
    if status == "超警":
        level = round(warn + rng.uniform(0.35, 2.45), 2)
    else:
        level = round(warn - rng.uniform(0.40, 3.20), 2)
    flow = rng.randint(650, 4800)
    stations.append({
        "id": sid,
        "name": name,
        "basin": basin,
        "level": level,
        "warn": warn,
        "delta": round(level - warn, 2),
        "flow": flow,
        "status": status,
    })

# Build 10 synthetic sluice dispatch records across 2 pages (5/page):
# Guarantee 2 高 priority on page 1 (idx 0..4) and 2 高 priority on page 2 (idx 5..9),
# with strictly unique discharge values so max is unambiguous.
GATE_NAMES = [
    "丹江口溢洪道", "王甫洲节制闸", "崔家营泄洪闸", "兴隆枢纽闸", "杜家台分洪闸",
    "城陵矶调节闸", "松滋口分流闸", "藕池口节制闸", "鄱阳湖康山闸", "葛洲坝冲砂闸",
]
p1_high = set(rng.sample(range(0, 5), 2))
p2_high = set(rng.sample(range(5, 10), 2))
used_discharges = set()
dispatches = []
for i, gate in enumerate(GATE_NAMES):
    code = f"DP-{2026}{i + 1:02d}"
    prio = "高" if (i in p1_high or i in p2_high) else rng.choice(["中", "低"])
    while True:
        vol = round(rng.uniform(45.0, 380.0), 1)
        if vol not in used_discharges:
            used_discharges.add(vol)
            break
    opening = round(rng.uniform(1.2, 6.5), 1)
    check_code = f"CHK-{rng.randint(1000, 9999)}"
    dispatches.append({
        "code": code,
        "gate": gate,
        "priority": prio,
        "volume": vol,
        "opening": opening,
        "checkCode": check_code,
        "note": f"{gate}按第{i + 1}号调度指令执行，开度 {opening:.1f} m，安全巡检正常。",
    })

# Compute independent ground truth
t2_matches = [s for s in stations if s["basin"] == "汉江流域" and s["status"] == "超警"]
t2_avg_level = round(sum(s["level"] for s in t2_matches) / len(t2_matches), 2)
t2_total_flow = sum(s["flow"] for s in t2_matches)

t3_highs = [d for d in dispatches if d["priority"] == "高"]
t3_vol_sum = round(sum(d["volume"] for d in t3_highs), 1)
t3_max = max(t3_highs, key=lambda d: d["volume"])

GROUND_TRUTH = {
    "seed": SEED,
    "generatedAt": datetime.now(timezone.utc).isoformat(),
    "task1": {
        "batchId": BATCH_ID,
        "totalInflow": TOTAL_INFLOW,
        "totalStations": len(stations),
        "basins": BASINS,
    },
    "task2": {
        "filter": {"basin": "汉江流域", "status": "超警"},
        "count": len(t2_matches),
        "stationIds": [s["id"] for s in t2_matches],
        "stationNames": [s["name"] for s in t2_matches],
        "stations": t2_matches,
        "avgWaterLevel": t2_avg_level,
        "avgWaterLevelStr": f"{t2_avg_level:.2f}",
        "totalFlow": t2_total_flow,
    },
    "task3": {
        "highPriorityCount": len(t3_highs),
        "highPriorityCodes": [d["code"] for d in t3_highs],
        "highPriorityVolumeSum": t3_vol_sum,
        "highPriorityVolumeSumStr": f"{t3_vol_sum:.1f}",
        "maxRecordCode": t3_max["code"],
        "maxRecordGate": t3_max["gate"],
        "maxRecordVolume": t3_max["volume"],
        "maxRecordCheckCode": t3_max["checkCode"],
    },
}

with open(GROUND_TRUTH_PATH, "w", encoding="utf-8") as f:
    json.dump(GROUND_TRUTH, f, ensure_ascii=False, indent=2)


def log_access(method: str, path: str, query: str, status: int, ua: str) -> None:
    entry = {
        "ts": datetime.now(timezone.utc).isoformat(),
        "method": method,
        "path": path,
        "query": query,
        "status": status,
        "ua": ua[:120],
    }
    with open(ACCESS_LOG_PATH, "a", encoding="utf-8") as f:
        f.write(json.dumps(entry, ensure_ascii=False) + "\n")


def layout(title: str, body: str) -> bytes:
    doc = f"""<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>{html.escape(title)} - 水情调度测试站</title>
<style>
  body {{ font-family: "Noto Sans CJK SC", sans-serif; margin: 24px; color: #1f2937; background: #f8fafc; }}
  nav {{ margin-bottom: 18px; padding: 10px 14px; background: #0f172a; color: #fff; border-radius: 6px; }}
  nav a {{ color: #93c5fd; margin-right: 16px; text-decoration: none; font-weight: 600; }}
  .card {{ background: #fff; border: 1px solid #cbd5e1; border-radius: 8px; padding: 16px; margin-bottom: 16px; }}
  table {{ width: 100%; border-collapse: collapse; margin-top: 10px; }}
  th, td {{ border: 1px solid #cbd5e1; padding: 8px 10px; text-align: left; font-size: 14px; }}
  th {{ background: #e2e8f0; }}
  .badge-alert {{ color: #b91c1c; font-weight: 700; }}
  .badge-ok {{ color: #15803d; }}
  .pager a, .pager span {{ display: inline-block; margin-right: 10px; padding: 4px 10px; border: 1px solid #94a3b8; border-radius: 4px; text-decoration: none; color: #0f172a; }}
  form label {{ margin-right: 12px; }}
</style>
</head>
<body>
<nav>
  <strong>水情调度测试站（离线仿真）</strong>
  <a href="/overview">流域水情总览</a>
  <a href="/stations">站点监测明细</a>
  <a href="/dispatch">闸门调度台账</a>
</nav>
{body}
</body>
</html>"""
    return doc.encode("utf-8")


class WaterOpsHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        return  # Keep container stdout clean; structured JSONL written to ACCESS_LOG_PATH

    def _send(self, status: int, content_type: str, payload: bytes) -> None:
        parsed = urlparse(self.path)
        log_access(self.command, parsed.path, parsed.query, status, self.headers.get("User-Agent", ""))
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
        qs = parse_qs(parsed.query)

        if path == "/health":
            self._send(200, "application/json; charset=utf-8", json.dumps({"ok": True, "seed": SEED}).encode("utf-8"))
            return

        if path in ("/", "/overview"):
            basin_items = "".join(f"<li>{html.escape(b)}</li>" for b in BASINS)
            alert_cnt = sum(1 for s in stations if s["status"] == "超警")
            body = f"""
<div class="card">
  <h1>流域水情总览</h1>
  <p>本日调度批次编号：<strong id="batch-id">{html.escape(BATCH_ID)}</strong></p>
  <p>实时入库总流量：<strong id="total-inflow">{TOTAL_INFLOW} m³/s</strong></p>
  <p>总监测站点数：<strong id="total-stations">{len(stations)}</strong>（其中超警站点：{alert_cnt}）</p>
  <h2>重点监测流域（共 {len(BASINS)} 个）</h2>
  <ul id="basin-list">{basin_items}</ul>
  <p>快捷入口：<a href="/stations">进入站点监测明细表</a> | <a href="/dispatch">进入闸门调度台账</a></p>
</div>
"""
            self._send(200, "text/html; charset=utf-8", layout("流域水情总览", body))
            return

        if path == "/stations":
            basin = qs.get("basin", ["全部"])[0]
            status = qs.get("status", ["全部"])[0]
            q = qs.get("q", [""])[0].strip()
            try:
                page = max(1, int(qs.get("page", ["1"])[0]))
            except ValueError:
                page = 1

            filtered = []
            for s in stations:
                if basin and basin != "全部" and s["basin"] != basin:
                    continue
                if status and status != "全部" and s["status"] != status:
                    continue
                if q and (q not in s["name"] and q not in s["id"]):
                    continue
                filtered.append(s)

            page_size = 6
            total_pages = max(1, (len(filtered) + page_size - 1) // page_size)
            page = min(page, total_pages)
            chunk = filtered[(page - 1) * page_size : page * page_size]

            def opt(val: str, current: str) -> str:
                sel = " selected" if val == current else ""
                return f'<option value="{html.escape(val)}"{sel}>{html.escape(val)}</option>'

            basin_opts = "".join(opt(v, basin) for v in ["全部", *BASINS])
            status_opts = "".join(opt(v, status) for v in ["全部", "正常", "超警", "待复核"])

            rows_html = []
            for s in chunk:
                cls = "badge-alert" if s["status"] == "超警" else "badge-ok"
                rows_html.append(
                    f"<tr><td>{html.escape(s['id'])}</td><td>{html.escape(s['name'])}</td>"
                    f"<td>{html.escape(s['basin'])}</td><td>{s['level']:.2f}</td><td>{s['warn']:.2f}</td>"
                    f"<td>{s['delta']:+.2f}</td><td>{s['flow']}</td>"
                    f"<td class='{cls}'>{html.escape(s['status'])}</td></tr>"
                )
            if not rows_html:
                rows_html.append('<tr><td colspan="8">无符合条件的站点记录</td></tr>')

            def page_link(p: int, label: str) -> str:
                params = urlencode({"basin": basin, "status": status, "q": q, "page": p})
                return f'<a href="/stations?{params}">{html.escape(label)}</a>'

            pager_parts = [f"<span>第 {page} / {total_pages} 页（共 {len(filtered)} 条记录）</span>"]
            if page > 1:
                pager_parts.append(page_link(page - 1, "上一页"))
            if page < total_pages:
                pager_parts.append(page_link(page + 1, "下一页"))

            body = f"""
<div class="card">
  <h1>站点监测明细表</h1>
  <form id="station-filter-form" method="GET" action="/stations">
    <label for="basin-filter">流域：
      <select id="basin-filter" name="basin">{basin_opts}</select>
    </label>
    <label for="status-filter">状态：
      <select id="status-filter" name="status">{status_opts}</select>
    </label>
    <label for="keyword-input">站点关键词：
      <input id="keyword-input" name="q" type="text" value="{html.escape(q)}" placeholder="站名或编号">
    </label>
    <button id="apply-filter" type="submit">筛选</button>
    <a href="/stations">重置筛选</a>
  </form>
  <table>
    <thead>
      <tr>
        <th>站点编号</th><th>站名</th><th>流域</th><th>实测水位 (m)</th>
        <th>警戒水位 (m)</th><th>超警幅度 (m)</th><th>流量 (m³/s)</th><th>状态</th>
      </tr>
    </thead>
    <tbody>{''.join(rows_html)}</tbody>
  </table>
  <div class="pager" style="margin-top:12px;">{''.join(pager_parts)}</div>
</div>
"""
            self._send(200, "text/html; charset=utf-8", layout("站点监测明细", body))
            return

        if path == "/dispatch":
            try:
                page = max(1, int(qs.get("page", ["1"])[0]))
            except ValueError:
                page = 1
            page_size = 5
            total_pages = (len(dispatches) + page_size - 1) // page_size
            page = min(page, total_pages)
            chunk = dispatches[(page - 1) * page_size : page * page_size]

            rows_html = []
            for d in chunk:
                cls = "badge-alert" if d["priority"] == "高" else ""
                rows_html.append(
                    f"<tr><td>{html.escape(d['code'])}</td><td>{html.escape(d['gate'])}</td>"
                    f"<td class='{cls}'>{html.escape(d['priority'])}</td>"
                    f"<td>{d['volume']:.1f}</td><td>{d['opening']:.1f}</td>"
                    f"<td><a href='/dispatch/{html.escape(d['code'])}'>查看{html.escape(d['gate'])}详情</a></td></tr>"
                )

            pager_parts = [f"<span>第 {page} / {total_pages} 页（共 {len(dispatches)} 条台账）</span>"]
            if page > 1:
                pager_parts.append(f'<a href="/dispatch?page={page - 1}">上一页</a>')
            if page < total_pages:
                pager_parts.append(f'<a href="/dispatch?page={page + 1}">下一页</a>')

            body = f"""
<div class="card">
  <h1>闸门调度台账</h1>
  <p>提示：全部台账共 {len(dispatches)} 条，分 {total_pages} 页展示；每条记录的复核校验码请在详情页查看。</p>
  <table>
    <thead>
      <tr>
        <th>调度单号</th><th>闸门/枢纽</th><th>优先级</th>
        <th>下泄水量 (万m³)</th><th>开度 (m)</th><th>操作</th>
      </tr>
    </thead>
    <tbody>{''.join(rows_html)}</tbody>
  </table>
  <div class="pager" style="margin-top:12px;">{''.join(pager_parts)}</div>
</div>
"""
            self._send(200, "text/html; charset=utf-8", layout("闸门调度台账", body))
            return

        if path.startswith("/dispatch/"):
            code = path[len("/dispatch/"):].strip("/")
            rec = next((d for d in dispatches if d["code"] == code), None)
            if not rec:
                self._send(404, "text/html; charset=utf-8", layout("未找到记录", "<div class='card'><h1>未找到调度单</h1></div>"))
                return
            body = f"""
<div class="card">
  <h1>调度单详情：{html.escape(rec['code'])}</h1>
  <p>闸门/枢纽：<strong>{html.escape(rec['gate'])}</strong></p>
  <p>优先级：<strong>{html.escape(rec['priority'])}</strong></p>
  <p>下泄水量：<strong>{rec['volume']:.1f} 万m³</strong></p>
  <p>闸门开度：<strong>{rec['opening']:.1f} m</strong></p>
  <p>复核校验码：<strong id="check-code">{html.escape(rec['checkCode'])}</strong></p>
  <p>值班调度员备注：{html.escape(rec['note'])}</p>
  <p><a href="/dispatch">返回闸门调度台账</a></p>
</div>
"""
            self._send(200, "text/html; charset=utf-8", layout(f"调度单 {rec['code']}", body))
            return

        self._send(404, "text/plain; charset=utf-8", b"Not Found")


if __name__ == "__main__":
    print(f"[water-ops-site] listening on 0.0.0.0:{PORT} seed={SEED} ground_truth={GROUND_TRUTH_PATH}", flush=True)
    server = ThreadingHTTPServer(("0.0.0.0", PORT), WaterOpsHandler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
