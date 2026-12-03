import { useEffect, useId, useRef } from 'react';
import { MapPin, X } from 'lucide-react';
import type { AnnotationFeature, AnnotationLayer } from '../../contracts/annotations';
import type { SituationObject } from '../../contracts/context';
import { annotationLabel } from './helpers';
import { annotationFeatureIcon } from './LayerTree';
import type { AnnotationMapGroup, AnnotationMapPick } from './map-runtime';
import { annotationPickKey, visibleAnnotationLayers } from './point-groups';
import { refKey } from '../situation/evidence';
import { sourceCategories, sourceCategory } from '../situation/map-data';
import './overlap.css';

interface OverlapRow {
  pick: AnnotationMapPick;
  group: AnnotationMapGroup;
  layer: AnnotationLayer;
  feature: AnnotationFeature;
  versionLabel: string;
  nameKey: string;
}

function duplicateLabels(pairs: Array<[string, string]>) {
  const firstId = new Map<string, string>();
  const duplicates = new Set<string>();
  for (const [label, id] of pairs) {
    if (firstId.has(label) && firstId.get(label) !== id) duplicates.add(label);
    else firstId.set(label, id);
  }
  return duplicates;
}

const sourceCategoryMap = Object.fromEntries(sourceCategories);

export function OverlapPicker({
  groups, picks, sourceItems = [], sourceSystems = {}, select, selectSource, close,
}: {
  groups: AnnotationMapGroup[];
  picks: AnnotationMapPick[];
  sourceItems?: SituationObject[];
  sourceSystems?: Record<string, string>;
  select: (pick: AnnotationMapPick) => void;
  selectSource?: (key: string) => void;
  close: () => void;
}) {
  const headingId = useId();
  const firstButton = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (document.activeElement instanceof HTMLElement && document.activeElement.closest('.maplibregl-map')) {
      trigger.current = document.activeElement;
    }
    firstButton.current?.focus({ preventScroll: true });
  }, []);
  function dismiss() {
    const mapCanvas = panel.current?.closest('.annotation-workspace')?.querySelector<HTMLElement>('.maplibregl-canvas');
    close();
    (trigger.current?.isConnected ? trigger.current : mapCanvas)?.focus({ preventScroll: true });
  }

  const keys = new Set(picks.map(annotationPickKey));
  const byKey = new Map<string, OverlapRow>();
  for (const { group, layer } of visibleAnnotationLayers(groups)) {
    if (group.key === 'preview') continue;
    const { title, ref } = group.version;
    const ownership = group.key === 'own' ? '本会话标注' : '只读参考';
    for (const feature of layer.features) {
      const pick = { group: group.key, layerId: layer.layerId, objectId: feature.objectId };
      const key = annotationPickKey(pick);
      if (!keys.has(key) || group.unsavedObjectId === pick.objectId) continue;
      byKey.set(key, { pick, group, layer, feature, versionLabel: `${title} · ${ownership} · ${annotationLabel(ref)}`, nameKey: JSON.stringify([group.key, layer.layerId, feature.name]) });
    }
  }
  const rows = picks.map(pick => byKey.get(annotationPickKey(pick))).filter((row): row is OverlapRow => !!row);
  const totalCount = rows.length + sourceItems.length;
  if (!totalCount) return null;

  const first = rows[0];
  const sharedVersion = first ? rows.every(row => row.group.key === first.group.key) : false;
  const sharedLayer = first ? rows.every(row => row.layer.layerId === first.layer.layerId && row.layer.name === first.layer.name) : false;
  const common = rows.length > 0 ? [sharedVersion && first?.versionLabel, sharedLayer && first?.layer.name].filter(Boolean).join(' / ') : '';
  const duplicateVersions = duplicateLabels(rows.map(row => [row.versionLabel, row.group.key]));
  const duplicateLayers = duplicateLabels(rows.map(row => [JSON.stringify([row.group.key, row.layer.name]), row.layer.layerId]));
  const nameCounts = new Map<string, number>();
  for (const row of rows) nameCounts.set(row.nameKey, (nameCounts.get(row.nameKey) ?? 0) + 1);

  const mixed = rows.length > 0 && sourceItems.length > 0;
  const headingText = sourceItems.length > 0
    ? `此处有 ${totalCount} 个对象`
    : `此处有 ${rows.length} 个标注`;

  return <section ref={panel} className="annotation-overlap" aria-labelledby={headingId} onKeyDown={event => {
    if (event.key === 'Escape') { event.stopPropagation(); dismiss(); }
  }}>
    <header className="annotation-panel-heading">
      <h3 id={headingId}>{headingText}</h3>
      <button type="button" className="icon-button" aria-label="关闭重叠对象选择" onClick={dismiss}><X size={16} aria-hidden="true"/></button>
    </header>
    {mixed && <h4 className="annotation-overlap-group-title">地图标注（{rows.length}）</h4>}
    {common && <p className="annotation-overlap-context">{common}</p>}
    {rows.map((row, index) => {
      const version = duplicateVersions.has(row.versionLabel) ? `${row.versionLabel}（${row.group.key}）` : row.versionLabel;
      const layer = duplicateLayers.has(JSON.stringify([row.group.key, row.layer.name])) ? `${row.layer.name}（${row.layer.layerId}）` : row.layer.name;
      const details = [!sharedVersion && version, !sharedLayer && layer, nameCounts.get(row.nameKey)! > 1 && `对象 ${row.pick.objectId}`].filter(Boolean).join(' / ');
      return <button key={annotationPickKey(row.pick)} ref={index === 0 ? firstButton : undefined} type="button" className="annotation-overlap-row" onClick={() => select(row.pick)}>
        <span className="annotation-overlap-icon" aria-hidden="true">{annotationFeatureIcon(row.feature, 28)}</span>
        <span className="annotation-overlap-name">{row.feature.name}{details && <small>{details}</small>}</span>
      </button>;
    })}
    {sourceItems.length > 0 && selectSource && (
      <>
        <h4 className="annotation-overlap-group-title">来源态势 · 只读（{sourceItems.length}）</h4>
        {sourceItems.map((item, idx) => {
          const systemLabel = sourceSystems[item.ref.systemId] || item.ref.systemId;
          const catLabel = sourceCategoryMap[sourceCategory(item)] || item.ref.objectType;
          return (
            <button
              key={refKey(item.ref)}
              ref={rows.length === 0 && idx === 0 ? firstButton : undefined}
              type="button"
              className="annotation-overlap-row"
              onClick={() => selectSource(refKey(item.ref))}
            >
              <span className="annotation-overlap-icon" aria-hidden="true"><MapPin size={18} /></span>
              <span className="annotation-overlap-name">
                {item.name}
                <small>{systemLabel} · {catLabel} · r{item.revision}</small>
              </span>
            </button>
          );
        })}
      </>
    )}
  </section>;
}
