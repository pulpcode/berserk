import { useState } from 'react';
import type { AnnotationLayer } from '../../contracts/annotations';
import { getMapSymbol } from '../../contracts/map-symbols';
import type { EditChoices, EditDifference } from './edit-changes';
import { availabilityLabels, resourceCategoryLabels, resourceRelationLabels } from './ResourceFields';

const roleMap: Record<string, string> = { plan: '拟定方案', assessment: '研判', observation: '现场记录' };
const lineStyleMap: Record<string, string> = { solid: '实线', dashed: '虚线', dotted: '点线' };
const pointSymbolMap: Record<string, string> = { circle: '圆', square: '方', triangle: '三角' };
const lineEndMap: Record<string, string> = { none: '普通路线', arrow: '方向箭头' };
const meaningMap: Record<string, string> = { unspecified: '未注明', actual_resource: '实际资源', planned_location: '计划位置', annotation: '普通标注' };
const granularityMap: Record<string, string> = { individual: '单个资源', aggregate: '汇总数量', unknown: '未知' };

export function summarizeEditValue(item: EditDifference, value: unknown, layers?: readonly AnnotationLayer[]): string {
  if (value === undefined) return '未设置 / 已删除';
  if (value === null) return '空 (null)';
  if (typeof value === 'string') {
    if (value === '') return '空文字';
    if (!item.group && item.field === 'informationRole') return roleMap[value] || value;
    if (!item.group && item.field === 'layerId') return layers?.find(layer => layer.layerId === value)?.name || value;
    if (item.group === 'style') {
      if (item.field === 'symbolId') return getMapSymbol(value)?.name || value;
      if (item.field === 'lineStyle') return lineStyleMap[value] || value;
      if (item.field === 'symbol') return pointSymbolMap[value] || value;
      if (item.field === 'lineEnd') return lineEndMap[value] || value;
    }
    if (item.group === 'resource') {
      if (item.field === 'meaning') return meaningMap[value] || value;
      if (item.field === 'category') return resourceCategoryLabels[value] || value;
      if (item.field === 'granularity') return granularityMap[value] || value;
    }
    return value;
  }
  if (typeof value === 'number') {
    if (item.group === 'style' && item.field === 'heading') return `${value}°`;
    if (item.group === 'style' && item.field === 'iconSize') return `${value} px`;
    return String(value);
  }
  if (typeof value === 'boolean') return value ? '是 (true)' : '否 (false)';

  if (!item.group && item.field === 'geometry' && typeof value === 'object') {
    const geo = value as { type?: string; coordinates?: unknown };
    if (geo.type === 'Point' && Array.isArray(geo.coordinates) && geo.coordinates.length >= 2) {
      return `经度 ${geo.coordinates[0]}, 纬度 ${geo.coordinates[1]}`;
    }
    if (geo.type === 'LineString' && Array.isArray(geo.coordinates)) {
      return `折线（${geo.coordinates.length} 个顶点）`;
    }
    if (geo.type === 'Polygon' && Array.isArray(geo.coordinates) && Array.isArray(geo.coordinates[0])) {
      return `多边形（${geo.coordinates[0].length} 个环顶点）`;
    }
  }

  if (item.group === 'resource' && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (item.field === 'quantity') {
      return `${obj.value ?? '未知'} ${obj.unit === 'unknown' ? '' : (obj.unit ?? '')}${obj.scope ? ` · ${obj.scope}` : ''}`.trim();
    }
    if (item.field === 'availability' && typeof obj.state === 'string') {
      return availabilityLabels[obj.state] || obj.state;
    }
    if (item.field === 'position' && typeof obj.meaning === 'string') {
      const posMap: Record<string, string> = { actual: '实际位置', planned: '计划位置', estimated: '估计位置', unknown: '未知' };
      return posMap[obj.meaning] || obj.meaning;
    }
    if (item.field === 'taskRelations' && Array.isArray(value)) {
      return value.map((rel: Record<string, unknown>) => resourceRelationLabels[String(rel.relation)] || String(rel.relation)).join('、') || '无关联';
    }
  }

  return JSON.stringify(value);
}

export function EditComparison({
  differences,
  layers,
  busy,
  confirm,
  cancel,
}: {
  differences: EditDifference[];
  layers?: readonly AnnotationLayer[];
  busy: boolean;
  confirm: (choices: EditChoices) => void;
  cancel: () => void;
}) {
  const [choices, setChoices] = useState<EditChoices>({});
  const conflicts = differences.filter(item => item.conflict);
  const unresolved = conflicts.some(item => !choices[item.id]);

  function applyAll(target: 'local' | 'latest') {
    const next: EditChoices = { ...choices };
    for (const conflict of conflicts) next[conflict.id] = target;
    setChoices(next);
  }

  return (
    <section className="annotation-edit-comparison" aria-label="核对对象修改" onChange={event => event.stopPropagation()}>
      <h4>核对最新保存内容</h4>
      <p>不同属性的修改将自动保留；同一属性发生并发冲突时请逐项选择采用哪一侧。</p>
      {conflicts.length > 1 && (
        <div className="annotation-conflict-batch">
          <button type="button" disabled={busy} onClick={() => applyAll('local')}>全部采用我的修改</button>
          <button type="button" disabled={busy} onClick={() => applyAll('latest')}>全部采用最新保存值</button>
        </div>
      )}
      {differences.length ? (
        differences.map(item => (
          <div key={item.id} className="annotation-edit-difference">
            <strong>{item.label}{item.conflict ? ' · 需要选择' : ''}</strong>
            <dl>
              <dt>开始编辑时</dt>
              <dd>{summarizeEditValue(item, item.before, layers)}</dd>
              <dt>我的修改</dt>
              <dd>{summarizeEditValue(item, item.local, layers)}</dd>
              <dt>最新保存值</dt>
              <dd>{summarizeEditValue(item, item.latest, layers)}</dd>
            </dl>
            {item.conflict && (
              <div className="annotation-conflict-radios" role="radiogroup" aria-label={`采用${item.label}`}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={choices[item.id] === 'local'}
                  disabled={busy}
                  onClick={() => setChoices({ ...choices, [item.id]: 'local' })}
                >
                  采用我的修改
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={choices[item.id] === 'latest'}
                  disabled={busy}
                  onClick={() => setChoices({ ...choices, [item.id]: 'latest' })}
                >
                  采用最新保存值
                </button>
              </div>
            )}
          </div>
        ))
      ) : (
        <p>这个对象本身未发生变化，仅标注集修订号已推进，可直接确认保存。</p>
      )}
      <div className="annotation-actions">
        <button type="button" className="primary-action" disabled={busy || unresolved} onClick={() => confirm(choices)}>
          合并我的修改并保存
        </button>
        <button type="button" disabled={busy} onClick={cancel}>取消核对</button>
      </div>
    </section>
  );
}
