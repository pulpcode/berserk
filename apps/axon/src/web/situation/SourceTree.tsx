import { useState, type ReactNode } from 'react';
import { ChevronDown, SlidersHorizontal } from 'lucide-react';
import type { SituationObject } from '../../contracts/context';
import { LayerTreeRow } from '../annotations/LayerTree';
import { refKey } from './evidence';
import { objectStatus, positionNote, sourceCategory, visibleSourceCategories } from './map-data';

function statusDotClass(item: SituationObject, statusText: string, posNote: string): string {
  if ('passability' in item.properties && item.properties.passability === 'closed') return 'is-danger';
  if ('executionState' in item.properties && item.properties.executionState === 'blocked') return 'is-danger';
  if (posNote) return 'is-warning';
  if ('passability' in item.properties && (item.properties.passability === 'restricted' || item.properties.passability === 'unknown')) return 'is-warning';
  if (statusText.includes('待确认') || statusText.includes('不可用')) return 'is-warning';
  if (statusText.includes('可通行') || statusText.includes('来源声明可用') || statusText.includes('已到场') || statusText.includes('途中')) return 'is-ok';
  return '';
}

export function SourceTree({
  objects, sourceTimes, visible, layers, toggleGroup, toggleLayer, selected, select, filters, summary, busy, feedback, filter,
}: {
  objects: SituationObject[];
  sourceTimes: Record<string, string>;
  visible: boolean;
  layers: string[];
  toggleGroup: () => void;
  toggleLayer: (kind: string) => void;
  selected: string;
  select: (item: SituationObject, trigger: HTMLButtonElement) => void;
  filters: ReactNode;
  summary: string;
  busy: boolean;
  feedback?: ReactNode;
  filter?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const [categories, setCategories] = useState<string[]>([]);
  const query = (filter || '').trim().normalize('NFKC').toLowerCase();
  const matchesQuery = (item: SituationObject) =>
    !query || [item.name, item.ref.objectId, objectStatus(item, sourceTimes[item.ref.systemId])].some(text => text.toLowerCase().includes(query));
  const groups = visibleSourceCategories(objects);
  const shown = groups.filter(([kind]) => layers.includes(kind)).length;
  const visibility = !visible || !shown ? false : shown === groups.length ? true : 'mixed';
  const anyMatch = Boolean(query && objects.some(matchesQuery));
  const groupOpen = expanded || anyMatch;

  return (
    <section className="annotation-layer-group annotation-tree-group situation-source-tree" aria-label="来源态势">
      <LayerTreeRow name="来源态势" expanded={groupOpen} toggle={() => setExpanded(!groupOpen)} visibility={visibility} show={toggleGroup} />
      {feedback}
      <div hidden={!groupOpen}>
        <div className="source-scope-card" hidden={Boolean(query)}>
          <p className="source-scope-summary" hidden={Boolean(query)}>{summary}{busy ? ' · 正在更新…' : ''}</p>
          <details className="source-query-controls" hidden={Boolean(query)}>
            <summary>
              <SlidersHorizontal size={13} aria-hidden="true" />
              <span>筛选来源与范围</span>
              <ChevronDown size={14} className="source-query-chevron" aria-hidden="true" />
            </summary>
            <div className="source-query-body">{filters}</div>
          </details>
        </div>
        {groups.map(([kind, name]) => {
          const items = objects.filter(item => sourceCategory(item) === kind);
          const matchedCount = query ? items.filter(matchesQuery).length : items.length;
          const open = categories.includes(kind) || Boolean(query && matchedCount > 0);
          return (
            <div className="annotation-tree-layer" key={kind} hidden={Boolean(query && !matchedCount)}>
              <LayerTreeRow
                name={name}
                description={`${query ? `${matchedCount} / ` : ''}${items.length} 个对象`}
                expanded={open}
                toggle={() => setCategories(old => categories.includes(kind) ? old.filter(item => item !== kind) : [...old, kind])}
                visibility={visible && layers.includes(kind)}
                show={() => toggleLayer(kind)}
              />
              <ul className="annotation-tree-objects source-tree-objects" hidden={!open}>
                {items.map(item => {
                  const at = sourceTimes[item.ref.systemId];
                  const status = objectStatus(item, at);
                  const posNote = positionNote(item, at);
                  const dotClass = statusDotClass(item, status, posNote);
                  const fullMeta = [
                    status,
                    !item.geometry ? '暂无位置' : '',
                    item.geometry && (!visible || !layers.includes(kind)) ? '地图已隐藏' : '',
                    posNote,
                  ].filter(Boolean).join(' · ');
                  return (
                    <li key={refKey(item.ref)} hidden={Boolean(query && !matchesQuery(item))}>
                      <button
                        type="button"
                        aria-pressed={selected === refKey(item.ref)}
                        onClick={event => select(item, event.currentTarget)}
                      >
                        <span className={`source-tree-status-dot${dotClass ? ` ${dotClass}` : ''}`} aria-hidden="true" />
                        <strong className="source-tree-object-name" title={item.name}>{item.name}</strong>
                        <small className={`source-tree-object-meta${posNote ? ' has-warning' : ''}`} title={fullMeta}>{fullMeta}</small>
                      </button>
                    </li>
                  );
                })}
                {!items.length && <li className="resource-help">当前范围没有对象</li>}
              </ul>
            </div>
          );
        })}
        {Boolean(query && !anyMatch) && <p className="resource-help">来源态势中没有匹配项。</p>}
      </div>
    </section>
  );
}
