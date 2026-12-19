import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { QuoteAnchor, QuoteReference } from '../contracts/index';
import { locate, scrollSelector, type Hit } from './quoteAnchors';

type MarkerGroup = { key: string; indices: number[]; x: number; y: number; host: Element };
type PickerState = { key: string; trigger: HTMLElement };

function overlayRightEdge(root: Element, hitElement: HTMLElement): number | undefined {
  if (hitElement.closest('dialog[open], .chat-right-drawer')) return undefined;
  const drawer = root.querySelector<HTMLElement>('.chat-right-drawer');
  if (!drawer) return undefined;
  const style = window.getComputedStyle(drawer);
  if (style.position !== 'absolute' && style.position !== 'fixed') return undefined;
  return drawer.getBoundingClientRect().left;
}

export function QuoteMarkers({ scope, quotes, anchors, open }: {
  scope: string; quotes: QuoteReference[]; anchors: QuoteAnchor[];
  open: (index: number, button: HTMLElement) => void;
}) {
  const [groups, setGroups] = useState<MarkerGroup[]>([]);
  const [picker, setPicker] = useState<PickerState>();
  const pickerRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const root = document.querySelector('[data-quote-scope="' + CSS.escape(scope) + '"]');
    if (!root) return;
    let frame = 0;
    // Scrolling changes geometry only. Rebuild ranges when the source DOM changes.
    let dirty = true;
    let hits: { index: number; hit: Hit }[] = [];
    function update() {
      frame = 0;
      if (dirty) {
        dirty = false;
        hits = anchors.flatMap(anchor => {
          const index = anchor.quote - 1;
          const quote = quotes[index];
          const hit = quote?.comment && locate(root!, quote, anchor);
          return hit ? [{ index, hit }] : [];
        });
        if (CSS.highlights) CSS.highlights.set('axon-draft', new Highlight(...hits.flatMap(item => item.hit.ranges)));
      }
      const next: MarkerGroup[] = [];
      for (const { index, hit } of hits) {
        const rect = Array.from(hit.ranges.at(-1)!.getClientRects()).filter(r => r.width).at(-1);
        const clip = hit.element.closest(scrollSelector)?.getBoundingClientRect();
        if (!rect || !clip || rect.bottom <= clip.top || rect.top >= clip.bottom || rect.right < clip.left) continue;
        const overlayLeft = overlayRightEdge(root!, hit.element);
        const clipRight = overlayLeft !== undefined ? Math.min(clip.right, overlayLeft) : clip.right;
        if (rect.right > clipRight + 1) continue;
        const host = hit.element.closest('dialog[open]') || document.body;
        const x = Math.min(rect.right + 4, clipRight - 26);
        const y = Math.max(clip.top + 2, rect.top - 10);
        if (x < clip.left) continue;
        const existing = next.find(g => g.host === host && Math.abs(g.x - x) < 26 && Math.abs(g.y - y) < 24);
        if (existing) {
          existing.indices.push(index);
          existing.indices.sort((a, b) => a - b);
          existing.key = existing.indices.join('-');
          const groupWidth = existing.indices.length === 2 ? 36 : 42;
          existing.x = Math.max(clip.left, Math.min(Math.max(existing.x, x), clipRight - groupWidth - 4));
        } else {
          next.push({ key: String(index), indices: [index], x, y, host });
        }
      }
      setGroups(next);
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    const mutations = new MutationObserver(records => {
      if (!records.some(record => record.target instanceof Element
        ? !record.target.closest('.composer, .quote-marker, .quote-marker-picker, .quote-editor') : true)) return;
      dirty = true;
      schedule();
    });
    mutations.observe(root, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['open', 'hidden', 'data-file-digest', 'data-quote-block', 'data-presentation-id', 'data-quote-source'] });
    const resize = new ResizeObserver(schedule);
    resize.observe(root);
    root.querySelectorAll('.chat-presentation,.conversation-scroll,.file-preview,.chat-work-main,.chat-right-drawer').forEach(el => resize.observe(el));
    document.addEventListener('scroll', schedule, true);
    window.addEventListener('resize', schedule);
    update();
    return () => {
      cancelAnimationFrame(frame);
      mutations.disconnect();
      resize.disconnect();
      document.removeEventListener('scroll', schedule, true);
      window.removeEventListener('resize', schedule);
      CSS.highlights?.delete('axon-draft');
    };
  }, [scope, quotes, anchors]);

  const activeGroup = picker ? groups.find(g => g.key === picker.key && g.indices.length > 1) : undefined;

  useEffect(() => {
    if (!activeGroup || !picker) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Element && !event.target.closest('.quote-marker-picker') && event.target !== picker.trigger) {
        setPicker(undefined);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setPicker(undefined);
        picker.trigger.focus({ preventScroll: true });
      }
    };
    const dismiss = () => setPicker(undefined);
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('scroll', dismiss, true);
    window.addEventListener('resize', dismiss);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('scroll', dismiss, true);
      window.removeEventListener('resize', dismiss);
    };
  }, [activeGroup, picker]);

  useLayoutEffect(() => {
    if (!activeGroup || !picker || !pickerRef.current) return;
    const node = pickerRef.current;
    const rect = picker.trigger.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = node;
    const left = Math.max(8, Math.min(rect.left + (rect.width - width) / 2, window.innerWidth - width - 8));
    const above = rect.top - height - 6;
    const top = above >= 8 ? above : Math.min(rect.bottom + 6, window.innerHeight - height - 8);
    node.style.left = left + 'px';
    node.style.top = Math.max(8, top) + 'px';
    node.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
  }, [activeGroup, picker]);

  return <>
    {groups.map(group => {
      const single = group.indices.length === 1;
      const first = group.indices[0]!;
      const labelText = single ? String(first + 1)
        : group.indices.length === 2 ? group.indices.map(i => i + 1).join('·')
        : group.indices.length + ' 条';
      const ariaLabel = single
        ? '编辑批注 ' + (first + 1)
        : '选择重叠批注：' + group.indices.map(i => i + 1).join('、');
      const title = single
        ? quotes[first]?.comment
        : group.indices.map(i => (i + 1) + '. ' + (quotes[i]?.comment || quotes[i]?.text)).join('\n');
      return createPortal(
        <button type="button"
          className={single ? 'quote-marker' : 'quote-marker quote-marker-group'}
          style={{ left: group.x, top: group.y }}
          aria-label={ariaLabel}
          aria-expanded={!single ? activeGroup?.key === group.key : undefined}
          aria-haspopup={!single ? 'menu' : undefined}
          title={title}
          onClick={e => {
            if (single) {
              setPicker(undefined);
              open(first, e.currentTarget);
            } else {
              const trigger = e.currentTarget;
              setPicker(prev => prev?.key === group.key ? undefined : { key: group.key, trigger });
            }
          }}>{labelText}</button>,
        group.host,
        group.key,
      );
    })}
    {activeGroup && picker && createPortal(
      <div ref={pickerRef} className="quote-float quote-marker-picker" role="menu" aria-label="选择批注">
        {activeGroup.indices.map(index => (
          <button key={index} type="button" role="menuitem"
            onClick={() => {
              const trigger = picker.trigger;
              setPicker(undefined);
              open(index, trigger);
            }}>
            <span className="quote-picker-num">#{index + 1}</span>
            <span className="quote-picker-text">{quotes[index]?.comment || quotes[index]?.text}</span>
          </button>
        ))}
      </div>,
      activeGroup.host,
      'picker:' + activeGroup.key,
    )}
  </>;
}
