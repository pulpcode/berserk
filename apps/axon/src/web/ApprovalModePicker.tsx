import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Check, ChevronDown, Compass, Hand, Shield, ShieldAlert, ShieldCheck } from 'lucide-react';
import type { SessionApprovalMode } from '../contracts/index';

export interface ApprovalModeOption {
  mode: SessionApprovalMode;
  label: string;
  shortLabel: string;
  description: string;
}

export const APPROVAL_MODE_OPTIONS: readonly ApprovalModeOption[] = [
  {
    mode: 'plan',
    label: '规划',
    shortLabel: '规划',
    description: '仅只读查询与输出方案，不修改工作区文件、不执行变更命令或业务提交。',
  },
  {
    mode: 'auto',
    label: '自动审批',
    shortLabel: '自动审批',
    description: '常规工作区读写与授信技能联网自动执行；高风险命令、陌生域名与业务提交需确认。',
  },
  {
    mode: 'manual',
    label: '手动确认',
    shortLabel: '手动确认',
    description: '所有文件修改、命令执行、外部联网与业务操作均逐次手动确认。',
  },
];

function ModeIcon({ mode }: { mode: SessionApprovalMode }) {
  if (mode === 'plan') return <Compass size={13} aria-hidden="true" />;
  if (mode === 'manual') return <Hand size={13} aria-hidden="true" />;
  return <ShieldCheck size={13} aria-hidden="true" />;
}

export function ApprovalModePicker({
  value,
  disabled,
  saving,
  compact = false,
  choose,
}: {
  value: SessionApprovalMode;
  disabled: boolean;
  saving: boolean;
  compact?: boolean;
  choose: (mode: SessionApprovalMode) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const initialFocus = useRef<'selected' | 'first' | 'last'>('selected');
  const panelId = useId();
  const visible = open && !disabled;
  const selected = APPROVAL_MODE_OPTIONS.find(option => option.mode === value) ?? APPROVAL_MODE_OPTIONS[1];

  const ModeShield = selected.mode === 'manual' ? ShieldAlert : selected.mode === 'plan' ? Shield : ShieldCheck;

  useLayoutEffect(() => {
    const popover = panel.current;
    const button = trigger.current;
    if (!visible || !popover || !button) return;
    const place = () => {
      const bounds = button.getBoundingClientRect();
      const { clientWidth: viewportWidth, clientHeight: viewportHeight } = document.documentElement;
      const availableWidth = button.closest('.composer-dock')?.clientWidth ?? viewportWidth;
      const width = Math.min(336, viewportWidth - 24, Math.max(availableWidth - 24, 256));
      const above = bounds.top - 20;
      const below = viewportHeight - bounds.bottom - 20;
      const upward = above >= 220 || above >= below;
      popover.style.width = `${width}px`;
      popover.style.left = `${Math.max(12, Math.min(bounds.right - width, viewportWidth - width - 12))}px`;
      popover.style.maxHeight = `${Math.max(0, Math.min(360, upward ? above : below))}px`;
      popover.style.top = upward ? 'auto' : `${bounds.bottom + 8}px`;
      popover.style.bottom = upward ? `${viewportHeight - bounds.top + 8}px` : 'auto';
    };
    place();
    popover.showPopover();
    const choices = Array.from(popover.querySelectorAll<HTMLButtonElement>('[data-approval-mode-choice]:enabled'));
    const target = initialFocus.current === 'first'
      ? choices[0]
      : initialFocus.current === 'last'
        ? choices.at(-1)
        : choices.find(choice => choice.getAttribute('aria-pressed') === 'true') ?? choices[0];
    (target ?? popover).focus();
    window.addEventListener('resize', place);
    document.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      document.removeEventListener('scroll', place, true);
      if (popover.matches(':popover-open')) popover.hidePopover();
    };
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    const outside = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
    };
  }, [visible]);

  function dismiss() {
    setOpen(false);
    trigger.current?.focus();
  }

  function show(focus: typeof initialFocus.current) {
    initialFocus.current = focus;
    setOpen(true);
  }

  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      dismiss();
      return;
    }
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    const choices = Array.from(panel.current?.querySelectorAll<HTMLButtonElement>('[data-approval-mode-choice]:enabled') ?? []);
    if (!choices.length) return;
    event.preventDefault();
    const index = choices.indexOf(document.activeElement as HTMLButtonElement);
    const step = event.key === 'ArrowDown' ? 1 : -1;
    choices[index === -1 ? (step === 1 ? 0 : choices.length - 1) : (index + step + choices.length) % choices.length]?.focus();
  }

  return (
    <div className="approval-mode-picker" ref={root}>
      <button
        ref={trigger}
        type="button"
        className="approval-mode-trigger"
        aria-label="选择审批模式"
        aria-description={compact ? selected.label : undefined}
        data-approval-mode={selected.mode}
        title={`审批模式：${selected.label} — ${selected.description}`}
        aria-haspopup="dialog"
        aria-expanded={visible}
        aria-controls={visible ? panelId : undefined}
        disabled={disabled}
        onClick={() => (visible ? dismiss() : show('selected'))}
        onKeyDown={event => {
          if (!visible && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault();
            show(event.key === 'ArrowDown' ? 'first' : 'last');
          }
        }}
      >
        {compact ? <ModeShield size={17} aria-hidden="true" /> : <>
          <ModeIcon mode={selected.mode} />
          <span>{selected.shortLabel}</span>
        </>}
        <ChevronDown size={13} aria-hidden="true" />
      </button>
      {saving && <span className="visually-hidden" role="status">正在切换审批模式…</span>}
      {visible && (
        <div
          id={panelId}
          ref={panel}
          popover="manual"
          role="dialog"
          aria-label="选择审批模式"
          tabIndex={-1}
          className="model-picker-popover approval-mode-popover"
          onKeyDown={keyboard}
        >
          <div className="approval-mode-options">
            {APPROVAL_MODE_OPTIONS.map(option => {
              const current = option.mode === value;
              const descId = `${panelId}-${option.mode}-desc`;
              return (
                <button
                  key={option.mode}
                  type="button"
                  data-approval-mode-choice={option.mode}
                  className="approval-mode-option"
                  aria-pressed={current}
                  aria-describedby={descId}
                  onClick={() => {
                    dismiss();
                    if (!current) choose(option.mode);
                  }}
                >
                  <Check size={14} className={current ? '' : 'model-picker-unselected'} aria-hidden="true" />
                  <span className="approval-mode-option-copy">
                    <span className="approval-mode-option-heading">
                      <ModeIcon mode={option.mode} />
                      <span>{option.label}</span>
                      {option.mode === 'auto' && <span className="model-picker-badge-system">默认</span>}
                    </span>
                    <small id={descId}>{option.description}</small>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
