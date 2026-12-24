/* ==========================================================================
   Axon Visual Redesign Review Studio — 9-Palette + Mix Tuner Controller
   ========================================================================== */
(function () {
  'use strict';

  const AXON_PATH =
    'M 186 20 C 164 20 153 42 144 68 C 131 107 122 131 100 148 C 84 160 67 165 52 171 C 32 179 20 195 20 216 C 20 243 38 261 64 261 C 88 261 106 243 112 212 C 115 194 119 176 126 162 C 160 159 206 167 233 182 C 247 190 252 201 268 201 C 286 201 299 188 299 170 C 299 155 291 147 276 141 C 251 131 240 109 231 82 C 220 50 217 20 186 20 Z M 129 154 C 141 132 164 104 188 104 C 205 102 220 112 230 130 C 236 140 238 150 230 156 C 218 167 175 152 129 154 Z';

  const SCHEMES = {
    d: {
      code: '方案 D',
      round: 2,
      short: '方案 D · 陶土暖砂 × 深炭黑',
      tagline: 'Claude / 现代人文建筑暖调',
      desc: '用温润纯净的画廊暖砂白（无绿偏色）配深炭黑与哑光陶土橘红，彻底告别传统科技蓝与旧绿灰，长时间阅读极度耐看、自带高级编辑感。',
      previewSwatches: ['#f5f2ec', '#ffffff', '#1c1917', '#c25934', '#1b1917'],
      mini: {
        light: { canvas: '#f5f2ec', surf: '#ffffff', ink: '#1c1917', btnBg: '#1c1917', btnFg: '#faf8f4', accentBg: 'rgba(194,89,52,0.12)', accentFg: '#9c4223' },
        dark: { canvas: '#12110f', surf: '#1b1917', ink: '#f2efe9', btnBg: '#f2efe9', btnFg: '#161412', accentBg: 'rgba(226,124,86,0.18)', accentFg: '#f29d7d' },
      },
      logoColors: { bg1: '#cf643d', bg2: '#a44423', fg: '#fffaf7', spark: '#ffd9c8', dot: false },
    },
    e: {
      code: '方案 E',
      round: 2,
      short: '方案 E · 钛灰 × 仪器琥珀金',
      tagline: '徕卡 / 航空驾驶舱精密仪器派',
      desc: '冷冽拉丝钛灰与深碳黑壳层，搭配克制的精密仪器琥珀金点睛；深色模式下呈现极强的夜间指挥台与工业级硬件质感，毫无人造 AI 浮夸味。',
      previewSwatches: ['#f2f3f5', '#ffffff', '#181b21', '#bd7300', '#15171c'],
      mini: {
        light: { canvas: '#f2f3f5', surf: '#ffffff', ink: '#121418', btnBg: '#181b21', btnFg: '#ffffff', accentBg: 'rgba(189,115,0,0.12)', accentFg: '#8f5500' },
        dark: { canvas: '#0d0e11', surf: '#15171c', ink: '#eff1f5', btnBg: '#f0f2f5', btnFg: '#111318', accentBg: 'rgba(240,170,40,0.18)', accentFg: '#f8c563' },
      },
      logoColors: { bg1: '#232832', bg2: '#111318', fg: '#ffffff', spark: '#f0aa28', dot: true },
    },
    f: {
      code: '方案 F',
      round: 2,
      short: '方案 F · 墨黑 × 雾紫黑曜',
      tagline: 'Linear / Raycast 现代旗舰派',
      desc: '零霓虹渐变、零紫色背景，用 96% 纯净无彩瓷白/黑曜石托住极克制的低饱和雾紫（Muted Iris），既保持顶级前沿 AI 气质，又沉着耐看。',
      previewSwatches: ['#f5f5f9', '#ffffff', '#16161f', '#5753d6', '#14141a'],
      mini: {
        light: { canvas: '#f5f5f9', surf: '#ffffff', ink: '#13131a', btnBg: '#16161f', btnFg: '#ffffff', accentBg: 'rgba(87,83,214,0.11)', accentFg: '#4541b5' },
        dark: { canvas: '#0c0c10', surf: '#14141a', ink: '#f0f0f7', btnBg: '#f2f2f8', btnFg: '#111118', accentBg: 'rgba(130,126,247,0.18)', accentFg: '#a7a4ff' },
      },
      logoColors: { bg1: '#5d59df', bg2: '#3935a3', fg: '#ffffff', spark: '#c8c6ff', dot: false },
    },
    g: {
      code: '方案 G',
      round: 2,
      short: '方案 G · 冰川瓷白 × 普鲁士蓝',
      tagline: '瑞士制表 / 现代海事 GIS 权威派',
      desc: '告别廉价亮科技蓝，选用沉静深邃的普鲁士深海蓝配冰川瓷白；兼顾极高的专业机构信任感、清透空间感与地图/数据的高对比可读性。',
      previewSwatches: ['#f3f6f9', '#ffffff', '#0f1e2e', '#1a4d82', '#121a24'],
      mini: {
        light: { canvas: '#f3f6f9', surf: '#ffffff', ink: '#0f1e2e', btnBg: '#163f6b', btnFg: '#ffffff', accentBg: 'rgba(26,77,130,0.10)', accentFg: '#133c67' },
        dark: { canvas: '#0b1017', surf: '#121a24', ink: '#ecf2f8', btnBg: '#3b7bc2', btnFg: '#ffffff', accentBg: 'rgba(92,160,230,0.18)', accentFg: '#88bef4' },
      },
      logoColors: { bg1: '#205994', bg2: '#0f2f54', fg: '#ffffff', spark: '#9ac9f7', dot: false },
    },
    h: {
      code: '方案 H',
      round: 2,
      short: '方案 H · 极粹瑞士黑白',
      tagline: 'Vercel / 瑞士平面绝对无彩派',
      desc: '界面壳层 100% 彻底去色相，只留黑白与精准灰阶；所有色彩全部让渡给真实业务数据（态势地图、席位状态、告警信号），最克制也最不过时。',
      previewSwatches: ['#f4f4f4', '#ffffff', '#525252', '#0a0a0a', '#121214'],
      mini: {
        light: { canvas: '#f4f4f4', surf: '#ffffff', ink: '#0a0a0a', btnBg: '#0a0a0a', btnFg: '#ffffff', accentBg: 'rgba(0,0,0,0.07)', accentFg: '#171717' },
        dark: { canvas: '#09090b', surf: '#121214', ink: '#fafafa', btnBg: '#fafafa', btnFg: '#09090b', accentBg: 'rgba(255,255,255,0.10)', accentFg: '#fafafa' },
      },
      logoColors: { bg1: '#1a1a1d', bg2: '#050507', fg: '#ffffff', spark: '#ffffff', dot: false },
    },
    i: {
      code: '方案 I',
      round: 2,
      short: '方案 I · 钢灰 × 冰川天青',
      tagline: '现代气象雷达 / 清冽空间感知派',
      desc: '彻底去除旧青绿里的发暗绿味，用高明度清冽冰川天青搭配冷静钢灰底色与碳黑主按钮，整体视觉轻盈、通透、极具空间信息现代感。',
      previewSwatches: ['#f3f6f8', '#ffffff', '#111b24', '#0284c7', '#121a22'],
      mini: {
        light: { canvas: '#f3f6f8', surf: '#ffffff', ink: '#0e1a24', btnBg: '#111b24', btnFg: '#ffffff', accentBg: 'rgba(2,132,199,0.10)', accentFg: '#0369a1' },
        dark: { canvas: '#0b1117', surf: '#121a22', ink: '#edf4fa', btnBg: '#f0f6fc', btnFg: '#0d151d', accentBg: 'rgba(56,189,248,0.17)', accentFg: '#7dd3fc' },
      },
      logoColors: { bg1: '#0ea5e9', bg2: '#0270ad', fg: '#ffffff', spark: '#bae6fd', dot: false },
    },
    a: {
      code: '首轮 A',
      round: 1,
      short: '方向 A · 极简墨黑 × 信号蓝',
      tagline: '首轮参考 · AffectUI 基准',
      desc: '纯中性黑/白壳层 + 经典信号蓝点缀。',
      previewSwatches: ['#f5f5f7', '#ffffff', '#141416', '#0066ff', '#161619'],
      mini: {
        light: { canvas: '#f5f5f7', surf: '#ffffff', ink: '#141416', btnBg: '#141416', btnFg: '#ffffff', accentBg: 'rgba(0,102,255,0.10)', accentFg: '#0052cc' },
        dark: { canvas: '#0e0e10', surf: '#161619', ink: '#f4f4f6', btnBg: '#f4f4f6', btnFg: '#111113', accentBg: 'rgba(77,148,255,0.16)', accentFg: '#7bb2ff' },
      },
      logoColors: { bg1: '#242428', bg2: '#111113', fg: '#ffffff', spark: '#4d94ff', dot: true },
    },
    b: {
      code: '首轮 B',
      round: 1,
      short: '方向 B · 中性灰 × 信号橙红',
      tagline: '首轮参考 · 强信号辨识',
      desc: '中性灰白壳层 + 醒目国际安全橙红。',
      previewSwatches: ['#f5f5f4', '#ffffff', '#171717', '#d9411f', '#18181a'],
      mini: {
        light: { canvas: '#f5f5f4', surf: '#ffffff', ink: '#171717', btnBg: '#171717', btnFg: '#ffffff', accentBg: 'rgba(217,65,31,0.10)', accentFg: '#b53214' },
        dark: { canvas: '#101011', surf: '#18181a', ink: '#f5f5f4', btnBg: '#f5f5f4', btnFg: '#121212', accentBg: 'rgba(242,100,68,0.16)', accentFg: '#ff8b70' },
      },
      logoColors: { bg1: '#e44b27', bg2: '#b83012', fg: '#ffffff', spark: '#ffd9ce', dot: false },
    },
    c: {
      code: '首轮 C',
      round: 1,
      short: '方向 C · 冷灰 × 电光钴靛',
      tagline: '首轮参考 · 强品牌蓝主按钮',
      desc: '冷灰底色 + 饱和电光钴靛主行动点。',
      previewSwatches: ['#f4f6f9', '#ffffff', '#0f172a', '#2d4de0', '#141822'],
      mini: {
        light: { canvas: '#f4f6f9', surf: '#ffffff', ink: '#0f172a', btnBg: '#2d4de0', btnFg: '#ffffff', accentBg: 'rgba(45,77,224,0.10)', accentFg: '#223ec2' },
        dark: { canvas: '#0d1017', surf: '#141822', ink: '#eef2f9', btnBg: '#5778ff', btnFg: '#ffffff', accentBg: 'rgba(108,139,255,0.18)', accentFg: '#93abff' },
      },
      logoColors: { bg1: '#3b5cf0', bg2: '#1f36b5', fg: '#ffffff', spark: '#b5c8ff', dot: false },
    },
    legacy: {
      code: '现状对照',
      round: 0,
      short: '现状对照 · 深松青 & 石纸灰',
      tagline: '主线当前配色（1px 实线与 40px 控件）',
      desc: '用于直观对照改动前的绿灰偏色与暗墨绿基调。',
      previewSwatches: ['#f4f5f2', '#ffffff', '#155e54', '#1e3b31', '#1b211e'],
      mini: {
        light: { canvas: '#f4f5f2', surf: '#ffffff', ink: '#161b18', btnBg: '#155e54', btnFg: '#ffffff', accentBg: '#e6f2ef', accentFg: '#0f4941' },
        dark: { canvas: '#0f1311', surf: '#1b211e', ink: '#edf2ef', btnBg: '#197366', btnFg: '#ffffff', accentBg: '#142d28', accentFg: '#52c4b0' },
      },
      logoColors: { bg1: '#1e3b31', bg2: '#1e3b31', fg: '#f8f9f6', spark: '#34d3b8', dot: false },
    },
  };

  const WB_ITEMS = [
    {
      id: 'w1', status: 'action', statusText: '待我处理', pillClass: 'pill-action',
      title: '核定 3 号储罐下风向 1.2 km 疏散点位与接驳路线', space: '金海石化储罐区泄漏处置',
      from: '总控指挥席 · 王强', to: '综合研判席 · 张林', updated: '4 分钟前', deadline: '今日 09:45',
      summary: '需结合最新东南风 4 级气象数据与港务公寓实际在寓人数，复核疏散优先级并形成可下发给通信保障席的最终清单。',
      files: [{ name: '下风向疏散点位清单_v2.xlsx', meta: '固定交付副本 · 128 KB' }, { name: '警戒扇区标注快照_v4.geojson', meta: '地图图层 · 42 KB' }],
    },
    {
      id: 'w2', status: 'action', statusText: '待我处理', pillClass: 'pill-action',
      title: '复核周边 4 个特勤站泡沫液补给调度顺序', space: '金海石化储罐区泄漏处置',
      from: '后勤保障席 · 陈越', to: '综合研判席 · 张林', updated: '16 分钟前', deadline: '今日 10:00',
      summary: '海湾二路东段施工限行，请确认化工特勤一站与临港二站增援车队是否统一切换至滨海东门上风向通道。',
      files: [{ name: '特勤站战备泡沫储备台账.csv', meta: '参考资料 · 64 KB' }],
    },
    {
      id: 'w3', status: 'wait', statusText: '等待对方', pillClass: 'pill-wait',
      title: '石化北门及港城大道立交道路封控回执', space: '金海石化储罐区泄漏处置',
      from: '综合研判席 · 张林', to: '通信保障席 · 李明', updated: '22 分钟前', deadline: '今日 09:50',
      summary: '已附封控点坐标与语音播报提纲，等待交警协同回执后在态势地图同步封闭路段状态。',
      files: [{ name: '封控点坐标与播报口径.md', meta: '固定交付副本 · 18 KB' }],
    },
    {
      id: 'w4', status: 'review', statusText: '已提交审核', pillClass: 'pill-review',
      title: '滨海隧道追尾救援排烟方案与医疗通道评估', space: '滨海隧道多车追尾救援',
      from: '综合研判席 · 张林', to: '总控指挥席 · 王强', updated: '1 小时前', deadline: '今日 10:30',
      summary: '已完成南北向射流风机联动策略与救护车应急通道测算，提交总控席最终验收。',
      files: [{ name: '隧道排烟与医疗联动方案.pdf', meta: '交付成果 · 842 KB' }],
    },
    {
      id: 'w5', status: 'done', statusText: '已完成', pillClass: 'pill-done',
      title: '初报警情多源信息清洗与储罐基础档案核验', space: '金海石化储罐区泄漏处置',
      from: '信息初析席 · 周宁', to: '综合研判席 · 张林', updated: '2 小时前', deadline: '已完成',
      summary: '已确认 3 号储罐介质为液化石油气（设计容积 2000 m³，当前液位 62%），相关档案已入库任务资料区。',
      files: [{ name: '3号储罐基础档案摘录.pdf', meta: '已归档 · 310 KB' }],
    },
  ];

  const SESSIONS = {
    s1: '下风向疏散范围与堵漏调度',
    s2: '周边特勤站泡沫液补给核查',
    s3: '初报态势摘要与警情核对',
    s4: '排烟通道评估与医疗联动',
    s5: '危化品专家提示词修订草稿',
  };

  const TOKEN_SPECS = [
    { label: '画布底色 Canvas', varName: '--canvas' },
    { label: '主表面 Surface', varName: '--surface' },
    { label: '次表面 Subtle', varName: '--surface-subtle' },
    { label: '主文字 Ink', varName: '--ink' },
    { label: '次文字 Ink-2', varName: '--ink-2' },
    { label: '弱文字 Muted', varName: '--ink-muted' },
    { label: '主操作按钮 Primary', varName: '--primary' },
    { label: '品牌强调色 Brand', varName: '--brand' },
    { label: '品牌浅底 Brand Soft', varName: '--brand-soft' },
    { label: '待我处理 Action', varName: '--tone-action-dot' },
    { label: '等待对方 Wait', varName: '--tone-wait-dot' },
    { label: '待验收 Review', varName: '--tone-review-dot' },
    { label: '成功 Success', varName: '--tone-success-dot' },
    { label: '异常 Danger', varName: '--tone-danger-dot' },
    { label: '图表色 1 Chart-1', varName: '--chart-1' },
    { label: '图表色 2 Chart-2', varName: '--chart-2' },
    { label: '图表色 3 Chart-3', varName: '--chart-3' },
    { label: '图表色 4 Chart-4', varName: '--chart-4' },
    { label: '地图固定 · 畅通', varName: '--biz-road-open' },
    { label: '地图固定 · 限行', varName: '--biz-road-restricted' },
    { label: '地图固定 · 封闭', varName: '--biz-road-closed' },
    { label: '地图固定 · 警戒区', varName: '--biz-area' },
  ];

  const root = document.documentElement;
  let currentScheme = 'd';
  let currentMode = 'light';
  let currentView = 'workspace';
  let surfaceOverride = 'default';
  let ctaOverride = 'default';
  let customBrandHex = null;
  let wbFilter = 'all';
  let selectedWbId = 'w1';
  let toastTimer = null;

  function showToast(msg) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('is-visible'), 1800);
  }

  function hexToRgb(hex) {
    const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
    if (!m) return { r: 20, g: 20, b: 22 };
    return { r: parseInt(m[1], 16), g: parseInt(m[2], 16), b: parseInt(m[3], 16) };
  }

  function shiftHex(hex, amount) {
    const { r, g, b } = hexToRgb(hex);
    const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
    const toHex = (v) => clamp(v).toString(16).padStart(2, '0');
    return `#${toHex(r + amount)}${toHex(g + amount)}${toHex(b + amount)}`;
  }

  function clearCustomBrandVars() {
    ['--brand', '--brand-hover', '--brand-soft', '--brand-soft-strong', '--brand-ink', '--focus-ring', '--chart-1'].forEach((k) => {
      root.style.removeProperty(k);
    });
  }

  function applyCustomBrand(hex) {
    if (!hex) {
      clearCustomBrandVars();
      return;
    }
    const { r, g, b } = hexToRgb(hex);
    const isDark = currentMode === 'dark';
    const effective = isDark ? shiftHex(hex, 36) : hex;
    root.style.setProperty('--brand', effective);
    root.style.setProperty('--brand-hover', shiftHex(effective, isDark ? 18 : -18));
    root.style.setProperty('--brand-soft', `rgb(${r} ${g} ${b} / ${isDark ? 0.17 : 0.10})`);
    root.style.setProperty('--brand-soft-strong', `rgb(${r} ${g} ${b} / ${isDark ? 0.26 : 0.17})`);
    root.style.setProperty('--brand-ink', isDark ? shiftHex(hex, 64) : shiftHex(hex, -22));
    root.style.setProperty('--focus-ring', `rgb(${r} ${g} ${b} / ${isDark ? 0.34 : 0.24})`);
    root.style.setProperty('--chart-1', effective);
  }

  function makeLogoSvg(schemeKey, size, overrideHex) {
    const base = SCHEMES[schemeKey].logoColors;
    const c = overrideHex
      ? { bg1: shiftHex(overrideHex, 12), bg2: shiftHex(overrideHex, -26), fg: '#ffffff', spark: '#ffffff', dot: false }
      : base;
    const gid = `lg-${schemeKey}-${size}-${Math.random().toString(36).slice(2, 6)}`;
    const radius = Math.round(size * 0.24);
    const darkBorder = schemeKey === 'h' ? 'stroke="rgba(255,255,255,0.18)" stroke-width="14"' : '';
    return `
      <svg class="axon-logo-svg" style="width:${size}px;height:${size}px;border-radius:${radius}px" viewBox="0 0 512 512" aria-hidden="true">
        <defs>
          <linearGradient id="${gid}" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="${c.bg1}"/>
            <stop offset="100%" stop-color="${c.bg2}"/>
          </linearGradient>
        </defs>
        <rect width="512" height="512" rx="112" fill="url(#${gid})" ${darkBorder}/>
        <g transform="translate(60.8 85.2) scale(1.22)">
          <path d="${AXON_PATH}" fill="${c.fg}" fill-rule="evenodd"/>
          ${c.dot ? `<circle cx="267" cy="170" r="24" fill="${c.spark}"/>` : ''}
        </g>
      </svg>`;
  }

  function renderBrandMarks() {
    document.querySelectorAll('.js-brand-mark').forEach((slot) => {
      const size = Number(slot.dataset.size || 24);
      slot.innerHTML = makeLogoSvg(currentScheme, size, customBrandHex);
    });
  }

  function buildCompareCardHtml(key) {
    const s = SCHEMES[key];
    const m = s.mini[currentMode];
    const isCur = currentScheme === key && !customBrandHex;
    return `
      <article class="compare-card${isCur ? ' is-current' : ''}" data-pick-scheme-card="${key}" tabindex="0" role="button">
        <div class="compare-card-top">
          ${makeLogoSvg(key, 32)}
          <div>
            <strong>${s.short}</strong>
            <span>${s.tagline}</span>
          </div>
          ${isCur ? '<span class="compare-card-badge">当前</span>' : ''}
        </div>
        <div class="mini-ui-preview" style="background:${m.canvas}">
          <div class="mini-ui-side">
            <span style="background:${m.ink}"></span>
            <span style="background:${m.ink}"></span>
            <span style="background:${m.ink}"></span>
          </div>
          <div class="mini-ui-main" style="background:${m.surf};color:${m.ink}">
            <div class="mini-ui-line">
              <span class="mini-ui-chip" style="background:${m.accentBg};color:${m.accentFg}">研判引用</span>
              <span class="mini-ui-chip" style="background:${m.accentBg};color:${m.accentFg}">Agent</span>
            </div>
            <div class="mini-ui-line">
              <span style="font-size:9px;opacity:.55">下风向 1.2 km</span>
              <span class="mini-ui-btn" style="background:${m.btnBg};color:${m.btnFg}">批准分派</span>
            </div>
          </div>
        </div>
        <p>${s.desc}</p>
        <div class="compare-swatches">
          ${s.previewSwatches.map((hex) => `<i style="background:${hex}" title="${hex}"></i>`).join('')}
        </div>
      </article>`;
  }

  function renderCompareCards() {
    const gridNew = document.getElementById('compare-grid-new');
    const gridPrev = document.getElementById('compare-grid-prev');
    if (gridNew) gridNew.innerHTML = ['d', 'e', 'f', 'g', 'h', 'i'].map(buildCompareCardHtml).join('');
    if (gridPrev) gridPrev.innerHTML = ['a', 'b', 'c'].map(buildCompareCardHtml).join('');

    document.querySelectorAll('[data-pick-scheme-card]').forEach((card) => {
      const pick = () => setScheme(card.dataset.pickSchemeCard);
      card.addEventListener('click', pick);
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          pick();
        }
      });
    });
  }

  function renderLogoGrid() {
    const grid = document.getElementById('logo-grid');
    if (!grid) return;
    const scheme = SCHEMES[currentScheme];
    const tag = customBrandHex ? `自定义试色 ${customBrandHex}` : scheme.code;
    grid.innerHTML = `
      <div class="logo-tile on-light">
        <div class="logo-lockup">${makeLogoSvg(currentScheme, 44, customBrandHex)}<span class="logo-lockup-text">Axon</span></div>
        <div class="logo-sizes">${makeLogoSvg(currentScheme, 36, customBrandHex)}${makeLogoSvg(currentScheme, 28, customBrandHex)}${makeLogoSvg(currentScheme, 20, customBrandHex)}</div>
        <small>浅色纯白表面 · ${tag}</small>
      </div>
      <div class="logo-tile on-dark">
        <div class="logo-lockup">${makeLogoSvg(currentScheme, 44, customBrandHex)}<span class="logo-lockup-text">Axon</span></div>
        <div class="logo-sizes">${makeLogoSvg(currentScheme, 36, customBrandHex)}${makeLogoSvg(currentScheme, 28, customBrandHex)}${makeLogoSvg(currentScheme, 20, customBrandHex)}</div>
        <small>深色纯碳表面 · ${tag}</small>
      </div>
      <div class="logo-tile on-canvas">
        <div class="logo-lockup">
          ${makeLogoSvg(currentScheme, 44, customBrandHex)}
          <div>
            <div class="logo-lockup-text" style="font-size:16px">Axon 指挥研判台</div>
            <small style="display:block;margin-top:2px">${scheme.tagline}</small>
          </div>
        </div>
        <small>当前画布与主题下的真实组合呈现</small>
      </div>`;
  }

  function renderSwatches() {
    const grid = document.getElementById('swatch-grid');
    if (!grid) return;
    const cs = getComputedStyle(root);
    grid.innerHTML = TOKEN_SPECS.map((t) => {
      const val = cs.getPropertyValue(t.varName).trim();
      return `
        <button type="button" class="swatch-card" data-copy="${val}" title="点击复制 ${val}">
          <div class="swatch-chip" style="background:${val}"></div>
          <div class="swatch-info"><strong>${t.label}</strong><code>${val}</code></div>
        </button>`;
    }).join('');
    grid.querySelectorAll('[data-copy]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = btn.dataset.copy;
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(val).catch(() => {});
        showToast(`已复制色值：${val}`);
      });
    });
  }

  function renderWorkbench() {
    const listEl = document.getElementById('wb-items');
    const detailBody = document.getElementById('wb-detail-body');
    const detailPill = document.getElementById('wb-detail-pill');
    const detailSpace = document.getElementById('wb-detail-space');
    if (!listEl || !detailBody) return;

    const filtered = wbFilter === 'all' ? WB_ITEMS : WB_ITEMS.filter((i) => i.status === wbFilter);
    if (!filtered.some((i) => i.id === selectedWbId) && filtered.length) selectedWbId = filtered[0].id;

    listEl.innerHTML = filtered
      .map(
        (item) => `
        <button type="button" class="wb-row${item.id === selectedWbId ? ' is-selected' : ''}" data-wb-id="${item.id}">
          <div class="wb-row-top">
            <span class="pill ${item.pillClass}"><span class="dot"></span>${item.statusText}</span>
            <span class="tabular" style="font-size:11px;color:var(--ink-faint)">${item.updated}</span>
          </div>
          <div class="wb-row-title">${item.title}</div>
          <div class="wb-row-meta"><span>${item.space}</span><span>·</span><span>${item.from}</span></div>
        </button>`
      )
      .join('');

    listEl.querySelectorAll('[data-wb-id]').forEach((row) => {
      row.addEventListener('click', () => {
        selectedWbId = row.dataset.wbId;
        renderWorkbench();
      });
    });

    const active = WB_ITEMS.find((i) => i.id === selectedWbId) || WB_ITEMS[0];
    detailPill.innerHTML = `<span class="pill ${active.pillClass}"><span class="dot"></span>${active.statusText}</span>`;
    detailSpace.textContent = active.space;
    detailBody.innerHTML = `
      <h2 class="wb-detail-h">${active.title}</h2>
      <div class="meta-strip">
        <div class="meta-cell"><label>发起席位</label><strong>${active.from}</strong></div>
        <div class="meta-cell"><label>办理席位</label><strong>${active.to}</strong></div>
        <div class="meta-cell"><label>最近更新</label><strong class="tabular">${active.updated}</strong></div>
        <div class="meta-cell"><label>期望时限</label><strong class="tabular">${active.deadline}</strong></div>
      </div>
      <div class="msg-prose"><p style="font-size:12px;color:var(--ink-muted);margin-bottom:4px">任务说明</p><p>${active.summary}</p></div>
      <div class="deliverable-list">
        <span style="font-size:12px;color:var(--ink-muted);margin-bottom:2px">关联固定副本与图层</span>
        ${active.files
          .map(
            (f) => `
          <div class="deliverable-row">
            <div class="deliverable-info">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/></svg>
              <div><strong>${f.name}</strong><span style="display:block">${f.meta}</span></div>
            </div>
            <button type="button" class="btn btn-xs">预览</button>
          </div>`
          )
          .join('')}
      </div>`;
  }

  function syncUI() {
    root.setAttribute('data-scheme', currentScheme);
    root.setAttribute('data-mode', currentMode);
    if (surfaceOverride === 'default') root.removeAttribute('data-surface-override');
    else root.setAttribute('data-surface-override', surfaceOverride);
    if (ctaOverride === 'default') root.removeAttribute('data-cta-override');
    else root.setAttribute('data-cta-override', ctaOverride);
    applyCustomBrand(customBrandHex);

    document.querySelectorAll('[data-pick-scheme]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.pickScheme === currentScheme));
    });
    document.querySelectorAll('[data-pick-view]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.pickView === currentView));
    });
    document.querySelectorAll('.view-panel').forEach((panel) => {
      panel.classList.toggle('is-active', panel.dataset.view === currentView);
    });
    document.querySelectorAll('[data-surface-pick]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.surfacePick === surfaceOverride));
    });
    document.querySelectorAll('[data-cta-pick]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.ctaPick === ctaOverride));
    });

    const summary = document.getElementById('scheme-summary');
    const suffix = customBrandHex ? ` · 自定义 ${customBrandHex}` : '';
    if (summary) summary.textContent = SCHEMES[currentScheme].short + suffix;

    const auditTitle = document.getElementById('audit-title');
    const auditDesc = document.getElementById('audit-desc');
    if (auditTitle) auditTitle.textContent = SCHEMES[currentScheme].short + suffix;
    if (auditDesc) auditDesc.textContent = SCHEMES[currentScheme].desc;

    const modeIcon = document.getElementById('mode-icon');
    const modeLabel = document.getElementById('mode-label');
    if (modeIcon) modeIcon.textContent = currentMode === 'dark' ? '☾' : '☀';
    if (modeLabel) modeLabel.textContent = currentMode === 'dark' ? '深色' : '浅色';

    renderBrandMarks();
    renderCompareCards();
    renderLogoGrid();
    requestAnimationFrame(renderSwatches);
  }

  function setScheme(next) {
    if (!SCHEMES[next]) return;
    currentScheme = next;
    customBrandHex = null;
    syncUI();
  }

  function setView(next) {
    currentView = next;
    syncUI();
  }

  function toggleMode() {
    currentMode = currentMode === 'light' ? 'dark' : 'light';
    syncUI();
  }

  document.querySelectorAll('[data-pick-scheme]').forEach((btn) => {
    btn.addEventListener('click', () => setScheme(btn.dataset.pickScheme));
  });
  document.querySelectorAll('[data-pick-view]').forEach((btn) => {
    btn.addEventListener('click', () => setView(btn.dataset.pickView));
  });
  document.querySelectorAll('[data-jump-view]').forEach((btn) => {
    btn.addEventListener('click', () => setView(btn.dataset.jumpView));
  });
  document.getElementById('mode-toggle')?.addEventListener('click', toggleMode);

  // Mix-and-match tuner popover
  const tunerToggle = document.getElementById('tuner-toggle');
  const tunerPopover = document.getElementById('tuner-popover');
  tunerToggle?.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = tunerPopover.classList.toggle('is-open');
    tunerToggle.setAttribute('aria-expanded', String(open));
  });
  document.addEventListener('click', (e) => {
    if (!tunerPopover?.classList.contains('is-open')) return;
    if (!tunerPopover.contains(e.target) && e.target !== tunerToggle) {
      tunerPopover.classList.remove('is-open');
      tunerToggle?.setAttribute('aria-expanded', 'false');
    }
  });
  document.querySelectorAll('[data-surface-pick]').forEach((btn) => {
    btn.addEventListener('click', () => {
      surfaceOverride = btn.dataset.surfacePick;
      syncUI();
    });
  });
  document.querySelectorAll('[data-cta-pick]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ctaOverride = btn.dataset.ctaPick;
      syncUI();
    });
  });
  const customInput = document.getElementById('custom-brand-color');
  customInput?.addEventListener('input', (e) => {
    customBrandHex = e.target.value;
    syncUI();
  });
  document.querySelectorAll('[data-preset-hex]').forEach((btn) => {
    btn.addEventListener('click', () => {
      customBrandHex = btn.dataset.presetHex;
      if (customInput) customInput.value = customBrandHex;
      syncUI();
      showToast(`已试色品牌主色：${customBrandHex}`);
    });
  });
  document.getElementById('tuner-reset')?.addEventListener('click', () => {
    surfaceOverride = 'default';
    ctaOverride = 'default';
    customBrandHex = null;
    syncUI();
    showToast('已恢复方案默认配色');
  });

  // Keyboard shortcuts: 1-6 for D-I, 0 for legacy, D for Dark/Light
  document.addEventListener('keydown', (e) => {
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const keyMap = { '1': 'd', '2': 'e', '3': 'f', '4': 'g', '5': 'h', '6': 'i', '0': 'legacy' };
    if (keyMap[e.key]) setScheme(keyMap[e.key]);
    else if (e.key === 'd' || e.key === 'D') toggleMode();
    else if (e.key === 'Escape' && tunerPopover?.classList.contains('is-open')) {
      tunerPopover.classList.remove('is-open');
      tunerToggle?.setAttribute('aria-expanded', 'false');
    }
  });

  // Trace accordion
  document.querySelectorAll('.trace-trigger').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = btn.closest('.trace-item');
      const open = item.classList.toggle('is-open');
      btn.setAttribute('aria-expanded', String(open));
    });
  });

  // Sidebar sessions
  document.querySelectorAll('.session-row').forEach((row) => {
    row.addEventListener('click', () => {
      document.querySelectorAll('.session-row').forEach((r) => r.classList.remove('is-selected'));
      row.classList.add('is-selected');
      const titleEl = document.getElementById('active-session-title');
      if (titleEl && SESSIONS[row.dataset.session]) titleEl.textContent = SESSIONS[row.dataset.session];
    });
  });

  // HITL state demo
  const hitlCard = document.getElementById('hitl-card');
  const hitlPill = document.getElementById('hitl-status-pill');
  const hitlHint = document.getElementById('hitl-hint');
  function setHitlState(state) {
    hitlCard.classList.remove('is-approved', 'is-rejected');
    if (state === 'approved') {
      hitlCard.classList.add('is-approved');
      hitlPill.className = 'pill pill-success';
      hitlPill.innerHTML = '<span class="dot"></span>已批准并分派';
      hitlHint.textContent = '已投递至「通信保障席」待办 · 可再次点击切换演示状态';
      showToast('已模拟批准分派任务');
    } else if (state === 'rejected') {
      hitlCard.classList.add('is-rejected');
      hitlPill.className = 'pill pill-danger';
      hitlPill.innerHTML = '<span class="dot"></span>已退回修改';
      hitlHint.textContent = '已退回智能体修订方案 · 可点击“批准并分派”恢复';
      showToast('已模拟退回修改');
    }
  }
  document.getElementById('hitl-approve')?.addEventListener('click', () => setHitlState('approved'));
  document.getElementById('hitl-reject')?.addEventListener('click', () => setHitlState('rejected'));

  // Map layers & split width
  document.querySelectorAll('[data-map-layer]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.getAttribute('aria-pressed') !== 'true';
      btn.setAttribute('aria-pressed', String(next));
      const layer = document.getElementById(btn.dataset.mapLayer);
      if (layer) layer.style.display = next ? '' : 'none';
    });
  });
  const mapPane = document.getElementById('map-pane');
  const mapWidthBtn = document.getElementById('map-width-btn');
  function toggleMapWidth() {
    const narrow = mapPane.classList.toggle('is-narrow');
    mapWidthBtn?.setAttribute('aria-pressed', String(narrow));
    showToast(narrow ? '已切换至窄地图分屏（31%）' : '已恢复标准地图分屏（42%）');
  }
  mapWidthBtn?.addEventListener('click', toggleMapWidth);
  document.getElementById('toggle-map-width')?.addEventListener('click', toggleMapWidth);

  // Workbench filters
  document.querySelectorAll('[data-wb-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      wbFilter = btn.dataset.wbFilter;
      document.querySelectorAll('[data-wb-filter]').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
      renderWorkbench();
    });
  });

  document.getElementById('demo-send-btn')?.addEventListener('click', () => showToast('预览演示：当前处于视觉审核模式'));
  document.getElementById('demo-new-chat')?.addEventListener('click', () => showToast('预览演示：新建对话按钮交互态正常'));

  renderWorkbench();
  syncUI();
})();
