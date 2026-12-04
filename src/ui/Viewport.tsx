import { useEffect, useRef, useState } from 'react';
import { Engine, type ViewOptions } from '@/render/engine';
import type { BuiltPart } from '@/core/types';
import { LOCALE, t } from '@/i18n';
import { hotkeyAction, keyHint } from './hotkeys';
import { HotkeysDialog } from './HotkeysDialog';
import { tokenValue, type Theme } from './theme';

interface Props {
  part: BuiltPart | null;
  busy: boolean;
  error: string | null;
  ms: number;
  onEngine: (e: Engine | null) => void;
  /** действующая тема: фон сцены берётся из токена viewport-mid */
  theme: Theme;
}

const Toggle = ({ on, label, hint, onClick }: { on?: boolean; label: string; hint?: string; onClick: () => void }) => (
  <button
    type="button"
    onClick={onClick}
    aria-pressed={on}
    title={hint ?? label}
    className={`h-control border px-2 font-mono text-[10px] uppercase tracking-[0.12em] transition-colors ${
      'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus ' +
      (on
        ? 'border-ink-strong bg-ink-strong text-panel'
        : 'border-line-strong bg-panel/80 text-ink hover:border-ink-strong')
    }`}
  >
    {label}
  </button>
);

export function Viewport({ part, busy, error, ms, onEngine, theme }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const eng = useRef<Engine | null>(null);
  const [opts, setOpts] = useState<ViewOptions>({
    ao: true,
    wire: false,
    section: false,
    sectionOffset: 0,
    rotate: false,
    bbox: false,
  });
  const [glError, setGlError] = useState<string | null>(null);
  const [help, setHelp] = useState(false);

  useEffect(() => {
    try {
      eng.current = new Engine(host.current!);
      onEngine(eng.current);
    } catch (e) {
      setGlError((e as Error).message);
    }
    return () => {
      eng.current?.dispose();
      eng.current = null;
      onEngine(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    eng.current?.setOptions(opts);
  }, [opts]);
  useEffect(() => {
    // атрибут data-theme уже применён эффектом useTheme (эффекты родителя идут после детей,
    // поэтому читаем на следующем кадре)
    const id = requestAnimationFrame(() => eng.current?.setBackground(tokenValue('--lab-color-viewport-mid')));
    return () => cancelAnimationFrame(id);
  }, [theme]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const action = hotkeyAction(e);
      if (!action) return;
      e.preventDefault();
      if (action === 'fit') eng.current?.fit(true);
      else if (action === 'help') setHelp((v) => !v);
      else setOpts((o) => ({ ...o, [action]: !o[action] }));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => {
    eng.current?.setModel(part);
    eng.current?.setOptions(opts);
  }, [part, opts]);

  const set = (o: Partial<ViewOptions>) => setOpts((s) => ({ ...s, ...o }));

  return (
    <div
      className="relative h-full w-full overflow-hidden bg-viewport-mid"
      data-viewport-state={error || glError ? 'error' : busy || !part ? 'busy' : 'ready'}
    >
      <div ref={host} className="absolute inset-0" role="img" aria-label={t.viewport.canvas(part?.designation ?? '—')} />
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_58%,rgba(24,28,34,0.10)_100%)]" />

      <div className="pointer-events-none absolute left-5 top-4 max-w-[70%] max-lg:max-w-[calc(100%-11.5rem)]">
        <div className="font-mono text-[13px] font-medium text-ink-strong">{part?.designation ?? '—'}</div>
        <div className="mt-0.5 text-[11px] text-ink-muted">{part?.def.name}</div>
      </div>

      <div role="toolbar" aria-label={t.viewport.toolbar} className="absolute bottom-4 left-5 flex flex-wrap items-center gap-1.5 max-sm:right-5">
        <Toggle on={opts.ao} label={t.viewport.ao} hint={`${t.viewport.aoHint} · ${keyHint('ao')}`} onClick={() => set({ ao: !opts.ao })} />
        <Toggle on={opts.wire} label={t.viewport.wire} hint={`${t.viewport.wire} · ${keyHint('wire')}`} onClick={() => set({ wire: !opts.wire })} />
        <Toggle on={opts.bbox} label={t.viewport.bbox} hint={`${t.viewport.bbox} · ${keyHint('bbox')}`} onClick={() => set({ bbox: !opts.bbox })} />
        <Toggle on={opts.section} label={t.viewport.section} hint={`${t.viewport.section} · ${keyHint('section')}`} onClick={() => set({ section: !opts.section })} />
        <Toggle on={opts.rotate} label={t.viewport.rotate} hint={`${t.viewport.rotate} · ${keyHint('rotate')}`} onClick={() => set({ rotate: !opts.rotate })} />
        <Toggle label={t.viewport.fit} hint={`${t.viewport.fit} · ${keyHint('fit')}`} onClick={() => eng.current?.fit(true)} />
        <Toggle label="?" hint={`${t.viewport.help} · ${keyHint('help')}`} onClick={() => setHelp(true)} />
        {opts.section && (
          <input
            type="range"
            min={-1}
            max={1}
            step={0.01}
            value={opts.sectionOffset}
            onChange={(e) => set({ sectionOffset: parseFloat(e.target.value) })}
            className="ml-2 w-28"
            title={t.viewport.sectionOffset}
            aria-label={t.viewport.sectionOffset}
          />
        )}
      </div>

      {/* data-volatile: время сборки меняется от запуска к запуску — эталоны интерфейса его скрывают */}
      <div data-volatile className="pointer-events-none absolute bottom-4 right-5 font-mono text-[10px] uppercase tracking-[0.12em] text-ink-muted">
        {part ? t.viewport.stats(Math.round(part.triangles).toLocaleString(LOCALE), ms) : ''}
      </div>

      {busy && (
        <div role="status" className="pointer-events-none absolute right-5 top-4 flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.14em] text-ink-muted">
          <span aria-hidden="true" className="inline-block h-1.5 w-1.5 animate-pulse bg-ink-strong" /> {t.viewport.busy}
        </div>
      )}
      {(error || glError) && (
        <div role="alert" className="absolute inset-x-5 top-16 border border-danger/50 bg-panel p-3 font-mono text-[11px] text-danger">
          {error ?? `WebGL: ${glError}`}
        </div>
      )}
      <HotkeysDialog open={help} onClose={() => setHelp(false)} />
    </div>
  );
}
