import { useEffect, useId, useRef, type ReactNode } from 'react';
import { ArrowLeft } from 'lucide-react';

export function ModelSubpage({ title, subtitle, backLabel = '返回模型管理', headerExtra, back, disabled = false, children }: {
  title: string;
  subtitle?: string;
  backLabel?: string;
  headerExtra?: ReactNode;
  back: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  const titleId = useId();
  const section = useRef<HTMLElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const backRef = useRef(back);
  useEffect(() => { backRef.current = back; }, [back]);

  useEffect(() => {
    previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    section.current?.focus();
    const scrollParent = section.current?.closest('.model-management-page');
    if (scrollParent) scrollParent.scrollTop = 0;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || disabled) return;
      if (document.querySelector('dialog[open]')) return;
      event.preventDefault();
      event.stopPropagation();
      backRef.current();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      if (previousFocus.current?.isConnected) previousFocus.current.focus();
    };
  }, [disabled]);

  return <section ref={section} className="model-subpage" role="region" aria-labelledby={titleId} tabIndex={-1}>
    <header className="model-subpage-header">
      <div className="model-subpage-header-main">
        <div className="model-subpage-crumb">
          <button type="button" className="text-action model-subpage-back" disabled={disabled} onClick={back}>
            <ArrowLeft size={15} aria-hidden="true" />
            <span>{backLabel}</span>
          </button>
          <span className="model-subpage-sep" aria-hidden="true">/</span>
          <h2 id={titleId}>{title}</h2>
        </div>
        {subtitle && <p className="model-subpage-subtitle">{subtitle}</p>}
      </div>
      {headerExtra && <div className="model-subpage-header-extra">{headerExtra}</div>}
    </header>
    <div className="model-subpage-card">{children}</div>
  </section>;
}
