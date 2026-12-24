import * as maplibregl from 'maplibre-gl';
import QRCode from 'qrcode';

maplibregl.setWorkerUrl('./vendor/maplibre-gl-worker.mjs');

const state = {
  seq: 1,
  activeTab: 'water',
  pingCount: 0,
  agentCount: 0,
  imeInput: '',
  imeTextarea: '',
  imeEditable: '',
  imeCompCount: 0,
  scrollTop: 0,
  scrollRow: 1,
  mapEngine: 'initializing',
  mapMoves: 0,
  mapCenter: [120.155, 30.274],
  mapZoom: 11.5,
  qrNonce: 1,
  qrToken: '',
  loginStatus: '未登录',
  hits: [],
};

// --- 1. High-contrast 10-block visual beacon (2 sync anchors + 8 seq bits) ---
const beaconEl = document.getElementById('v1-beacon');
const bitEls = [];
for (let i = 0; i < 10; i++) {
  const d = document.createElement('div');
  d.className = 'bit';
  beaconEl.appendChild(d);
  bitEls.push(d);
}

function renderBeacon() {
  const val = state.seq & 0xff;
  // Sync anchors: bit 0 = white, bit 1 = black
  bitEls[0].style.background = '#ffffff';
  bitEls[1].style.background = '#000000';
  for (let b = 0; b < 8; b++) {
    const bit = (val >> (7 - b)) & 1;
    bitEls[2 + b].style.background = bit ? '#ffffff' : '#000000';
  }
  const seqReadout = document.getElementById('seq-readout');
  if (seqReadout) seqReadout.textContent = String(state.seq);
  document.documentElement.dataset.v1Seq = String(state.seq);
}

function bumpSeq() {
  state.seq = (state.seq % 254) + 1;
  renderBeacon();
}

function updateViewportReadout() {
  const txt = `${window.innerWidth}x${window.innerHeight} (dpr=${window.devicePixelRatio})`;
  const el1 = document.getElementById('vp-size');
  const el2 = document.getElementById('resize-vp');
  if (el1) el1.textContent = txt;
  if (el2) el2.textContent = txt;
}
window.addEventListener('resize', () => {
  updateViewportReadout();
  if (mapInstance) {
    mapInstance.resize();
    drawMapLabels();
  }
  bumpSeq();
});

// --- 2. Tab switching ---
let mapInstance = null;
let mapInitStarted = false;

function switchTab(tab) {
  state.activeTab = tab;
  document.querySelectorAll('nav.tabs button').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tab);
  });
  document.querySelectorAll('main .panel').forEach((p) => {
    p.classList.toggle('active', p.id === `panel-${tab}`);
  });
  if (tab === 'map') {
    if (!mapInitStarted) {
      mapInitStarted = true;
      initMap();
    } else if (mapInstance) {
      setTimeout(() => {
        mapInstance.resize();
        drawMapLabels();
      }, 30);
    }
  }
  if (tab === 'qr') {
    renderQR();
  }
  bumpSeq();
}

document.querySelectorAll('nav.tabs button').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

// --- 3. Tab 1: Water table & ping/agent buttons ---
const waterRows = [
  ['NQ-001', '南桥主站', '6.42', '6.50', '412.6', '上涨 (+0.08)', '距警戒 0.08m，10:00 复核闸门开度'],
  ['DG-002', '东港分站', '5.75', '5.60', '289.1', '超警 (+0.15)', '已派值班组现场巡堤，持续加密观测'],
  ['BW-003', '北湾闸口', '3.80', '4.00', '164.8', '回落 (-0.04)', '西闸开启 35%，下游行洪顺畅'],
  ['XC-004', '西川水库', '18.24', '18.80', '530.2', '持平 (0.00)', '库容余量充足，按常规调度执行'],
  ['HL-005', '红莲支流', '4.19', '4.50', '98.5', '微涨 (+0.02)', '上游局部小雨 12mm，影响可控'],
  ['QS-006', '青山泵站', '2.95', '3.30', '210.0', '稳定 (0.00)', '3号机组在线运行，电压电流正常'],
  ['LY-007', '龙湾老坝', '7.12', '7.20', '345.9', '上涨 (+0.05)', '渗压计数据正常，安排午间巡查'],
  ['ST-008', '沙田滞洪区', '1.88', '2.50', '44.2', '持平 (0.00)', '备勤状态，通讯链路检测通过'],
];

const waterTbody = document.getElementById('water-tbody');
for (const r of waterRows) {
  const tr = document.createElement('tr');
  r.forEach((cell) => {
    const td = document.createElement('td');
    td.textContent = cell;
    tr.appendChild(td);
  });
  waterTbody.appendChild(tr);
}

const pingBtn = document.getElementById('ping-target');
pingBtn.addEventListener('click', () => {
  state.pingCount += 1;
  document.getElementById('ping-count').textContent = String(state.pingCount);
  pingBtn.style.background = state.pingCount % 2 === 0 ? '#155c4e' : '#0f766e';
  bumpSeq();
});

document.getElementById('agent-btn').addEventListener('click', () => {
  state.agentCount += 1;
  document.getElementById('agent-count').textContent = String(state.agentCount);
  document.getElementById('agent-steps').textContent = String(state.agentCount);
  const levelCell = waterTbody.rows[0].cells[2];
  levelCell.textContent = (6.42 + (state.agentCount % 10) * 0.01).toFixed(2);
  bumpSeq();
});

// --- 4. Tab 2: Chinese IME & clipboard ---
const imeInput = document.getElementById('ime-input');
const imeTextarea = document.getElementById('ime-textarea');
const imeEditable = document.getElementById('ime-editable');

function syncIme(sourceVal) {
  state.imeInput = imeInput.value;
  state.imeTextarea = imeTextarea.value;
  state.imeEditable = imeEditable.textContent || '';
  document.getElementById('ime-input-len').textContent = String(state.imeInput.length);
  document.getElementById('ime-comp-count').textContent = String(state.imeCompCount);
  document.getElementById('ime-last-val').textContent = sourceVal || '(空)';
  bumpSeq();
}

for (const el of [imeInput, imeTextarea, imeEditable]) {
  el.addEventListener('compositionend', () => {
    state.imeCompCount += 1;
    syncIme(el === imeEditable ? el.textContent : el.value);
  });
  el.addEventListener('input', () => {
    syncIme(el === imeEditable ? el.textContent : el.value);
  });
}

document.getElementById('ime-clear').addEventListener('click', () => {
  imeInput.value = '';
  imeTextarea.value = '';
  imeEditable.textContent = '';
  state.imeCompCount = 0;
  syncIme('');
});

// --- 5. Tab 3: 200-row scroll table ---
const scrollTbody = document.getElementById('scroll-tbody');
const dikes = ['南桥北堤', '东港外滩', '北湾护坡', '西川主坝', '龙湾老堤'];
for (let i = 1; i <= 200; i++) {
  const tr = document.createElement('tr');
  const cols = [
    String(i).padStart(3, '0'),
    `XC-2026-${String(i).padStart(4, '0')}`,
    dikes[i % dikes.length],
    `${(3.2 + (i % 45) * 0.09).toFixed(2)} m`,
    i % 11 === 0 ? '需复核' : '正常',
    `第 ${i} 段日常水文巡查记录，堤身无裂缝管涌，通讯供电与传感器回传正常。`,
  ];
  cols.forEach((c) => {
    const td = document.createElement('td');
    td.textContent = c;
    tr.appendChild(td);
  });
  scrollTbody.appendChild(tr);
}

const scrollBox = document.getElementById('scroll-box');
scrollBox.addEventListener('scroll', () => {
  state.scrollTop = Math.round(scrollBox.scrollTop);
  state.scrollRow = Math.min(200, Math.max(1, Math.floor(scrollBox.scrollTop / 37) + 1));
  document.getElementById('scroll-top-val').textContent = String(state.scrollTop);
  document.getElementById('scroll-row-val').textContent = String(state.scrollRow);
  bumpSeq();
});
document.getElementById('scroll-reset').addEventListener('click', () => {
  scrollBox.scrollTop = 0;
  state.scrollTop = 0;
  state.scrollRow = 1;
  document.getElementById('scroll-top-val').textContent = '0';
  document.getElementById('scroll-row-val').textContent = '1';
  bumpSeq();
});

// --- 6. Tab 4: Offline MapLibre GL vector map + synced Chinese label canvas ---
const stationPoints = [];
function buildOfflineGeoJSON() {
  const baseLon = 120.155;
  const baseLat = 30.274;
  const roads = [];
  // Dense synthetic road grid (180 lines) + 4 curved rivers
  for (let i = -18; i <= 18; i++) {
    roads.push({
      type: 'Feature',
      properties: { kind: i % 4 === 0 ? 'major' : 'minor' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [baseLon - 0.16, baseLat + i * 0.0055],
          [baseLon, baseLat + i * 0.0055 + (i % 3) * 0.0012],
          [baseLon + 0.16, baseLat + i * 0.0055 - (i % 2) * 0.001],
        ],
      },
    });
    roads.push({
      type: 'Feature',
      properties: { kind: i % 5 === 0 ? 'major' : 'minor' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [baseLon + i * 0.0075, baseLat - 0.11],
          [baseLon + i * 0.0075 + (i % 2) * 0.0015, baseLat],
          [baseLon + i * 0.0075, baseLat + 0.11],
        ],
      },
    });
  }

  const waterPolys = [
    {
      type: 'Feature',
      properties: { name: '南桥主河道' },
      geometry: {
        type: 'Polygon',
        coordinates: [[
          [baseLon - 0.14, baseLat - 0.015],
          [baseLon - 0.03, baseLat + 0.008],
          [baseLon + 0.08, baseLat - 0.004],
          [baseLon + 0.14, baseLat + 0.022],
          [baseLon + 0.14, baseLat + 0.009],
          [baseLon + 0.08, baseLat - 0.018],
          [baseLon - 0.03, baseLat - 0.007],
          [baseLon - 0.14, baseLat - 0.029],
          [baseLon - 0.14, baseLat - 0.015],
        ]],
      },
    },
    {
      type: 'Feature',
      properties: { name: '西川水库' },
      geometry: {
        type: 'Polygon',
        coordinates: [[
          [baseLon - 0.095, baseLat + 0.028],
          [baseLon - 0.055, baseLat + 0.046],
          [baseLon - 0.035, baseLat + 0.022],
          [baseLon - 0.068, baseLat + 0.012],
          [baseLon - 0.095, baseLat + 0.028],
        ]],
      },
    },
  ];

  const stationNames = ['南桥站', '东港闸', '北湾口', '西川库', '红莲桥', '青山泵', '龙湾坝', '沙田站'];
  stationPoints.length = 0;
  for (let i = 0; i < 48; i++) {
    const lon = baseLon - 0.11 + (i % 8) * 0.031 + ((i * 7) % 5) * 0.002;
    const lat = baseLat - 0.065 + Math.floor(i / 8) * 0.025 + ((i * 3) % 4) * 0.0018;
    const name = `${stationNames[i % stationNames.length]}-${String(i + 1).padStart(2, '0')}`;
    stationPoints.push({
      type: 'Feature',
      properties: { name, alert: i % 7 === 0 ? 1 : 0 },
      geometry: { type: 'Point', coordinates: [lon, lat] },
    });
  }

  return {
    roads: { type: 'FeatureCollection', features: roads },
    water: { type: 'FeatureCollection', features: waterPolys },
    stations: { type: 'FeatureCollection', features: stationPoints },
  };
}

function drawMapLabels() {
  const canvas = document.getElementById('map-labels');
  const stage = document.getElementById('map-stage');
  if (!canvas || !stage || !mapInstance) return;
  const w = stage.clientWidth;
  const h = stage.clientHeight;
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, w, h);
  ctx.font = '12px "Noto Sans CJK SC", system-ui, sans-serif';
  ctx.textBaseline = 'middle';
  for (const pt of stationPoints) {
    const p = mapInstance.project(pt.geometry.coordinates);
    if (p.x < -40 || p.x > w + 40 || p.y < -20 || p.y > h + 20) continue;
    const label = pt.properties.name;
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(255,255,255,0.92)';
    ctx.strokeText(label, p.x + 8, p.y);
    ctx.fillStyle = pt.properties.alert ? '#b91c1c' : '#133830';
    ctx.fillText(label, p.x + 8, p.y);
  }
}

function initMap() {
  const data = buildOfflineGeoJSON();
  try {
    mapInstance = new maplibregl.Map({
      container: 'map-gl',
      center: state.mapCenter,
      zoom: state.mapZoom,
      attributionControl: false,
      style: {
        version: 8,
        sources: {
          water: { type: 'geojson', data: data.water },
          roads: { type: 'geojson', data: data.roads },
          stations: { type: 'geojson', data: data.stations },
        },
        layers: [
          { id: 'bg', type: 'background', paint: { 'background-color': '#eef4f1' } },
          { id: 'water-fill', type: 'fill', source: 'water', paint: { 'fill-color': '#93c5d8', 'fill-opacity': 0.85 } },
          { id: 'water-line', type: 'line', source: 'water', paint: { 'line-color': '#3b82a6', 'line-width': 1.5 } },
          {
            id: 'roads-minor',
            type: 'line',
            source: 'roads',
            filter: ['==', ['get', 'kind'], 'minor'],
            paint: { 'line-color': '#c7d3ce', 'line-width': 1.1 },
          },
          {
            id: 'roads-major',
            type: 'line',
            source: 'roads',
            filter: ['==', ['get', 'kind'], 'major'],
            paint: { 'line-color': '#78968b', 'line-width': 2.2 },
          },
          {
            id: 'stations-dot',
            type: 'circle',
            source: 'stations',
            paint: {
              'circle-radius': 5,
              'circle-color': ['case', ['==', ['get', 'alert'], 1], '#dc2626', '#0f766e'],
              'circle-stroke-color': '#ffffff',
              'circle-stroke-width': 1.8,
            },
          },
        ],
      },
    });

    mapInstance.on('load', () => {
      state.mapEngine = 'maplibre-webgl';
      document.getElementById('map-engine').textContent = state.mapEngine;
      syncMapReadout();
      drawMapLabels();
      bumpSeq();
    });

    mapInstance.on('move', () => {
      state.mapMoves += 1;
      syncMapReadout();
      drawMapLabels();
      bumpSeq();
    });

    mapInstance.on('error', (err) => {
      state.mapEngine = `error:${err?.error?.message || 'unknown'}`;
      document.getElementById('map-engine').textContent = state.mapEngine;
    });
  } catch (err) {
    state.mapEngine = `webgl-failed:${err?.message || err}`;
    document.getElementById('map-engine').textContent = state.mapEngine;
  }
}

function syncMapReadout() {
  if (!mapInstance) return;
  const c = mapInstance.getCenter();
  state.mapCenter = [Number(c.lng.toFixed(5)), Number(c.lat.toFixed(5))];
  state.mapZoom = Number(mapInstance.getZoom().toFixed(2));
  document.getElementById('map-center').textContent = `${state.mapCenter[0]}, ${state.mapCenter[1]}`;
  document.getElementById('map-zoom').textContent = String(state.mapZoom);
  document.getElementById('map-moves').textContent = String(state.mapMoves);
}

document.getElementById('map-reset').addEventListener('click', () => {
  if (mapInstance) {
    mapInstance.jumpTo({ center: [120.155, 30.274], zoom: 11.5 });
    drawMapLabels();
  }
  bumpSeq();
});

// --- 7. Tab 5: High-density QR login ---
let qrTtl = 30;
async function renderQR() {
  state.qrToken = `AXON-V1-LOGIN:session=liveview-20261224&nonce=${String(state.qrNonce).padStart(4, '0')}`;
  document.getElementById('qr-token-text').textContent = state.qrToken;
  const canvas = document.getElementById('qr-canvas');
  await QRCode.toCanvas(canvas, state.qrToken, {
    width: 220,
    margin: 2,
    errorCorrectionLevel: 'M',
    color: { dark: '#000000', light: '#ffffff' },
  });
  bumpSeq();
}

document.getElementById('qr-refresh').addEventListener('click', () => {
  state.qrNonce += 1;
  qrTtl = 30;
  document.getElementById('qr-ttl').textContent = String(qrTtl);
  renderQR();
});

document.getElementById('login-submit').addEventListener('click', () => {
  const user = document.getElementById('login-user').value || 'anonymous';
  state.loginStatus = `已提交(${user})`;
  document.getElementById('login-status').textContent = state.loginStatus;
  bumpSeq();
});

setInterval(() => {
  if (state.activeTab === 'qr') {
    qrTtl = qrTtl > 1 ? qrTtl - 1 : 30;
    document.getElementById('qr-ttl').textContent = String(qrTtl);
  }
}, 1000);

// --- 8. Tab 6: Resize hit-accuracy targets ---
document.querySelectorAll('.hit-target').forEach((btn) => {
  btn.addEventListener('click', (ev) => {
    const rect = btn.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const dx = Number((ev.clientX - cx).toFixed(1));
    const dy = Number((ev.clientY - cy).toFixed(1));
    btn.classList.toggle('hit');
    const rec = { id: btn.dataset.id, dx, dy, vp: `${window.innerWidth}x${window.innerHeight}` };
    state.hits.push(rec);
    document.getElementById('resize-last-hit').textContent = `${rec.id} (dx=${dx}, dy=${dy})`;
    bumpSeq();
  });
});

function rectCenter(selector) {
  const el = document.querySelector(selector);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width === 0 || r.height === 0) return null;
  return { cx: Math.round(r.left + r.width / 2), cy: Math.round(r.top + r.height / 2) };
}

// --- Global inspection hook for Playwright ground-truth checks ---
window.__v1TestState = () => ({
  ...state,
  viewport: { width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio },
  anchors: {
    pingBtn: rectCenter('#ping-target'),
    imeInput: rectCenter('#ime-input'),
    imeTextarea: rectCenter('#ime-textarea'),
    imeClear: rectCenter('#ime-clear'),
    scrollBox: rectCenter('#scroll-box'),
    mapStage: rectCenter('#map-stage'),
  },
  targets: [...document.querySelectorAll('.hit-target')].map((el) => {
    const r = el.getBoundingClientRect();
    return {
      id: el.dataset.id,
      cx: r.left + r.width / 2,
      cy: r.top + r.height / 2,
    };
  }),
});

window.__v1SwitchTab = switchTab;

// Init
updateViewportReadout();
renderBeacon();
renderQR();

const hashTab = new URLSearchParams(location.hash.replace(/^#/, '')).get('tab');
if (hashTab) switchTab(hashTab);
