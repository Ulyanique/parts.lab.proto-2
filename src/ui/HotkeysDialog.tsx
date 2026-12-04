import { useEffect, useRef } from 'react';
import { t } from '@/i18n';
import { HOTKEYS } from './hotkeys';

interface Props {
  open: boolean;
  onClose: () => void;
}

/**
 * Подсказка по горячим клавишам. Нативный `<dialog>` + `showModal()` даёт доступность «из коробки»:
 * ловушку фокуса, закрытие по Esc, `aria-modal`, возврат фокуса на вызвавший элемент.
 */
export function HotkeysDialog({ open, onClose }: Props) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal?.();
    else if (!open && d.open) d.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby="hotkeys-title"
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose(); // клик по подложке
      }}
      className="m-auto w-[min(92vw,380px)] border border-ink-strong bg-panel p-0 text-ink-strong backdrop:bg-scrim"
    >
      <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
        <h2 id="hotkeys-title" className="font-mono text-[10.5px] uppercase tracking-[0.16em]">
          {t.hotkeys.title}
        </h2>
        <button
          type="button"
          onClick={onClose}
          aria-label={t.hotkeys.close}
          className="h-control w-control font-mono text-[14px] leading-none text-ink-muted hover:text-ink-strong focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
        >
          ×
        </button>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 px-4 py-3 text-[12px]">
        {HOTKEYS.map((h) => (
          <div key={h.action} className="contents">
            <dt className="flex gap-1">
              {h.keys.map((k) => (
                <kbd
                  key={k}
                  className="inline-flex h-5 min-w-5 items-center justify-center border border-line-strong px-1 font-mono text-[10.5px]"
                >
                  {k}
                </kbd>
              ))}
            </dt>
            <dd className="text-ink">{h.label}</dd>
          </div>
        ))}
      </dl>
      <div className="space-y-1.5 border-t border-line px-4 py-3 text-[10.5px] leading-snug text-ink-muted">
        <p>{t.hotkeys.mouse}</p>
        <p>{t.hotkeys.note}</p>
      </div>
    </dialog>
  );
}
