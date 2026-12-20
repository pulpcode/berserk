import { quoteSource } from '../QuoteReferences';
import { Fragment, lazy, memo, Suspense, useMemo, useRef, useState } from 'react';
import { isUiRenderArtifact, type UiRenderArtifact } from '../../contracts/ui-render';
import type { ResultDatasetV1 } from '../../contracts/result-dataset';
import { resourceResultValid, type ResourceResult, type ResourceSummary } from '../../contracts/resource-results';
import { resourceResultCandidate, useResourceResultAccess, type ResourceResultRead } from '../ResourceResultCard';
import { ResourceResultDetails, ResourceResultSources } from '../ResourceResultDetails';
import { availabilityLabels, resourceRelationLabels } from '../annotations/ResourceFields';
import { evidenceMessages, type EvidencePrefix } from '../chat-evidence';
import { datasetFromEvidence } from './dataset-evidence';
import { ResultDatasetTable } from './ResultDatasetTable';
import { loadDatasetChart, loadResourceBar } from './chart-loaders';
import './result-ui.css';

const ResourceBar = lazy(loadResourceBar);
const ResultDatasetChart = lazy(loadDatasetChart);
const sourceLabels = { user_provided: '用户提供', demo: '演示数据', estimate: '估算预测', context_summary: '上下文整理' };

function ResourceMetrics({ summary }: { summary: ResourceSummary }) {
  return <dl className="chat-result-ui-metrics">
    <div><dt>记录数</dt><dd>{summary.recordCount}<span> 条</span></dd></div>
    <div><dt>条目数</dt><dd>{summary.itemCount}<span> 项</span></dd></div>
    <div><dt>实体数量</dt><dd>{summary.entityCount === null ? '未知' : <>{summary.entityCount}<span> 个</span></>}
      {summary.entityCount === null && <small>已识别 {summary.knownEntityCount} 个</small>}
    </dd></div>
  </dl>;
}

function ResourceResultView({ section, read }: { section: 'sources' | 'details'; read: ReturnType<ResourceResultRead> }) {
  const [visibility, setVisibility] = useState<'closed' | 'checking' | 'open'>('closed');
  const opening = useRef(0);
  const { busy, error, page, readPage, result } = read;

  return <details className="chat-result-ui-disclosure" data-resource-section={section}
    onToggle={event => {
      if (event.target !== event.currentTarget) return;
      const expanded = event.currentTarget.open;
      const current = ++opening.current;
      setVisibility(expanded ? 'checking' : 'closed');
      if (expanded) void readPage(page).then(() => {
        if (opening.current === current) setVisibility('open');
      });
    }}>
    <summary>{section === 'sources' ? '查看来源与覆盖' : '查看资源明细与依据'}</summary>
    {visibility !== 'closed' && busy && <p className="chat-result-ui-notice" role="status">正在读取结果…</p>}
    {visibility === 'open' && error && <div className="chat-result-ui-read-error">
      <p className="chat-result-ui-notice" role="alert">{error}</p>
      <button type="button" onClick={() => void readPage(page)}>重新读取</button>
    </div>}
    {visibility === 'open' && result && (section === 'sources'
      ? <ResourceResultSources result={result} compact />
      : <ResourceResultDetails result={result} page={page} busy={busy} onPage={readPage} compact />)}
  </details>;
}

function ResourceResultScope({ result, compact }: { result: ResourceResult; compact: boolean }) {
  const { relation, availability, at } = result.statisticsScope;
  const incompleteSources = result.coverage.filter(source => source.status !== 'complete').length;
  const spatial = result.parameters.operation === 'summarize' && result.parameters.spatialResultRef
    ? (result.parameters.position ? { interior: '范围内部', boundary: '范围边界', exterior: '范围外部' }[result.parameters.position] : '所选空间结果集合')
    : null;
  const coverage = [
    incompleteSources > 0 && `来源覆盖不完整（${incompleteSources}/${result.coverage.length}）`,
    relation !== 'all' && result.relationshipCoverage.status === 'partial' && '任务关系仅部分覆盖',
    result.spatialCoverage?.status === 'partial' && `${result.spatialCoverage.unclassified?.length ?? 0} 项位置无法判断`,
  ].filter(Boolean).join(' · ');
  const timeLabel = result.schemaVersion === 4 ? '场景判断时间' : '统计时间';

  if (compact) {
    const scope = [
      relation !== 'all' && resourceRelationLabels[relation],
      availability !== 'all' && `可用性 ${availabilityLabels[availability]}`,
      spatial,
    ].filter(Boolean).join(' · ');
    const excluded = result.items.length - result.summary.itemCount;
    const warnings = [
      excluded > 0 && `${excluded} 项候选未计入统计`,
      coverage,
    ].filter(Boolean).join(' · ');
    return <header className="chat-result-ui-heading">
      <p>{timeLabel} <time dateTime={at}>{at}</time>{scope && ` · ${scope}`}</p>
      {warnings && <p className="chat-result-ui-coverage">{warnings}</p>}
    </header>;
  }

  return <header className="chat-result-ui-heading">
    <h3>资源统计</h3>
    <p>{timeLabel} <time dateTime={at}>{at}</time></p>
    <p>任务关系 {resourceRelationLabels[relation]} · 可用性 {availabilityLabels[availability]}{spatial && ` · 空间范围 ${spatial}`}</p>
    {coverage && <p className="chat-result-ui-coverage">{coverage}</p>}
  </header>;
}

function DatasetScope({ dataset, sourceKind }: { dataset: ResultDatasetV1; sourceKind?: keyof typeof sourceLabels }) {
  const { source, scope, method } = dataset.provenance;
  return <header className="chat-result-ui-heading">
    {sourceKind && <strong className="chat-result-ui-source">{sourceLabels[sourceKind]}</strong>}
    <p>来源 {source}</p>
    {scope && <p>范围 {scope}</p>}
    {method && <p>方法 {method}</p>}
  </header>;
}

export const UiRenderCard = memo(function UiRenderCard({ artifact, sessionId, requestId, evidence, preview }: {
  artifact: UiRenderArtifact; sessionId: string; requestId: string; evidence?: EvidencePrefix; preview: boolean;
}) {
  const read = useResourceResultAccess(sessionId);
  const refs = useMemo(() => {
    if (!isUiRenderArtifact(artifact)) return;
    const resources = new Map<string, ResourceResult | undefined>();
    const datasets = new Map<string, ResultDatasetV1 | undefined>();
    const disclosures = new Set<string>();
    const sourceKeys: string[] = [];
    const messages = evidenceMessages(evidence);
    for (const leaf of artifact.components) {
      if ('resultRef' in leaf) {
        sourceKeys.push(leaf.resultRef);
        if (!resources.has(leaf.resultRef)) {
          const result = resourceResultCandidate(messages, leaf.resultRef, sessionId, requestId);
          resources.set(leaf.resultRef, resourceResultValid(result) ? result : undefined);
        }
        if (leaf.type === 'ResourceResultView') disclosures.add(leaf.resultRef);
      } else if ('resultRef' in leaf.data) {
        const ref = leaf.data.resultRef;
        sourceKeys.push(ref);
        if (!datasets.has(ref)) datasets.set(ref, datasetFromEvidence(messages, ref, sessionId, requestId));
      } else {
        const { source, scope, method } = leaf.data.dataset.provenance;
        sourceKeys.push(JSON.stringify([leaf.data.sourceKind, source, scope, method]));
      }
    }
    return { resources, datasets, disclosures, sourceKeys };
  }, [artifact, evidence, requestId, sessionId]);
  if (!refs) return <p role="status">此结果无法展示。</p>;
  return <section {...quoteSource({ type: 'result', title: artifact.title || '结果展示' })} className="chat-result-ui" aria-label={artifact.title || '结果展示'} data-result-ui-block={artifact.root}
    data-ui-state={preview ? 'preview' : 'complete'}>
    {artifact.title && <h3>{artifact.title}</h3>}
    {preview && <p className="chat-result-ui-notice" role="status">正在生成结果…</p>}
    <div className="chat-result-ui-stack">{artifact.components.map((leaf, index) => {
      const first = refs.sourceKeys[index] !== refs.sourceKeys[index - 1];
      if (!('data' in leaf)) {
        const origin = refs.resources.get(leaf.resultRef);
        if (!origin) return first && <p key={leaf.id} role="status">原资源结果不可用。</p>;
        const view = read(origin);
        const compact = refs.disclosures.has(leaf.resultRef);
        return <Fragment key={leaf.id}>
          {first && !view.result && compact && <p className="chat-result-ui-notice" role="status">原资源结果暂不可读取。</p>}
          {first && !view.result && !compact && <div className="chat-result-ui-read-error"><p role="alert">{view.error}</p>
            <button type="button" disabled={view.busy} onClick={() => void view.readPage(0)}>重新读取</button></div>}
          {first && view.result && <ResourceResultScope result={view.result} compact={compact} />}
          {leaf.type === 'ResourceMetrics' && view.result && <ResourceMetrics summary={view.result.summary} />}
          {leaf.type === 'ResourceBar' && view.result && <Suspense fallback={<p role="status">正在绘制柱状图…</p>}><ResourceBar result={view.result} /></Suspense>}
          {leaf.type === 'ResourceResultView' && <ResourceResultView section={leaf.section} read={view} />}
        </Fragment>;
      }
      const source = leaf.data;
      const dataset = 'resultRef' in source ? refs.datasets.get(source.resultRef) : source.dataset;
      if (!dataset) return first && <p key={leaf.id} role="status">原计算结果不可用。</p>;
      return <div key={leaf.id} className="chat-result-ui-item">
        {first && <DatasetScope dataset={dataset} sourceKind={'sourceKind' in source ? source.sourceKind : undefined} />}
        {leaf.type === 'ChartView' ? <Suspense fallback={<p role="status">正在绘制图表…</p>}>
          <ResultDatasetChart config={leaf.config} dataset={dataset} inline={'sourceKind' in source} title={leaf.title} />
        </Suspense> : <ResultDatasetTable showRowIds={'resultRef' in source} columns={dataset.columns} rows={dataset.rows} title={leaf.title} />}
      </div>;
    })}</div>
  </section>;
});
