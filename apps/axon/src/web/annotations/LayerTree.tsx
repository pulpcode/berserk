import './layer-tree.css';
import { useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, Eye, EyeOff, MoreHorizontal, Pencil, Pentagon, Route, Type, X } from 'lucide-react';
import type { AnnotationFeature, AnnotationLayer, AnnotationVersion } from '../../contracts/annotations';
import { symbolAssetUrl } from '../map-symbols';

const kindLabels: Record<AnnotationFeature['kind'], string> = {
  point: '点',
  line: '线',
  polygon: '面',
  text: '文字',
};

const roleLabels: Record<NonNullable<AnnotationFeature['informationRole']>, string> = {
  plan: '拟定',
  assessment: '研判',
  observation: '现场记录',
};

export function annotationFeatureIcon(feature: AnnotationFeature, size = 18) {
  const icon = feature.style?.symbolId && symbolAssetUrl(feature.style.symbolId);
  if (icon) return <img alt="" src={icon} width={size} height={size} />;
  if (feature.kind === 'point') {
    return (
      <span
        className={`annotation-symbol ${feature.style?.symbol || 'circle'}`}
        style={{ background: feature.style?.color || '#416858', width: Math.max(10, size - 6), height: Math.max(10, size - 6) }}
      />
    );
  }
  const Icon = { line: Route, polygon: Pentagon, text: Type }[feature.kind];
  return <Icon size={Math.max(14, size - 2)} color={feature.style?.color} aria-hidden="true" />;
}

export function annotationFeatureMeta(feature: AnnotationFeature): string {
  const role = feature.informationRole ? roleLabels[feature.informationRole] : '';
  const kind = kindLabels[feature.kind];
  return role ? `${role} · ${kind}` : kind;
}

export function LayerTreeRow({
  name, badge, description, expanded, toggle, visibility, show, target, menu,
}: {
  name: string;
  badge?: ReactNode;
  description?: ReactNode;
  expanded?: boolean;
  toggle?: () => void;
  visibility: boolean | 'mixed';
  show: () => void;
  target?: ReactNode;
  menu?: ReactNode;
}) {
  const [more, setMore] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const visibilityLabel = `${visibility === true ? '隐藏' : '显示'}${name}`;

  return (
    <div
      className="annotation-tree-row"
      onBlur={event => {
        if (more && !event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setMore(false);
        }
      }}
    >
      {toggle ? (
        <button
          type="button"
          className="annotation-tree-disclosure"
          aria-label={`${expanded ? '收起' : '展开'}${name}`}
          aria-expanded={expanded}
          onClick={toggle}
        >
          {expanded ? <ChevronDown size={15} aria-hidden="true" /> : <ChevronRight size={15} aria-hidden="true" />}
          <span>
            <span className="annotation-tree-title-line"><strong>{name}</strong>{badge}</span>
            {description && <small>{description}</small>}
          </span>
        </button>
      ) : (
        <div className="annotation-tree-label">
          <span className="annotation-tree-title-line"><strong>{name}</strong>{badge}</span>
          {description && <small>{description}</small>}
        </div>
      )}
      <div className="annotation-tree-target">{target}</div>
      <button
        type="button"
        className="icon-button annotation-tree-eye"
        aria-label={visibilityLabel}
        title={`${visibilityLabel}${visibility === 'mixed' ? '（部分显示）' : ''}`}
        aria-pressed={visibility}
        onClick={show}
      >
        {visibility ? <Eye size={18} aria-hidden="true" /> : <EyeOff size={18} aria-hidden="true" />}
        {visibility === 'mixed' && <span className="annotation-eye-partial" aria-hidden="true" />}
      </button>
      <div className="annotation-tree-more">
        {menu && (
          <button
            ref={trigger}
            type="button"
            className="icon-button"
            aria-label={`更多操作：${name}`}
            title={`更多操作：${name}`}
            aria-expanded={more}
            onKeyDown={event => {
              if (event.key === 'Escape' && more) {
                event.stopPropagation();
                setMore(false);
              }
            }}
            onClick={() => setMore(!more)}
          >
            <MoreHorizontal size={18} aria-hidden="true" />
          </button>
        )}
        {more && (
          <div
            className="annotation-tree-menu"
            role="group"
            aria-label={`更多操作：${name}`}
            onKeyDown={event => {
              if (event.key === 'Escape') {
                event.stopPropagation();
                setMore(false);
                trigger.current?.focus();
              }
            }}
            onClick={event => {
              const button = (event.target as HTMLElement).closest('button');
              if (button && !button.classList.contains('annotation-tree-menu-close') && !button.hasAttribute('disabled')) {
                setMore(false);
              }
            }}
          >
            <button
              type="button"
              className="icon-button annotation-tree-menu-close"
              aria-label={`关闭更多操作：${name}`}
              onClick={() => {
                setMore(false);
                trigger.current?.focus();
              }}
            >
              <X size={16} aria-hidden="true" />
            </button>
            {menu}
          </div>
        )}
      </div>
    </div>
  );
}

export interface LayerRowActions {
  startRename: () => void;
}

function LayerRow({
  layer, shown, current, writable, disabled, filter, show, select, menu, onRename, pick, picked,
}: {
  layer: AnnotationLayer;
  shown: boolean;
  current: boolean;
  writable: boolean;
  disabled: boolean;
  filter?: string;
  show: () => void;
  select: () => void;
  menu: (actions: LayerRowActions) => ReactNode;
  onRename?: (name: string) => void;
  pick: (objectId: string) => void;
  picked?: string;
}) {
  const [userExpanded, setUserExpanded] = useState<boolean>();
  const [renaming, setRenaming] = useState(false);
  const [draftName, setDraftName] = useState(layer.name);

  const query = (filter || '').trim().normalize('NFKC').toLowerCase();
  const matchesFeature = (feature: AnnotationFeature) =>
    !query || [feature.name, annotationFeatureMeta(feature), feature.note || ''].some(text => text.toLowerCase().includes(query));
  const matchedFeatures = query ? layer.features.filter(matchesFeature) : layer.features;
  const layerNameMatched = Boolean(query && layer.name.toLowerCase().includes(query));
  const hasFilterMatch = Boolean(query && (matchedFeatures.length > 0 || layerNameMatched));

  const expanded = hasFilterMatch || (userExpanded ?? (writable && current && layer.features.length > 0));

  if (query && !hasFilterMatch) return null;

  return (
    <div className="annotation-tree-layer" data-layer-id={layer.layerId}>
      <LayerTreeRow
        name={layer.name}
        badge={writable && current ? <span className="annotation-target-badge" title="当前绘制目标">当前绘制</span> : undefined}
        description={`${query && !layerNameMatched ? `${matchedFeatures.length} / ` : ''}${layer.features.length} 个对象`}
        expanded={expanded}
        toggle={() => setUserExpanded(!expanded)}
        visibility={shown}
        show={show}
        menu={menu({
          startRename: () => {
            setDraftName(layer.name);
            setRenaming(true);
          },
        })}
        target={writable && !current ? (
          <button
            type="button"
            className="icon-button"
            aria-label={`设为绘制目标：${layer.name}`}
            title={`设为绘制目标：${layer.name}`}
            disabled={disabled}
            onClick={select}
          >
            <Pencil size={17} aria-hidden="true" />
          </button>
        ) : undefined}
      />
      {renaming && onRename && (
        <form
          className="annotation-layer-rename"
          onSubmit={event => {
            event.preventDefault();
            const trimmed = draftName.trim();
            if (!trimmed || disabled) return;
            if (trimmed !== layer.name) onRename(trimmed);
            setRenaming(false);
          }}
          onKeyDown={event => {
            if (event.key === 'Escape') {
              event.stopPropagation();
              setRenaming(false);
            }
          }}
        >
          <label>
            图层名称
            <input autoFocus value={draftName} maxLength={200} onChange={event => setDraftName(event.target.value)} />
          </label>
          <div className="annotation-actions">
            <button type="submit" className="primary-action" disabled={disabled || !draftName.trim()}>保存名称</button>
            <button type="button" onClick={() => setRenaming(false)}>取消</button>
          </div>
        </form>
      )}
      <ul className="annotation-tree-objects" hidden={!expanded}>
        {layer.features.map(feature => (
          <li key={feature.objectId} hidden={Boolean(query && !layerNameMatched && !matchesFeature(feature))}>
            <button type="button" aria-pressed={picked === feature.objectId} onClick={() => pick(feature.objectId)}>
              <span className="annotation-tree-object-main">
                <span className="annotation-tree-object-icon" aria-hidden="true">{annotationFeatureIcon(feature, 18)}</span>
                <span className="annotation-tree-object-name">{feature.name}</span>
              </span>
              <small>{annotationFeatureMeta(feature)}</small>
            </button>
          </li>
        ))}
        {!layer.features.length && <li className="resource-help">暂无对象</li>}
      </ul>
    </div>
  );
}

export function AnnotationLayerGroup({
  item, own, writable, disabled, shown, target, filter, defaultExpanded, groupMenu, layerMenu, onRenameLayer,
  add, form, footer, toggleGroup, toggleLayer, selectTarget, pick, picked, emptyReady,
}: {
  item?: AnnotationVersion;
  own: boolean;
  writable: boolean;
  disabled: boolean;
  shown: string[];
  target: string;
  filter?: string;
  defaultExpanded?: boolean;
  groupMenu?: ReactNode;
  layerMenu: (layer: AnnotationLayer, actions: LayerRowActions) => ReactNode;
  onRenameLayer?: (layerId: string, name: string) => void;
  add?: ReactNode;
  form?: ReactNode;
  footer?: ReactNode;
  toggleGroup: () => void;
  toggleLayer: (id: string) => void;
  selectTarget: (id: string) => void;
  pick: (layerId: string, objectId: string) => void;
  picked?: string;
  emptyReady?: boolean;
}) {
  const [userExpanded, setUserExpanded] = useState<boolean>();
  const layers = item?.document.layers || [];
  const shownCount = layers.filter(layer => shown.includes(layer.layerId)).length;
  const name = own ? '本会话标注' : `参考标注 ${item?.title || ''}`;

  const query = (filter || '').trim().normalize('NFKC').toLowerCase();
  const groupMatches = Boolean(
    query && layers.some(layer =>
      layer.name.toLowerCase().includes(query)
      || layer.features.some(f => [f.name, annotationFeatureMeta(f), f.note || ''].some(t => t.toLowerCase().includes(query)))),
  );
  const expanded = groupMatches || (userExpanded ?? (defaultExpanded ?? (own && layers.length > 0)));

  return (
    <section className="annotation-layer-group annotation-tree-group" aria-label={`${own ? '本会话' : '参考'}标注 ${item?.title || '空白草稿'}`}>
      <LayerTreeRow
        name={name}
        description={item || emptyReady ? undefined : '标注尚未载入'}
        expanded={expanded}
        toggle={() => setUserExpanded(!expanded)}
        visibility={shownCount === 0 ? false : shownCount === layers.length ? true : 'mixed'}
        show={toggleGroup}
        target={add}
        menu={groupMenu}
      />
      {form}
      <div hidden={!expanded}>
        {layers.slice().sort((a, b) => a.order - b.order).map(layer => (
          <LayerRow
            key={layer.layerId}
            layer={layer}
            shown={shown.includes(layer.layerId)}
            current={target === layer.layerId}
            writable={writable}
            disabled={disabled}
            filter={filter}
            show={() => toggleLayer(layer.layerId)}
            select={() => selectTarget(layer.layerId)}
            menu={actions => layerMenu(layer, actions)}
            onRename={onRenameLayer ? nextName => onRenameLayer(layer.layerId, nextName) : undefined}
            pick={objectId => pick(layer.layerId, objectId)}
            picked={picked}
          />
        ))}
        {Boolean(query && !groupMatches) && <p className="resource-help">没有匹配的标注对象。</p>}
        {!query && footer}
      </div>
    </section>
  );
}
