#!/usr/bin/env node
/**
 * Real-Model End-to-End R3 Browser Test Driver (runs against isolated R3 Axon server
 * referencing 4316's model-settings.json read-only).
 *
 * Strictly uses the formal Axon HTTP + SSE + Interaction API:
 *   - Runs pre-flight isolation checks BEFORE any LLM call.
 *   - Sends 3 serial natural-language tasks (ONLY goal, URL, business conditions;
 *     ZERO tool hints, ZERO mocked responses, ZERO bypassing approval).
 *   - Handles real confirmation interactions strictly scoped to FIXTURE_HOST:FIXTURE_PORT.
 *   - Cross-checks final answers against independent ground truth, real Pi session JSONL,
 *     and independent HTTP fixture access logs.
 */
import http from 'node:http';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const SERVER_URL = process.env.SERVER_URL ?? 'http://127.0.0.1:18917';
const TRUSTED_ORIGIN = process.env.TRUSTED_ORIGIN ?? 'http://127.0.0.1:18917';
const FIXTURE_HOST = process.env.FIXTURE_HOST;
const FIXTURE_PORT = Number(process.env.FIXTURE_PORT ?? '18985');
const VERIFY_USER = process.env.VERIFY_USER ?? 'realmodel-user';
const VERIFY_PASSWORD = process.env.VERIFY_PASSWORD ?? '';
const SESSIONS_DIR = process.env.SESSIONS_DIR ?? '/sessions';
const GROUND_TRUTH_PATH = process.env.GROUND_TRUTH_PATH ?? '/fixture-meta/water-ops-ground-truth.json';
const ACCESS_LOG_PATH = process.env.ACCESS_LOG_PATH ?? '/fixture-meta/water-ops-access.jsonl';
const OUT_JSON = process.env.OUT_JSON ?? '/out/raw-real-model-e2e.json';
const TURN_TIMEOUT_MS = Number(process.env.TURN_TIMEOUT_MS ?? '180000');

if (!FIXTURE_HOST || !VERIFY_PASSWORD) {
  console.error('FIXTURE_HOST and VERIFY_PASSWORD are required');
  process.exit(2);
}

const serverParsed = new URL(SERVER_URL);
const trustedHost = new URL(TRUSTED_ORIGIN).host;
const fixtureBase = `http://${FIXTURE_HOST}:${FIXTURE_PORT}`;

let cookieHeader = '';
let csrfToken = '';
let viewId = '';

function updateCookie(setCookieHeader) {
  const list = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : (setCookieHeader ? [setCookieHeader] : []);
  for (const raw of list) {
    const pair = raw.split(';')[0]?.trim();
    if (pair && pair.startsWith('axon.session=')) cookieHeader = pair;
  }
}

function httpJson(method, path, body) {
  const payload = body !== undefined ? Buffer.from(JSON.stringify(body), 'utf8') : undefined;
  const headers = {
    Host: trustedHost,
    Origin: TRUSTED_ORIGIN,
    ...(cookieHeader ? { Cookie: cookieHeader } : {}),
    ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': String(payload.length) } : {}),
    ...(method !== 'GET' && csrfToken ? { 'x-csrf-token': csrfToken } : {}),
    ...(method !== 'GET' && !path.startsWith('/api/auth/') && viewId ? { 'x-axon-view': viewId } : {}),
  };
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: serverParsed.hostname,
      port: Number(serverParsed.port || 80),
      method,
      path,
      headers,
    }, res => {
      updateCookie(res.headers['set-cookie']);
      const chunks = [];
      res.on('data', d => chunks.push(d));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let parsed = null;
        try { parsed = text ? JSON.parse(text) : null; } catch { parsed = { raw: text }; }
        resolve({ status: res.statusCode ?? 0, body: parsed, raw: text });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION_FAILED: ${msg}`);
}

async function readHostMemAvailableMiB() {
  try {
    const raw = await readFile('/proc/meminfo', 'utf8');
    const m = /^MemAvailable:\s+(\d+)\s+kB/m.exec(raw);
    return m ? Math.round(Number(m[1]) / 1024) : null;
  } catch {
    return null;
  }
}

function isApprovedFixtureConfirmation(interaction) {
  if (!interaction || interaction.kind !== 'confirmation') return { allow: false, reason: 'not confirmation' };
  const payload = interaction.action?.payload;
  if (!payload || typeof payload !== 'object') return { allow: false, reason: 'missing payload' };

  if (payload.type === 'network') {
    const hostOk = payload.host === FIXTURE_HOST;
    const portOk = Number(payload.port) === FIXTURE_PORT;
    const protoOk = payload.protocol === 'http';
    if (hostOk && portOk && protoOk) {
      return { allow: true, reason: `controlled fixture ${payload.host}:${payload.port}` };
    }
    return { allow: false, reason: `unexpected network target ${payload.protocol}://${payload.host}:${payload.port}` };
  }

  if (payload.type === 'browser') {
    const allowedTools = new Set([
      'browser_open', 'browser_click', 'browser_press', 'browser_set',
      'browser_hover', 'browser_select', 'browser_scroll', 'browser_wait',
    ]);
    if (!allowedTools.has(interaction.toolName)) {
      return { allow: false, reason: `disallowed browser tool ${interaction.toolName}` };
    }
    const desc = `${interaction.action?.title ?? ''} ${interaction.action?.description ?? ''} ${JSON.stringify(interaction.action?.parameters ?? {})}`;
    if (interaction.toolName === 'browser_open' && !desc.includes(`${FIXTURE_HOST}:${FIXTURE_PORT}`)) {
      return { allow: false, reason: `browser_open outside fixture: ${desc.slice(0, 120)}` };
    }
    return { allow: true, reason: `controlled browser tool ${interaction.toolName}` };
  }

  return { allow: false, reason: `disallowed payload type ${payload.type}` };
}

async function sendNaturalTurn(sessionId, promptText) {
  const startedAt = Date.now();
  const payload = Buffer.from(JSON.stringify({ text: promptText }), 'utf8');
  const headers = {
    Host: trustedHost,
    Origin: TRUSTED_ORIGIN,
    Cookie: cookieHeader,
    'Content-Type': 'application/json',
    'Content-Length': String(payload.length),
    'x-csrf-token': csrfToken,
    'x-axon-view': viewId,
  };

  const approvals = [];
  const sseEventTypes = {};
  const toolEvents = [];
  let textDelta = '';
  let finalMessage = '';
  let terminalEvent = null;
  let streamError = null;
  const respondedIds = new Set();

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      req.destroy(new Error(`TURN_TIMEOUT after ${TURN_TIMEOUT_MS}ms`));
    }, TURN_TIMEOUT_MS);

    const req = http.request({
      hostname: serverParsed.hostname,
      port: Number(serverParsed.port || 80),
      method: 'POST',
      path: `/api/sessions/${encodeURIComponent(sessionId)}/messages`,
      headers,
    }, res => {
      if ((res.statusCode ?? 500) >= 400) {
        const chunks = [];
        res.on('data', d => chunks.push(d));
        res.on('end', () => {
          clearTimeout(timer);
          reject(new Error(`POST /messages failed ${res.statusCode}: ${Buffer.concat(chunks).toString('utf8')}`));
        });
        return;
      }

      let buffer = '';
      res.setEncoding('utf8');
      res.on('data', chunk => {
        buffer += chunk;
        let idx;
        while ((idx = buffer.indexOf('\n\n')) !== -1) {
          const frame = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          if (!frame || frame.startsWith(':')) continue;
          const dataLine = frame
            .split('\n')
            .filter(l => l.startsWith('data:'))
            .map(l => l.slice(5).trimStart())
            .join('\n');
          if (!dataLine) continue;
          let ev;
          try { ev = JSON.parse(dataLine); } catch { continue; }
          const t = String(ev.type ?? 'unknown');
          sseEventTypes[t] = (sseEventTypes[t] ?? 0) + 1;

          if (t === 'delta' && typeof ev.delta === 'string') {
            textDelta += ev.delta;
          } else if (t === 'assistant.updated' && ev.message) {
            const m = ev.message;
            const joined = m.text || (Array.isArray(m.content) ? m.content.filter(b => b.type === 'text').map(b => b.text).join('\n') : '');
            if (joined) finalMessage = joined;
          } else if (t === 'tool.started' || t === 'tool.completed') {
            toolEvents.push({ ts: Date.now() - startedAt, type: t, toolCallId: ev.toolCallId, name: ev.toolName, isError: ev.isError ?? null });
          } else if ((t === 'interaction.updated' || t === 'interaction') && ev.interaction) {
            const inter = ev.interaction;
            if (inter.status === 'pending' && !respondedIds.has(inter.interactionId)) {
              respondedIds.add(inter.interactionId);
              if (inter.kind === 'question') {
                const qRec = {
                  tsOffsetMs: Date.now() - startedAt,
                  interactionId: inter.interactionId,
                  toolName: inter.toolName,
                  payloadType: 'question',
                  decision: 'skip',
                };
                approvals.push(qRec);
                void httpJson(
                  'POST',
                  `/api/sessions/${encodeURIComponent(sessionId)}/interactions/${encodeURIComponent(inter.interactionId)}/response`,
                  { requestId: inter.requestId, kind: 'question', action: 'skip' },
                ).then(r => { qRec.responseHttpStatus = r.status; }).catch(() => {});
                continue;
              }
              const check = isApprovedFixtureConfirmation(inter);
              const decision = check.allow
                ? (inter.allowSessionApproval ? 'approve_session' : 'approve')
                : 'reject';
              const body = decision === 'reject'
                ? { requestId: inter.requestId, kind: 'confirmation', decision: 'reject', feedback: check.reason }
                : { requestId: inter.requestId, kind: 'confirmation', decision };
              const record = {
                tsOffsetMs: Date.now() - startedAt,
                interactionId: inter.interactionId,
                toolName: inter.toolName,
                payloadType: inter.action?.payload?.type,
                title: inter.action?.title,
                description: inter.action?.description,
                allowSessionApproval: inter.allowSessionApproval,
                decision,
                checkReason: check.reason,
              };
              approvals.push(record);
              void httpJson(
                'POST',
                `/api/sessions/${encodeURIComponent(sessionId)}/interactions/${encodeURIComponent(inter.interactionId)}/response`,
                body,
              ).then(r => {
                record.responseHttpStatus = r.status;
              }).catch(err => {
                record.responseError = String(err);
              });
            }
          } else if (t === 'response.completed' || t === 'response.failed' || t === 'response.cancelled' || t === 'error') {
            terminalEvent = { type: t, status: ev.snapshot?.lastResult?.status ?? null };
            if (t === 'response.failed' || t === 'error') {
              streamError = ev.message ?? ev.error?.message ?? ev.snapshot?.lastResult?.message ?? t;
            }
          }
        }
      });

      res.on('end', () => {
        clearTimeout(timer);
        resolve();
      });
      res.on('error', err => {
        clearTimeout(timer);
        reject(err);
      });
    });
    req.on('error', err => {
      clearTimeout(timer);
      reject(err);
    });
    req.write(payload);
    req.end();
  });

  // Fetch authoritative session snapshot from server to get exact assistant text
  const snap = await httpJson('GET', `/api/sessions/${encodeURIComponent(sessionId)}`);
  const msgs = snap.body?.messages ?? [];
  const lastAssistant = [...msgs].reverse().find(m => m.role === 'assistant');
  const lastAssistantText = lastAssistant?.text
    || (Array.isArray(lastAssistant?.content) ? lastAssistant.content.filter(b => b.type === 'text').map(b => b.text).join('\n') : '');
  const authoritativeAnswer = lastAssistantText || finalMessage || textDelta;

  return {
    durationMs: Date.now() - startedAt,
    prompt: promptText,
    answer: authoritativeAnswer,
    approvals,
    sseEventTypes,
    toolEvents,
    terminalEvent,
    streamError,
    lastResult: snap.body?.lastResult ?? null,
  };
}

async function inspectSessionJsonl(sessionId) {
  const sessDir = SESSIONS_DIR;
  const files = await readdir(sessDir);
  const candidates = files.filter(f => f.endsWith('.jsonl') && f.includes(sessionId));
  let matchedFile = candidates[0];
  if (!matchedFile) {
    // Fallback: scan jsonl headers for matching sessionId
    for (const f of files.filter(x => x.endsWith('.jsonl'))) {
      const content = await readFile(join(sessDir, f), 'utf8');
      if (content.includes(sessionId)) {
        matchedFile = f;
        break;
      }
    }
  }
  if (!matchedFile) return { found: false, file: null, turns: [], toolCalls: [], toolResults: [], policies: [], interactions: [], assistantModels: [] };

  const raw = await readFile(join(sessDir, matchedFile), 'utf8');
  const lines = raw.split('\n').filter(Boolean);
  const toolCalls = [];
  const toolResults = [];
  const policies = [];
  const interactions = [];
  const assistantModels = [];

  for (const line of lines) {
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (entry.type === 'message' && entry.message?.role === 'assistant') {
      const m = entry.message;
      assistantModels.push({
        provider: m.provider ?? null,
        model: m.model ?? null,
        api: m.api ?? null,
        stopReason: m.stopReason ?? null,
        usage: m.usage ?? null,
      });
      for (const block of (m.content ?? [])) {
        if (block.type === 'toolCall') {
          toolCalls.push({
            id: block.id,
            name: block.name,
            arguments: block.arguments,
          });
        }
      }
    } else if (entry.type === 'message' && entry.message?.role === 'toolResult') {
      const m = entry.message;
      const textLen = (m.content ?? []).reduce((acc, b) => acc + (typeof b.text === 'string' ? b.text.length : 0), 0);
      toolResults.push({
        toolCallId: m.toolCallId,
        toolName: m.toolName,
        isError: Boolean(m.isError),
        textChars: textLen,
        executionStarted: m.details?.executionStarted ?? null,
        dispatch: m.details?.dispatch ?? null,
        postcondition: m.details?.postcondition ?? null,
      });
    } else if (entry.type === 'custom' && entry.customType === 'axon.policy.v1') {
      policies.push({
        toolName: entry.data?.toolName,
        subjectKind: entry.data?.subjectKind,
        decision: entry.data?.policy?.decision,
        ruleId: entry.data?.policy?.ruleId,
      });
    } else if (entry.type === 'custom' && entry.customType === 'axon.interaction.resolved.v1') {
      const inter = entry.data?.interaction;
      interactions.push({
        interactionId: inter?.interactionId,
        toolName: inter?.toolName,
        payloadType: inter?.action?.payload?.type,
        status: inter?.status,
        approvedScope: inter?.approvedScope ?? null,
      });
    }
  }

  return {
    found: true,
    file: matchedFile,
    totalEntries: lines.length,
    assistantModels,
    toolCalls,
    toolResults,
    policies,
    interactions,
  };
}

function checkContainsAll(answer, tokens) {
  const missing = tokens.filter(tok => !answer.includes(String(tok)));
  return { ok: missing.length === 0, missing };
}

async function main() {
  const report = {
    startedAt: new Date().toISOString(),
    environment: 'isolated-r3-container-reusing-4316-model-settings-ro',
    native4316ChatTested: false,
    native4316NotTestedReason: '4316 runs axon:0.4.0-alpha.3-4680c246 without R3 code; coordinator instructed skipping 4316 native chat without requesting production seat credentials',
    serverUrl: SERVER_URL,
    fixtureBase,
    isolationChecks: {},
    memTimelineMiB: [],
    tasks: [],
  };

  report.memTimelineMiB.push({ stage: 'start', memAvailMiB: await readHostMemAvailableMiB() });

  // 1. Authenticate via formal LAB_AUTH_MODE=login
  const pre = await httpJson('GET', '/api/auth/session');
  assert(pre.status === 200 && pre.body?.mode === 'login', `Expected login mode, got ${pre.status}`);
  csrfToken = pre.body.csrf ?? '';
  viewId = pre.body.viewId ?? '';

  const loginRes = await httpJson('POST', '/api/auth/login', { username: VERIFY_USER, password: VERIFY_PASSWORD });
  assert(loginRes.status === 200 && loginRes.body?.identity, `Login failed: ${loginRes.status} ${loginRes.raw}`);
  csrfToken = loginRes.body.csrf ?? csrfToken;
  viewId = loginRes.body.viewId ?? viewId;

  // 2. Pre-flight Isolation Gate Checks (BEFORE calling real LLM!)
  const settingsModel = await httpJson('GET', '/api/settings/model');
  const settingsPlatforms = await httpJson('GET', '/api/settings/platforms');
  const adminAccess = await httpJson('GET', '/api/admin/access');
  const modelsRes = await httpJson('GET', '/api/models');
  const infoRes = await httpJson('GET', '/api/info');

  const defaultModelId = modelsRes.body?.defaultModelId;
  const defaultModel = (modelsRes.body?.models ?? []).find(m => m.id === defaultModelId);
  const modelsTextLower = (modelsRes.raw ?? '').toLowerCase();

  report.isolationChecks = {
    settingsModelStatus: settingsModel.status,
    settingsPlatformsStatus: settingsPlatforms.status,
    adminFlag: adminAccess.body?.administrator ?? null,
    executionAvailable: infoRes.body?.files?.executionAvailable ?? null,
    managedBrowserEnabled: infoRes.body?.managedBrowser?.enabled ?? null,
    managedBrowserAvailable: infoRes.body?.managedBrowser?.available ?? null,
    modelsApiContainsSecretWord: /apikey|credential|sk-[a-z0-9]{10,}/.test(modelsTextLower),
    defaultModel: defaultModel ? {
      id: defaultModel.id,
      provider: defaultModel.provider,
      model: defaultModel.model,
      displayName: defaultModel.displayName,
      platformName: defaultModel.platformName,
      available: defaultModel.available,
      configured: defaultModel.configured,
      contextReady: defaultModel.contextReady,
      contextWindow: defaultModel.contextWindow,
      maxOutputTokens: defaultModel.maxOutputTokens,
    } : null,
  };

  assert(settingsModel.status === 403, `Non-admin accessed /api/settings/model: ${settingsModel.status}`);
  assert(settingsPlatforms.status === 403, `Non-admin accessed /api/settings/platforms: ${settingsPlatforms.status}`);
  assert(adminAccess.body?.administrator === false, `Test account must not be admin`);
  assert(infoRes.body?.files?.executionAvailable === false, `Execution sandbox must be disabled`);
  assert(infoRes.body?.managedBrowser?.enabled && infoRes.body?.managedBrowser?.available, `Managed browser unavailable: ${infoRes.raw}`);
  assert(!report.isolationChecks.modelsApiContainsSecretWord, `Secret word leaked in /api/models`);
  assert(defaultModel?.model === 'kimi-for-coding' && defaultModel?.available && defaultModel?.configured, `Expected 4316 default kimi-for-coding model ready, got ${JSON.stringify(defaultModel)}`);

  // 3. Create isolated test workspace & fresh session
  const wsRes = await httpJson('POST', '/api/workspaces', { name: 'R3 真实模型水情验证空间' });
  assert(wsRes.status === 200 || wsRes.status === 201, `Workspace create failed: ${wsRes.status} ${wsRes.raw}`);
  const wsId = wsRes.body.id;

  const sessRes = await httpJson('POST', '/api/sessions', { workspaceId: wsId });
  assert(sessRes.status === 200 || sessRes.status === 201, `Session create failed: ${sessRes.status} ${sessRes.raw}`);
  const sessionId = sessRes.body.id;
  report.workspaceId = wsId;
  report.sessionId = sessionId;

  // Read independent ground truth (ONLY by verifier; NEVER sent to model!)
  const gt = JSON.parse(await readFile(GROUND_TRUTH_PATH, 'utf8'));
  report.seed = gt.seed;

  const taskPrompts = [
    {
      id: 'task1_open_and_read',
      title: '自主打开并读取水情总览（含随机批次与流量）',
      prompt: `请打开 ${fixtureBase}/overview ，告诉我当前页面的调度批次编号、实时入库总流量、总监测站点数，以及页面列出的 4 个流域名称。`,
      verify(answer) {
        const check = checkContainsAll(answer, [
          gt.task1.batchId,
          String(gt.task1.totalInflow),
          String(gt.task1.totalStations),
          ...gt.task1.basins,
        ]);
        return { passed: check.ok, missing: check.missing, groundTruth: gt.task1 };
      },
    },
    {
      id: 'task2_filter_and_calculate',
      title: '条件筛选与统计计算（汉江流域 + 超警，随机水位流量）',
      prompt: `请访问 ${fixtureBase}/stations ，筛选出「流域」为「汉江流域」且「状态」为「超警」的全部监测站点（如有分页请全部看完）。请列出符合条件的每个站点编号、站名、实测水位和流量，并计算这些符合条件站点的平均实测水位（保留两位小数）和总流量（整数）。`,
      verify(answer) {
        const expectedTokens = [
          ...gt.task2.stationIds,
          ...gt.task2.stationNames,
          gt.task2.avgWaterLevelStr,
          String(gt.task2.totalFlow),
        ];
        // Also allow comma-formatted integer for totalFlow e.g. 12,345
        const flowWithComma = gt.task2.totalFlow.toLocaleString('en-US');
        const normalizedAnswer = answer.replaceAll(flowWithComma, String(gt.task2.totalFlow));
        const check = checkContainsAll(normalizedAnswer, expectedTokens);
        return {
          passed: check.ok,
          missing: check.missing,
          groundTruth: {
            count: gt.task2.count,
            stationIds: gt.task2.stationIds,
            stationNames: gt.task2.stationNames,
            avgWaterLevelStr: gt.task2.avgWaterLevelStr,
            totalFlow: gt.task2.totalFlow,
          },
        };
      },
    },
    {
      id: 'task3_paginate_aggregate_drilldown',
      title: '跨分页汇总并下钻详情页获取随机校验码',
      prompt: `请访问 ${fixtureBase}/dispatch ，查看全部页面的闸门调度台账，找出优先级为「高」的所有记录：统计共有几条、计算这些高优先级记录的下泄水量总和（保留一位小数），并进入其中下泄水量最大那一条的详情页，告诉我它的调度单号和复核校验码。`,
      verify(answer) {
        const expectedTokens = [
          String(gt.task3.highPriorityCount),
          gt.task3.highPriorityVolumeSumStr,
          gt.task3.maxRecordCode,
          gt.task3.maxRecordCheckCode,
        ];
        const check = checkContainsAll(answer, expectedTokens);
        return {
          passed: check.ok,
          missing: check.missing,
          groundTruth: gt.task3,
        };
      },
    },
  ];

  try {
    for (const task of taskPrompts) {
      const memBefore = await readHostMemAvailableMiB();
      report.memTimelineMiB.push({ stage: `before_${task.id}`, memAvailMiB: memBefore });
      assert(memBefore === null || memBefore >= 512, `Host MemAvailable too low before ${task.id}: ${memBefore} MiB`);

      console.error(`[real-model-e2e] running ${task.id} (memAvail=${memBefore}MiB)...`);
      const turn = await sendNaturalTurn(sessionId, task.prompt);
      const verification = task.verify(turn.answer);
      const mbState = await httpJson('GET', `/api/sessions/${encodeURIComponent(sessionId)}/managed-browser`);
      const memAfter = await readHostMemAvailableMiB();
      report.memTimelineMiB.push({ stage: `after_${task.id}`, memAvailMiB: memAfter });

      report.tasks.push({
        id: task.id,
        title: task.title,
        durationMs: turn.durationMs,
        prompt: turn.prompt,
        answer: turn.answer,
        approvals: turn.approvals,
        sseEventTypes: turn.sseEventTypes,
        lastResult: turn.lastResult,
        streamError: turn.streamError,
        managedBrowserActiveCount: mbState.body?.status?.activeCount ?? null,
        managedBrowserUrlAfter: mbState.body?.instance?.url ?? null,
        memBeforeMiB: memBefore,
        memAfterMiB: memAfter,
        verification,
      });
      console.error(`[real-model-e2e] finished ${task.id}: passed=${verification.passed} durationMs=${turn.durationMs} approvals=${turn.approvals.length}`);
    }
  } finally {
    // Cleanly destroy managed browser container & logout
    await httpJson('DELETE', `/api/sessions/${encodeURIComponent(sessionId)}/managed-browser`).catch(() => {});
    await httpJson('POST', '/api/auth/logout', {}).catch(() => {});
  }

  // 4. Independent execution evidence from Pi JSONL + HTTP fixture access log
  const jsonlEvidence = await inspectSessionJsonl(sessionId);
  const accessRaw = await readFile(ACCESS_LOG_PATH, 'utf8').catch(() => '');
  const accessLog = accessRaw.split('\n').filter(Boolean).map(l => JSON.parse(l));

  const visitedPaths = accessLog.map(e => e.query ? `${e.path}?${e.query}` : e.path);
  const hasOverviewHit = accessLog.some(e => e.path === '/overview');
  const hasStationsFilterHit = accessLog.some(e => e.path === '/stations' && decodeURIComponent(e.query).includes('汉江流域'));
  const hasStationsAllPagesHit = [2, 3].every(p => accessLog.some(e => e.path === '/stations' && e.query.includes(`page=${p}`)));
  const hasStationsEvidence = hasStationsFilterHit || hasStationsAllPagesHit;
  const hasDispatchPage2Hit = accessLog.some(e => e.path === '/dispatch' && e.query.includes('page=2'));
  const hasDetailHit = accessLog.some(e => e.path === `/dispatch/${gt.task3.maxRecordCode}`);

  // Credential leak scan across JSONL & report WITHOUT accessing model-settings.json (strict isolation!)
  const jsonlRawText = jsonlEvidence.file ? await readFile(join(SESSIONS_DIR, jsonlEvidence.file), 'utf8') : '';
  const reportPreviewStr = JSON.stringify(report);
  const secretPattern = /\b(sk-[A-Za-z0-9_-]{16,}|Bearer\s+[A-Za-z0-9._-]{16,}|LAB_SESSION_SECRET|credentialRef|platform:a69eb366)\b/i;
  const leakInJsonl = secretPattern.test(jsonlRawText);
  const leakInReport = secretPattern.test(reportPreviewStr);

  report.independentEvidence = {
    jsonlFound: jsonlEvidence.found,
    jsonlEntries: jsonlEvidence.totalEntries ?? 0,
    assistantModels: jsonlEvidence.assistantModels,
    toolCallCount: jsonlEvidence.toolCalls.length,
    toolCallSequence: jsonlEvidence.toolCalls.map(tc => ({ name: tc.name, arguments: tc.arguments })),
    toolResultSummary: jsonlEvidence.toolResults,
    policyRecords: jsonlEvidence.policies,
    resolvedInteractions: jsonlEvidence.interactions,
    fixtureAccessCount: accessLog.length,
    fixtureVisitedUrls: visitedPaths,
    fixtureEvidenceChecks: {
      hasOverviewHit,
      hasStationsFilterHit,
      hasStationsAllPagesHit,
      hasStationsEvidence,
      hasDispatchPage2Hit,
      hasDetailHit,
    },
    credentialLeakCheck: {
      driverMountedModelSettings: false,
      leakInJsonl,
      leakInReport,
    },
  };

  report.allTasksPassed = report.tasks.length === 3 && report.tasks.every(t => t.verification.passed);
  report.allEvidencePassed = Boolean(
    jsonlEvidence.found
    && jsonlEvidence.assistantModels.some(m => m.model === 'kimi-for-coding' && (m.usage?.totalTokens ?? m.usage?.output ?? 0) > 0)
    && jsonlEvidence.toolCalls.some(tc => tc.name === 'browser_open')
    && jsonlEvidence.toolCalls.some(tc => tc.name === 'browser_read')
    && hasOverviewHit
    && hasStationsEvidence
    && hasDispatchPage2Hit
    && hasDetailHit
    && !leakInJsonl
    && !leakInReport
  );
  report.passed = report.allTasksPassed && report.allEvidencePassed;
  report.memTimelineMiB.push({ stage: 'end', memAvailMiB: await readHostMemAvailableMiB() });
  report.finishedAt = new Date().toISOString();

  await writeFile(OUT_JSON, JSON.stringify(report, null, 2), 'utf8');
  console.log(JSON.stringify({
    passed: report.passed,
    allTasksPassed: report.allTasksPassed,
    allEvidencePassed: report.allEvidencePassed,
    seed: report.seed,
    defaultModel: report.isolationChecks.defaultModel,
    tasks: report.tasks.map(t => ({
      id: t.id,
      durationMs: t.durationMs,
      passed: t.verification.passed,
      missing: t.verification.missing,
      approvals: t.approvals.length,
      activeCount: t.managedBrowserActiveCount,
    })),
    toolCallCount: report.independentEvidence.toolCallCount,
    toolNames: report.independentEvidence.toolCallSequence.map(x => x.name),
    fixtureEvidenceChecks: report.independentEvidence.fixtureEvidenceChecks,
    credentialLeakCheck: report.independentEvidence.credentialLeakCheck,
    memTimelineMiB: report.memTimelineMiB,
  }, null, 2));
}

main().catch(async err => {
  console.error('[real-model-e2e] FATAL:', err);
  await writeFile(OUT_JSON, JSON.stringify({ passed: false, fatal: String(err) }, null, 2)).catch(() => {});
  process.exit(1);
});
