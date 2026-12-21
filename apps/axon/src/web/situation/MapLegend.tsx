import { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, ListTree } from 'lucide-react';
import { businessColors as c } from './business-colors';

type Swatch = { label: string; kind: 'line' | 'dashed' | 'area' | 'point' | 'halo' | 'track'; color: string };
const sections: Array<{ title: string; items: Swatch[] }> = [
  { title: '道路通行', items: [
    { label: '可通行', kind: 'line', color: c.roadOpen },
    { label: '受限通行', kind: 'dashed', color: c.roadRestricted },
    { label: '封闭', kind: 'dashed', color: c.roadClosed },
    { label: '状态未知', kind: 'dashed', color: c.neutral },
  ] },
  { title: '区域与点位', items: [
    { label: '业务区域', kind: 'area', color: c.area },
    { label: '资源点位', kind: 'point', color: c.pointDefault },
    { label: '位置待确认', kind: 'halo', color: c.unconfirmed },
  ] },
  { title: '执行轨迹', items: [
    { label: '等待 / 行进 / 到场', kind: 'track', color: c.roadOpen },
    { label: '受阻', kind: 'track', color: c.roadRestricted },
    { label: '已取消', kind: 'track', color: c.neutral },
  ] },
];

function Mark({ kind, color }: Pick<Swatch, 'kind' | 'color'>) {
  if (kind === 'area') return <svg width="22" height="14" aria-hidden="true"><rect x="1" y="1" width="20" height="12" rx="2" fill={color} fillOpacity=".16" stroke={color} strokeWidth="2" /></svg>;
  if (kind === 'point') return <svg width="22" height="14" aria-hidden="true"><circle cx="11" cy="7" r="5" fill={color} stroke="#fff" strokeWidth="2" /></svg>;
  if (kind === 'halo') return <svg width="22" height="14" aria-hidden="true"><circle cx="11" cy="7" r="6" fill="#fff" stroke={color} strokeWidth="1.5" /><circle cx="11" cy="7" r="3" fill={color} /></svg>;
  const width = kind === 'track' ? 2.5 : 5;
  return <svg width="22" height="14" aria-hidden="true">
    {kind !== 'track' && <line x1="1" y1="7" x2="21" y2="7" stroke="#fff" strokeWidth="8" strokeLinecap="round" />}
    <line x1="2" y1="7" x2="20" y2="7" stroke={color} strokeWidth={width} strokeLinecap="round" strokeOpacity={kind === 'track' ? .8 : 1} />
    {kind === 'dashed' && <line x1="2" y1="7" x2="20" y2="7" stroke="#fff" strokeWidth="2" strokeDasharray="2 3" />}
  </svg>;
}

/** Read-only legend for business layers; professional map symbols keep their controlled glyphs and are not listed by colour. */
export function MapLegend() {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      root.current?.querySelector<HTMLButtonElement>('.map-legend-toggle')?.focus();
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);
  return <div className={`map-legend${open ? ' is-open' : ''}`} ref={root}>
    {open && <section id={panelId} className="map-legend-panel" aria-label="地图图例">
      {sections.map(section => <div key={section.title} className="map-legend-section">
        <h3>{section.title}</h3>
        <ul>{section.items.map(item => <li key={item.label}><Mark kind={item.kind} color={item.color} /><span>{item.label}</span></li>)}</ul>
      </div>)}
      <p className="map-legend-note">专业标号按标准图形显示，不随状态变色；草稿、发布等状态见左上角标签。</p>
    </section>}
    <button type="button" className="map-legend-toggle" aria-expanded={open} aria-controls={open ? panelId : undefined} onClick={() => setOpen(value => !value)}>
      <ListTree size={15} aria-hidden="true" /><span>图例</span><ChevronDown size={14} className="map-legend-chevron" aria-hidden="true" />
    </button>
  </div>;
}
