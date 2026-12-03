import { useEffect, useRef, useState } from 'react';
import { Engine, type ViewOptions } from '@/render/engine';
import type { BuiltPart } from '@/core/types';

interface Props {
  part: BuiltPart | null;
  busy: boolean;
  error: string | null;
  ms: number;
  onEngine: (e: Engine | null) => void;
}

const Toggle = ({ on, label, onClick }: { on: boolean; label: string; onClick: () => void }) => (
  <button
    onClick={onClick}
    className={`h-6 border px-2 font-mono text-[10px] uppercase tracking-[0.12em] transition-colors ${
      on
        ? 'border-neutral-900 bg-neutral-900 text-white'
        : 'border-neutral-300 bg-white/80 text-neutral-700 hover:border-neutral-900'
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
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const k = e.key.toLowerCase();
      if (k === 'r') eng.current?.fit(true);
      else if (k === 'w') setOpts((o) => ({ ...o, wire: !o.wire }));
      else if (k === 'b') setOpts((o) => ({ ...o, bbox: !o.bbox }));
      else if (k === 's') setOpts((o) => ({ ...o, section: !o.section }));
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
    <div className="relative h-full w-full overflow-hidden bg-[#e3e5e8]">
      <div ref={host} className="absolute inset-0" />
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_58%,rgba(24,28,34,0.10)_100%)]" />

      <div className="pointer-events-none absolute left-5 top-4 max-w-[70%]">
        <div className="font-mono text-[13px] font-medium text-neutral-900">{part?.designation ?? '—'}</div>
        <div className="mt-0.5 text-[11px] text-neutral-500">{part?.def.name}</div>
      </div>

      <div className="absolute bottom-4 left-5 flex items-center gap-1.5">
        <Toggle on={opts.ao} label="AO" onClick={() => set({ ao: !opts.ao })} />
        <Toggle on={opts.wire} label="Каркас" onClick={() => set({ wire: !opts.wire })} />
        <Toggle on={opts.bbox} label="Габариты" onClick={() => set({ bbox: !opts.bbox })} />
        <Toggle on={opts.section} label="Разрез" onClick={() => set({ section: !opts.section })} />
        <Toggle on={opts.rotate} label="Вращение" onClick={() => set({ rotate: !opts.rotate })} />
        <Toggle on={false} label="Сброс вида" onClick={() => eng.current?.fit(true)} />
        {opts.section && (
          <input
            type="range"
            min={-1}
            max={1}
            step={0.01}
            value={opts.sectionOffset}
            onChange={(e) => set({ sectionOffset: parseFloat(e.target.value) })}
            className="ml-2 w-28"
            title="Положение секущей плоскости"
          />
        )}
      </div>

      <div className="pointer-events-none absolute bottom-4 right-5 font-mono text-[10px] uppercase tracking-[0.12em] text-neutral-500">
        {part ? `${Math.round(part.triangles).toLocaleString('ru-RU')} тр. · ${ms} мс` : ''}
      </div>

      {busy && (
        <div className="pointer-events-none absolute right-5 top-4 flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.14em] text-neutral-600">
          <span className="inline-block h-1.5 w-1.5 animate-pulse bg-neutral-900" /> Генерация
        </div>
      )}
      {(error || glError) && (
        <div className="absolute inset-x-5 top-16 border border-red-300 bg-white p-3 font-mono text-[11px] text-red-700">
          {error ?? `WebGL: ${glError}`}
        </div>
      )}
    </div>
  );
}
