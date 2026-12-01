import { useEffect, useId, useRef } from 'react';
import { Pentagon, Route, Type, X } from 'lucide-react';
import type { AnnotationFeature, AnnotationLayer } from '../../contracts/annotations';
import { symbolAssetUrl } from '../map-symbols';
import { annotationLabel } from './helpers';
import type { AnnotationMapGroup, AnnotationMapPick } from './map-runtime';
import { annotationPickKey, visibleAnnotationLayers } from './point-groups';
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

function rowIcon(feature: AnnotationFeature) {
  const icon = feature.style?.symbolId && symbolAssetUrl(feature.style.symbolId);
  if (icon) return <img alt="" src={icon} width="30" height="30"/>;
  if (feature.kind === 'point') return <span className={`annotation-symbol ${feature.style?.symbol || 'circle'}`} style={{ background: feature.style?.color || '#416858' }}/>;
  const Icon = { line: Route, polygon: Pentagon, text: Type }[feature.kind];
  return <Icon size={20} color={feature.style?.color} aria-hidden="true"/>;
}

export function OverlapPicker({ groups, picks, select, close }: {
  groups: AnnotationMapGroup[]; picks: AnnotationMapPick[];
  select: (pick: AnnotationMapPick) => void; close: () => void;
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
  if (!rows.length) return null;
  const first = rows[0];
  const sharedVersion = rows.every(row => row.group.key === first.group.key);
  const sharedLayer = rows.every(row => row.layer.layerId === first.layer.layerId && row.layer.name === first.layer.name);
  const common = [sharedVersion && first.versionLabel, sharedLayer && first.layer.name].filter(Boolean).join(' / ');
  const duplicateVersions = duplicateLabels(rows.map(row => [row.versionLabel, row.group.key]));
  const duplicateLayers = duplicateLabels(rows.map(row => [JSON.stringify([row.group.key, row.layer.name]), row.layer.layerId]));
  const nameCounts = new Map<string, number>();
  for (const row of rows) nameCounts.set(row.nameKey, (nameCounts.get(row.nameKey) ?? 0) + 1);

  return <section ref={panel} className="annotation-overlap" aria-labelledby={headingId} onKeyDown={event => {
    if (event.key === 'Escape') { event.stopPropagation(); dismiss(); }
  }}>
    <header className="annotation-panel-heading">
      <h3 id={headingId}>此处有 {rows.length} 个标注</h3>
      <button type="button" className="icon-button" aria-label="关闭重叠对象选择" onClick={dismiss}><X size={16} aria-hidden="true"/></button>
    </header>
    {common && <p className="annotation-overlap-context">{common}</p>}
    {rows.map((row, index) => {
      const version = duplicateVersions.has(row.versionLabel) ? `${row.versionLabel}（${row.group.key}）` : row.versionLabel;
      const layer = duplicateLayers.has(JSON.stringify([row.group.key, row.layer.name])) ? `${row.layer.name}（${row.layer.layerId}）` : row.layer.name;
      const details = [!sharedVersion && version, !sharedLayer && layer, nameCounts.get(row.nameKey)! > 1 && `对象 ${row.pick.objectId}`].filter(Boolean).join(' / ');
      return <button key={annotationPickKey(row.pick)} ref={index === 0 ? firstButton : undefined} type="button" className="annotation-overlap-row" onClick={() => select(row.pick)}>
        <span className="annotation-overlap-icon" aria-hidden="true">{rowIcon(row.feature)}</span>
        <span className="annotation-overlap-name">{row.feature.name}{details && <small>{details}</small>}</span>
      </button>;
    })}
  </section>;
}
