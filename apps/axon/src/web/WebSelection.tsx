import { useEffect, useEffectEvent } from 'react';
import { X } from 'lucide-react';
import { randomUUID } from './random-uuid';
import { useApi } from './api';

export function WebSelection({ append, error, setError }: {
  append: (host: string, text: string) => boolean;
  error: string;
  setError: (message: string) => void;
}) {
  const add = useEffectEvent((host: string, text: string) => {
    if (!text || text.length > 8000) setError('选中文字超过 8000 字符，请缩短后重试。');
    else setError(append(host, text) ? '' : '无法引用此选区，请重新选择。');
  });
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
        add(data.domain, data.text);
      }
    }
    window.addEventListener('message', receive);
    parent.postMessage({ type: 'axon-selection-listen', scope, viewId }, origin);
    return () => {
      window.removeEventListener('message', receive);
      setError('');
    };
  }, [viewId, setError]);
  return error ? <div className="attachment-notice" role="alert">
    {error}
    <button type="button" className="icon-button" aria-label="关闭选区提示" onClick={() => setError('')}><X size={15} /></button>
  </div> : null;
}
