import { useEffect, useRef, useState } from 'react';
import { Engine, type ViewOptions } from '@/render/engine';
import type { BuiltPart } from '@/core/types';
import { LOCALE, t } from '@/i18n';
import { hotkeyAction } from './hotkeys';
import { HotkeysDialog } from './HotkeysDialog';

interface Props {
  part: BuiltPart | null;
  busy: boolean;
  error: string | null;
  ms: number;
  onEngine: (e: Engine | null) => void;
}

const Toggle = ({ on, label, hint, onClick }: { on?: boolean; label: string; hint?: string; onClick: () => void }) => (
  <button
    type="button"
    onClick={onClick}
    aria-pressed={on}
    title={hint ?? label}
    className={`h-6 border px-2 font-mono text-[10px] uppercase tracking-[0.12em] transition-colors ${
      'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-neutral-900 ' +
      (on
        ? 'border-neutral-900 bg-neutral-900 text-white'
        : 'border-neutral-300 bg-white/80 text-neutral-700 hover:border-neutral-900')
    }`}
  >
    {label}
  </button>
);

export function Viewport({ part, busy, error, ms, onEngine }: Props) {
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
      className="relative h-full w-full overflow-hidden bg-[#e3e5e8]"
      data-viewport-state={error || glError ? 'error' : busy || !part ? 'busy' : 'ready'}
    >
      <div ref={host} className="absolute inset-0" role="img" aria-label={t.viewport.canvas(part?.designation ?? '—')} />
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_58%,rgba(24,28,34,0.10)_100%)]" />

      <div className="pointer-events-none absolute left-5 top-4 max-w-[70%] max-lg:max-w-[calc(100%-11.5rem)]">
        <div className="font-mono text-[13px] font-medium text-neutral-900">{part?.designation ?? '—'}</div>
        <div className="mt-0.5 text-[11px] text-neutral-500">{part?.def.name}</div>
      </div>

      <div role="toolbar" aria-label={t.viewport.toolbar} className="absolute bottom-4 left-5 flex flex-wrap items-center gap-1.5 max-sm:right-5">
        <Toggle on={opts.ao} label={t.viewport.ao} hint={`${t.viewport.aoHint} · A`} onClick={() => set({ ao: !opts.ao })} />
        <Toggle on={opts.wire} label={t.viewport.wire} hint={`${t.viewport.wire} · W`} onClick={() => set({ wire: !opts.wire })} />
        <Toggle on={opts.bbox} label={t.viewport.bbox} hint={`${t.viewport.bbox} · B`} onClick={() => set({ bbox: !opts.bbox })} />
        <Toggle on={opts.section} label={t.viewport.section} hint={`${t.viewport.section} · S`} onClick={() => set({ section: !opts.section })} />
        <Toggle on={opts.rotate} label={t.viewport.rotate} onClick={() => set({ rotate: !opts.rotate })} />
        <Toggle label={t.viewport.fit} hint={`${t.viewport.fit} · R`} onClick={() => eng.current?.fit(true)} />
        <Toggle label="?" hint={`${t.viewport.help} · ?`} onClick={() => setHelp(true)} />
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

      <div className="pointer-events-none absolute bottom-4 right-5 font-mono text-[10px] uppercase tracking-[0.12em] text-neutral-500">
        {part ? t.viewport.stats(Math.round(part.triangles).toLocaleString(LOCALE), ms) : ''}
      </div>

      {busy && (
        <div role="status" className="pointer-events-none absolute right-5 top-4 flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.14em] text-neutral-600">
          <span aria-hidden="true" className="inline-block h-1.5 w-1.5 animate-pulse bg-neutral-900" /> {t.viewport.busy}
        </div>
      )}
      {(error || glError) && (
        <div role="alert" className="absolute inset-x-5 top-16 border border-red-300 bg-white p-3 font-mono text-[11px] text-red-700">
          {error ?? `WebGL: ${glError}`}
        </div>
      )}
      <HotkeysDialog open={help} onClose={() => setHelp(false)} />
    </div>
  );
}
