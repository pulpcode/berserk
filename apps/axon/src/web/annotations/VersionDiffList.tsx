import { Crosshair, Layers, Type } from 'lucide-react';
import type { AnnotationChange, AnnotationDocument, AnnotationFeature, AnnotationLayer } from '../../contracts/annotations';
import { annotationFeatureIcon } from './LayerTree';

const changeTypeLabels: Record<AnnotationChange['change'], string> = {
  added: '新增',
  removed: '删除',
  changed: '修改',
};

const changeFieldLabels: Record<string, string> = {
  title: '标题',
  name: '名称',
  order: '图层顺序',
  defaultVisible: '默认显隐',
  geometry: '位置几何',
  style: '样式与标号',
  informationRole: '信息性质',
  note: '备注',
  attributes: '业务属性',
  resource: '资源信息',
  sourceRefs: '关联来源',
  layerId: '所属图层',
  kind: '对象类型',
};

export interface DescribedAnnotationChange {
  key: string;
  action: AnnotationChange['change'];
  actionLabel: string;
  kind: AnnotationChange['kind'];
  title: string;
  subtitle?: string;
  fieldsLabel?: string;
  feature?: AnnotationFeature;
  layer?: AnnotationLayer;
}

function findLayer(doc: AnnotationDocument | undefined, layerId: string) {
  return doc?.layers.find(layer => layer.layerId === layerId);
}

function findObject(doc: AnnotationDocument | undefined, objectId: string) {
  if (!doc) return undefined;
  for (const layer of doc.layers) {
    const feature = layer.features.find(item => item.objectId === objectId);
    if (feature) return { layer, feature };
  }
  return undefined;
}

export function describeAnnotationChange(
  change: AnnotationChange,
  leftDoc?: AnnotationDocument,
  rightDoc?: AnnotationDocument,
): DescribedAnnotationChange {
  const key = `${change.kind}:${change.id}:${change.change}`;
  const actionLabel = changeTypeLabels[change.change];
  const fieldsLabel = change.fields.length
    ? change.fields.map(field => changeFieldLabels[field] || field).join('、')
    : undefined;

  if (change.kind === 'title') {
    const subtitle = leftDoc && rightDoc && leftDoc.title !== rightDoc.title
      ? `「${leftDoc.title}」→「${rightDoc.title}」`
      : undefined;
    return { key, action: change.change, actionLabel, kind: 'title', title: '标注集名称', subtitle, fieldsLabel };
  }

  if (change.kind === 'layer') {
    const primary = change.change === 'removed' ? findLayer(leftDoc, change.id) : (findLayer(rightDoc, change.id) ?? findLayer(leftDoc, change.id));
    const beforeLayer = findLayer(leftDoc, change.id);
    const afterLayer = findLayer(rightDoc, change.id);
    const renamed = beforeLayer && afterLayer && beforeLayer.name !== afterLayer.name
      ? `「${beforeLayer.name}」→「${afterLayer.name}」`
      : undefined;
    return {
      key,
      action: change.change,
      actionLabel,
      kind: 'layer',
      title: primary ? `图层「${primary.name}」` : '标绘图层',
      subtitle: renamed,
      fieldsLabel,
      layer: primary,
    };
  }

  const afterMatch = findObject(rightDoc, change.id);
  const beforeMatch = findObject(leftDoc, change.id);
  const primary = change.change === 'removed' ? beforeMatch : (afterMatch ?? beforeMatch);
  const layerMoved = beforeMatch && afterMatch && beforeMatch.layer.layerId !== afterMatch.layer.layerId
    ? `图层「${beforeMatch.layer.name}」→「${afterMatch.layer.name}」`
    : primary ? `所属图层：${primary.layer.name}` : undefined;

  return {
    key,
    action: change.change,
    actionLabel,
    kind: 'object',
    title: primary?.feature.name || '标注对象',
    subtitle: layerMoved,
    fieldsLabel,
    feature: primary?.feature,
    layer: primary?.layer,
  };
}

export function VersionDiffList({
  changes,
  leftDoc,
  rightDoc,
  onLocateFeature,
}: {
  changes: readonly AnnotationChange[];
  leftDoc?: AnnotationDocument;
  rightDoc?: AnnotationDocument;
  onLocateFeature?: (feature: AnnotationFeature) => void;
}) {
  if (!changes.length) {
    return <p className="resource-help">两个版本内容一致，无差异项。</p>;
  }
  const items = changes.map(change => describeAnnotationChange(change, leftDoc, rightDoc));
  return (
    <ul className="annotation-diff-list">
      {items.map(item => (
        <li key={item.key} className={`annotation-diff-item is-${item.action}`}>
          <span className="annotation-diff-icon" aria-hidden="true">
            {item.feature
              ? annotationFeatureIcon(item.feature, 18)
              : item.kind === 'layer'
                ? <Layers size={15} />
                : <Type size={15} />}
          </span>
          <div className="annotation-diff-body">
            <div className="annotation-diff-title-row">
              <span className={`annotation-diff-badge is-${item.action}`}>{item.actionLabel}</span>
              <strong>{item.title}</strong>
            </div>
            {(item.subtitle || item.fieldsLabel) && (
              <small>
                {[item.subtitle, item.fieldsLabel && `变更项：${item.fieldsLabel}`].filter(Boolean).join(' · ')}
              </small>
            )}
          </div>
          {item.feature && onLocateFeature && (
            <button
              type="button"
              className="icon-button annotation-diff-locate"
              aria-label={`在地图定位 ${item.title}`}
              title="在地图定位此对象"
              onClick={() => onLocateFeature(item.feature!)}
            >
              <Crosshair size={14} aria-hidden="true" />
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
