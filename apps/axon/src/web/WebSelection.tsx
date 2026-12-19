import { useCallback, useEffect, useRef, useState } from 'react';
import { Quote, X } from 'lucide-react';
import { randomUUID } from './random-uuid';
import { useApi } from './api';

interface SelectionOffer { domain: string; text: string }

// Keep unsent excerpts in this panel only. Compare object identity across async preflight.
export function useWebQuote(draft: string) {
  const [offer, setOffer] = useState<SelectionOffer>();
  const current = useRef<SelectionOffer | undefined>(undefined);
  const change = useCallback((next?: SelectionOffer) => {
    current.current = next;
    setOffer(next);
  }, []);
  const value = useCallback(() => current.current, []);
  const prefix = offer ? '网页摘录（' + offer.domain + '）\n' +
    offer.text.split(/\r?\n/).map(line => '> ' + line).join('\n') + '\n\n' : '';
  const error = offer && !offer.text ? '选中文字超过 8000 字符，请缩短后重试。'
    : offer && prefix.length + draft.trim().length > 16000 ? '引用和问题合计过长，请缩短后发送。' : '';
  return { offer, change, value, prefix, error };
}

export function WebSelection({ quote }: { quote: ReturnType<typeof useWebQuote> }) {
  const { offer, change, error } = quote;
  const viewId = useApi().headers['x-axon-view'];
  useEffect(() => {
    const origin = location.ancestorOrigins?.[0];
    if (!viewId || parent === window || !/^chrome-extension:\/\/[a-p]{32}$/.test(origin || '')) return;
    const scope = randomUUID();
    function receive(event: MessageEvent) {
      if (event.source !== parent || event.origin !== origin) return;
      const data = event.data;
      if (data?.type === 'axon-web-selection' && data.scope === scope &&
          typeof data.text === 'string' && typeof data.domain === 'string') {
        change({ text: data.text, domain: data.domain });
      }
    }
    window.addEventListener('message', receive);
    parent.postMessage({ type: 'axon-selection-listen', scope, viewId }, origin);
    return () => {
      window.removeEventListener('message', receive);
      change();
    };
  }, [viewId, change]);
  if (!offer) return null;
  return <div className="web-selection" aria-label="网页选区">
    <div className="selection-bar">
      <Quote size={14} aria-hidden="true" />
      <span title={offer.domain}>{offer.domain}</span>
      {!error && <small>随本条发送</small>}
      <button type="button" aria-label="取消引用" title="取消引用" onClick={() => change()}><X size={15} /></button>
    </div>
    {offer.text && <blockquote>{offer.text}</blockquote>}
    {error && <span role="alert">{error}</span>}
  </div>;
}
