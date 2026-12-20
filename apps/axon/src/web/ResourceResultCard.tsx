import { quoteSource } from './QuoteReferences';
import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { PublicMessage, SessionSnapshot } from '../contracts/index';
import { resourceResultValid, type ResourceResult } from '../contracts/resource-results';
import { useApi } from './api';
import { availabilityLabels, resourceRelationLabels } from './annotations/ResourceFields';
import { ResourceResultDetails, resourceResultPageSize } from './ResourceResultDetails';
import './resource-result.css';

export function resourceResultCandidate(messages: readonly PublicMessage[], resultRef: string, sessionId: string, requestId?: string) {
  const matches = messages.filter(message => message.role === 'tool' && message.toolStatus === 'completed' && !message.isError && !message.resultMissing
    && message.toolName === 'task_resource_query' && message.resourceResult?.resultRef === resultRef
    && message.resourceResult.owner?.sessionId === sessionId);
  return (matches.find(message => message.requestId === requestId) ?? matches[0])?.resourceResult;
}

type ReadView = { result?: ResourceResult; page: number; busy: boolean; error?: string };

/** Readers for the same fixed result share the latest authorization, page and pending request. */
function useResourceResultReads(sessionId: string) {
  const { api } = useApi();
  const pending = useRef(new Map<string, symbol>());
  const [views, setViews] = useState(new Map<string, ReadView & { api: typeof api; sessionId: string }>());
  useLayoutEffect(() => {
    const calls = pending.current;
    return () => calls.clear();
  }, [api, sessionId]);

  return useCallback((origin: ResourceResult) => {
    const key = origin.resultRef;
    const saved = views.get(key);
    const shown: ReadView = saved && saved.api === api && saved.sessionId === sessionId
      ? saved : { result: origin, page: 0, busy: false };
    async function readPage(page: number) {
      const token = Symbol();
      pending.current.set(key, token);
      const update = (view: ReadView) => setViews(previous => new Map(previous).set(key, { ...view, api, sessionId }));
      update({ result: shown.result, page: shown.page, busy: true });
      try {
        const snapshot = await api<SessionSnapshot>(`/api/sessions/${encodeURIComponent(sessionId)}`);
        if (pending.current.get(key) !== token) return;
        const current = snapshot.id === sessionId ? resourceResultCandidate(snapshot.messages, key, sessionId) : undefined;
        if (!resourceResultValid(current)) throw new Error('此结果已不可读取或不再获准展示。');
        const lastPage = Math.max(0, Math.ceil(current.items.length / resourceResultPageSize) - 1);
        update({ result: current, page: Math.max(0, Math.min(page, lastPage)), busy: false });
      } catch (error) {
        if (pending.current.get(key) !== token) return;
        update({ page: 0, busy: false, error: error instanceof Error ? error.message : '无法读取结果。' });
      }
    }
    return { ...shown, readPage };
  }, [api, sessionId, views]);
}

export type ResourceResultRead = ReturnType<typeof useResourceResultReads>;
const ResourceReadContext = createContext<ResourceResultRead | null>(null);

export function ResourceReadProvider({ sessionId, children }: { sessionId: string; children: ReactNode }) {
  const read = useResourceResultReads(sessionId);
  return <ResourceReadContext.Provider value={read}>{children}</ResourceReadContext.Provider>;
}
export function useResourceResultAccess(sessionId: string) {
  const shared = useContext(ResourceReadContext);
  // Standalone native tool cards also appear in the background job viewer.
  const local = useResourceResultReads(sessionId);
  return shared ?? local;
}

export function ResourceResultCard({ result }: { result: ResourceResult }) {
  const read = useResourceResultAccess(result.owner.sessionId);
  const view = read(result);
  const data = view.busy ? undefined : view.result;
  const title = result.delivery ? '读取已有资源结果' : result.parameters.operation === 'summarize' ? '资源统计结果' : '资源查询结果';

  return <section {...quoteSource({ type: 'result', title })} className="resource-result-card" aria-label="资源查询结果">
    <header>
      <strong>{title}</strong>
      <button type="button" disabled={view.busy} onClick={() => void view.readPage(view.page)}>重新读取此结果</button>
    </header>
    {view.busy && <p role="status">正在核对结果访问权限…</p>}
    {view.error && <p role="alert">{view.error}</p>}
    {data && <>
      <p className="resource-help">
        固定结果 · {data.schemaVersion === 4 ? '场景判断时间' : '统计时间'} {data.statisticsScope.at}。
        {data.schemaVersion === 4 && `实例 ${data.snapshotClock?.instanceId} · 实际生成时间 ${data.createdAt}。`}
        重新读取不会刷新来源或生成新结果。
      </p>
      <dl className="resource-statistics">
        <dt>统计范围内记录</dt><dd>{data.summary.recordCount} 条</dd>
        <dt>统计范围内条目</dt><dd>{data.summary.itemCount} 项</dd>
        <dt>实体数量</dt><dd>{data.summary.entityCount === null
          ? `未知（已识别 ${data.summary.knownEntityCount} 个实体）` : `${data.summary.entityCount} 个`}</dd>
        <dt>统计范围</dt><dd>
          {resourceRelationLabels[data.statisticsScope.relation]} · {availabilityLabels[data.statisticsScope.availability]}
          {data.parameters.operation === 'summarize' && data.parameters.spatialResultRef && ` · 空间位置：${data.parameters.position
            ? { interior: '范围内部', boundary: '范围边界', exterior: '范围外部' }[data.parameters.position] : '按所选空间结果集合统计'}`}
        </dd>
      </dl>
      <ResourceResultDetails result={data} page={view.page} busy={view.busy} onPage={view.readPage} />
    </>}
  </section>;
}
