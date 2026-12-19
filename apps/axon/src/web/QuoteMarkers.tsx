import { useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { QuoteAnchor, QuoteReference } from '../contracts/index';
import { locate, scrollSelector, type Hit } from './quoteAnchors';

type Marker = { index: number; x: number; y: number; host: Element };

export function QuoteMarkers({ scope, quotes, anchors, open }: {
  scope: string; quotes: QuoteReference[]; anchors: QuoteAnchor[];
  open: (index: number, button: HTMLElement) => void;
}) {
  const [markers, setMarkers] = useState<Marker[]>([]);
  useLayoutEffect(() => {
    const root = document.querySelector('[data-quote-scope="' + CSS.escape(scope) + '"]');
    if (!root) return;
    let frame = 0;
    // Scrolling changes geometry only. Rebuild ranges when the source DOM changes.
    let dirty = true;
    let hits: {index:number; hit:Hit}[] = [];
    function update() {
      frame = 0;
      if (dirty) {
        dirty = false;
        hits = anchors.flatMap(anchor => {
          const index = anchor.quote - 1;
          const quote = quotes[index];
          const hit = quote?.comment && locate(root!, quote, anchor);
          return hit ? [{index, hit}] : [];
        });
        if (CSS.highlights) CSS.highlights.set('axon-draft', new Highlight(...hits.flatMap(item => item.hit.ranges)));
      }
      const next: Marker[] = [];
      for (const {index, hit} of hits) {
        const rect = Array.from(hit.ranges.at(-1)!.getClientRects()).filter(r => r.width).at(-1);
        const clip = hit.element.closest(scrollSelector)?.getBoundingClientRect();
        if (!rect || !clip || rect.bottom <= clip.top || rect.top >= clip.bottom || rect.right < clip.left || rect.right > clip.right + 1) continue;
        const host = hit.element.closest('dialog[open]') || document.body;
        let x = Math.min(rect.right + 1, clip.right - 21);
        const y = Math.max(clip.top, rect.top - 14);
        while (next.some(m => Math.abs(m.x - x) < 21 && Math.abs(m.y - y) < 21)) x -= 22;
        if (x >= clip.left) next.push({index, x, y, host});
      }
      setMarkers(next);
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    const mutations = new MutationObserver(records => {
      if (!records.some(record => record.target instanceof Element
        ? !record.target.closest('.composer, .quote-marker, .quote-editor') : true)) return;
      dirty = true;
      schedule();
    });
    mutations.observe(root, {childList:true, subtree:true, characterData:true, attributes:true, attributeFilter:['open','hidden','data-file-digest','data-quote-block','data-presentation-id','data-quote-source']});
    const resize = new ResizeObserver(schedule);
    resize.observe(root);
    root.querySelectorAll('.chat-presentation,.conversation-scroll,.file-preview,.chat-work-main').forEach(el => resize.observe(el));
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
  return markers.map(({index, x, y, host}) => createPortal(
    <button type="button" className="quote-marker" style={{left:x,top:y}} aria-label={'编辑批注 ' + (index + 1)}
      title={quotes[index]?.comment} onClick={e => open(index,e.currentTarget)}>{index + 1}</button>, host, String(index)));
}
