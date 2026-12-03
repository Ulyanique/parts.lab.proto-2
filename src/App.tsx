import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { loadCatalog, makeRegistry } from '@/catalog';
import { buildPart, resolveParams } from '@/core/build';
import { buildPartAsync } from '@/core/workerClient';
import type { Val } from '@/core/expr';
import type { BuiltPart, ParamState, PartDef } from '@/core/types';
import { exportBomCSV, exportGLB, exportOBJ, exportSTL, fileBase, saveBlob } from '@/core/export';
import { exportSTEP } from '@/core/step';
import { checkJsonSize, checkInputLimits } from '@/core/limits';
import { deletePreset, loadPresets, savePreset, type PartPreset } from '@/utils/presets';
import { decodeState, encodeState } from '@/utils/url';
import type { Engine } from '@/render/engine';
import { Sidebar } from '@/ui/Sidebar';
import { Viewport } from '@/ui/Viewport';
import { Inspector } from '@/ui/Inspector';

const INITIAL = loadCatalog();

export default function App() {
  const [catalog, setCatalog] = useState<PartDef[]>(INITIAL);
  // Инициализация из URL: хэш содержит id детали и, возможно, параметры.
  const initialFromUrl = (() => {
    const state = decodeState(location.hash);
    if (state && INITIAL.some((p) => p.id === state.partId)) return state;
    return null;
  })();
  const [sel, setSel] = useState<string>(() => {
    const h = decodeURIComponent(location.hash.slice(1));
    return INITIAL.some((p) => p.id === h) ? h : initialFromUrl?.partId ?? 'iso4014';
  });
  const [inputs, setInputs] = useState<Record<string, Record<string, Val>>>(() => {
    if (!initialFromUrl) return {};
    return { [initialFromUrl.partId]: initialFromUrl.params };
  });
  const [mats, setMats] = useState<Record<string, Record<string, string>>>(() => {
    if (!initialFromUrl) return {};
    return { [initialFromUrl.partId]: initialFromUrl.materials };
  });
  const [query, setQuery] = useState('');
  const [part, setPart] = useState<BuiltPart | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [ms, setMs] = useState(0);
  const [exporting, setExporting] = useState<string | null>(null);
  const [presets, setPresets] = useState<PartPreset[]>(() => loadPresets());
  const [panels, setPanels] = useState({ left: false, right: false });
  const engine = useRef<Engine | null>(null);
  // Кэш собранных частей: ключ — def.id + параметры + материалы.
  // Избегает пересборки геометрии при возврате к прежним параметрам
  // (переключение значения туда-обратно).
  const buildCache = useRef<Map<string, BuiltPart>>(new Map());

  const def = catalog.find((p) => p.id === sel) ?? catalog[0];
  const input = inputs[def.id];
  const matSel = mats[def.id];

  const states: ParamState[] = useMemo(() => {
    try { return resolveParams(def, input ?? {}).states; } catch { return []; }
  }, [def, input]);

  useEffect(() => {
    let cancelled = false;
    // Кэш: если эта конфигурация уже собрана, не пересоздавать геометрию.
    const cacheKey = `${def.id}:${JSON.stringify(input ?? {})}:${JSON.stringify(matSel ?? {})}`;
    const cached = buildCache.current.get(cacheKey);
    if (cached) {
      setMs(0);
      setPart((prev) => {
        if (prev && prev !== cached) {
          for (const m of prev.meshes) m.geometry.dispose();
        }
        return cached;
      });
      setError(null);
      setBusy(false);
      return;
    }
    setBusy(true);
    const t = setTimeout(() => {
      buildPartAsync(def, input ?? {}, catalog, matSel ?? {})
        .then(({ part: p, ms: elapsed }) => {
          if (cancelled) {
            for (const m of p.meshes) m.geometry.dispose();
            return;
          }
          // сохранём в кэш до установки, чтобы избежать двойной сборки
          if (buildCache.current.size >= 32) {
            // выбрасываем самый старый вход (Map сохраняет порядок вставки)
            const oldestKey = buildCache.current.keys().next().value;
            if (oldestKey !== undefined) {
              const old = buildCache.current.get(oldestKey);
              if (old) for (const m of old.meshes) m.geometry.dispose();
              buildCache.current.delete(oldestKey);
            }
          }
          buildCache.current.set(cacheKey, p);
          setMs(elapsed);
          setPart((prev) => {
            if (prev) {
              const seen = new Set(p.meshes.map((m) => m.geometry));
              for (const m of prev.meshes) {
                if (!seen.has(m.geometry)) m.geometry.dispose();
              }
            }
            return p;
          });
          setError(null);
          setBusy(false);
        })
        .catch((e) => {
          if (cancelled) return;
          setError((e as Error).message);
          setBusy(false);
        });
    }, 30);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [def, input, matSel, catalog]);

  useEffect(() => {
    history.replaceState(null, '', encodeState(def.id, input ?? {}, matSel ?? {}));
    document.title = `${def.standards[0]?.code} · Geometria`;
  }, [def, input, matSel]);

  const onParam = useCallback((id: string, v: Val) => {
    setInputs((s) => ({ ...s, [def.id]: { ...(s[def.id] ?? {}), [id]: v } }));
  }, [def.id]);
  const onMat = useCallback((slot: string, v: string) => {
    setMats((s) => ({ ...s, [def.id]: { ...(s[def.id] ?? {}), [slot]: v } }));
  }, [def.id]);

  const onSavePreset = useCallback((name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setPresets(savePreset({ name: trimmed, partId: def.id, params: inputs[def.id] ?? {}, mats: mats[def.id] ?? {} }));
  }, [def.id, inputs, mats]);

  const onLoadPreset = useCallback((p: PartPreset) => {
    setInputs((s) => ({ ...s, [p.partId]: { ...p.params } }));
    setMats((s) => ({ ...s, [p.partId]: { ...p.mats } }));
  }, []);

  const onDeletePreset = useCallback((name: string) => {
    setPresets(deletePreset(def.id, name));
  }, [def.id]);

  const onResetParams = useCallback(() => {
    setInputs((s) => {
      const next = { ...s };
      delete next[def.id];
      return next;
    });
    setMats((s) => {
      const next = { ...s };
      delete next[def.id];
      return next;
    });
  }, [def.id]);

  const onApplyJson = useCallback((text: string): string | null => {
    // каталог меняется — кэш сборок для старых параметров неактуален
    buildCache.current.clear();
    try {
      // 1) Лимиты входа — защита от зависаний (размер, глубина, счётчики).
      const sizeErr = checkJsonSize(text);
      if (sizeErr) return sizeErr.message;
      const parsed = JSON.parse(text);
      const limitErrs = checkInputLimits(parsed);
      if (limitErrs.length > 0) {
        return limitErrs.map((e) => `${e.code}: ${e.message}`).join('; ');
      }
      const list: PartDef[] = Array.isArray(parsed) ? parsed : [parsed];
      for (const p of list) {
        if (!p.id || !p.name || !Array.isArray(p.components) || !Array.isArray(p.standards)) throw new Error('Нужны поля id, name, standards[], components[]');
      }
      const next = [...catalog];
      for (const p of list) {
        buildPart(p, {}, makeRegistry([...next.filter((x) => x.id !== p.id), p])); // проверка сборки
        const i = next.findIndex((x) => x.id === p.id);
        if (i >= 0) next[i] = p; else next.push(p);
      }
      setCatalog(next);
      setSel(list[0].id);
      return null;
    } catch (e) {
      return (e as Error).message;
    }
  }, [catalog]);

  const onReset = useCallback(() => {
    const orig = INITIAL.find((p) => p.id === def.id);
    setCatalog((c) => (orig ? c.map((p) => (p.id === def.id ? orig : p)) : c.filter((p) => p.id !== def.id)));
    if (!orig) setSel(INITIAL[0].id);
  }, [def.id]);

  const onExport = useCallback(async (kind: 'stl' | 'obj' | 'glb' | 'png' | 'json' | 'csv' | 'step') => {
    if (!part) return;
    setExporting(kind);
    try {
      const base = fileBase(part);
      if (kind === 'stl') saveBlob(exportSTL(part), `${base}.stl`);
      else if (kind === 'obj') {
        const { obj, mtl } = exportOBJ(part, `${base}.mtl`);
        saveBlob(obj, `${base}.obj`);
        setTimeout(() => saveBlob(mtl, `${base}.mtl`), 500);
      } else if (kind === 'glb') saveBlob(await exportGLB(part), `${base}.glb`);
      else if (kind === 'csv') saveBlob(exportBomCSV(part), `${base}_bom.csv`);
      else if (kind === 'step') saveBlob(new Blob([exportSTEP(part)], { type: 'model/step' }), `${base}.stp`);
      else if (kind === 'png') {
        const b = await engine.current?.snapshot();
        if (b) saveBlob(b, `${base}.png`);
      } else saveBlob(new Blob([JSON.stringify(def, null, 2)], { type: 'application/json' }), `${def.id}.json`);
    } finally {
      setTimeout(() => setExporting(null), 300);
    }
  }, [part, def]);

  return (
    <div className="relative grid h-full w-full grid-cols-[256px_minmax(0,1fr)_320px] bg-white text-neutral-900 max-xl:grid-cols-[220px_minmax(0,1fr)_288px] max-lg:grid-cols-1">
      <div className={`max-lg:absolute max-lg:inset-y-0 max-lg:left-0 max-lg:z-30 max-lg:w-[280px] max-lg:shadow-xl ${panels.left ? '' : 'max-lg:hidden'} min-h-0`}>
        <Sidebar catalog={catalog} sel={def.id} onSel={(id) => { setSel(id); setPanels({ left: false, right: false }); }} query={query} onQuery={setQuery} />
      </div>
      <main className="relative min-h-0 min-w-0">
        <Viewport part={part} busy={busy} error={error} ms={ms} onEngine={(e) => (engine.current = e)} />
        <div className="absolute right-3 top-3 z-20 hidden gap-1.5 max-lg:flex">
          <button className="h-7 border border-neutral-900 bg-white px-2 font-mono text-[10px] uppercase" onClick={() => setPanels((p) => ({ left: !p.left, right: false }))}>Каталог</button>
          <button className="h-7 border border-neutral-900 bg-white px-2 font-mono text-[10px] uppercase" onClick={() => setPanels((p) => ({ right: !p.right, left: false }))}>Деталь</button>
        </div>
      </main>
      <div className={`max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:z-30 max-lg:w-[320px] max-lg:shadow-xl ${panels.right ? '' : 'max-lg:hidden'} min-h-0`}>
        <Inspector
          def={def} states={states} part={part} mats={matSel ?? {}}
          onParam={onParam} onMat={onMat} onApplyJson={onApplyJson} onReset={onReset}
          onExport={onExport} exporting={exporting}
          presets={presets.filter((p) => p.partId === def.id)}
          onSavePreset={onSavePreset}
          onLoadPreset={onLoadPreset}
          onDeletePreset={onDeletePreset}
          hasCustomParams={Object.keys(input ?? {}).length > 0 || Object.keys(matSel ?? {}).length > 0}
          onResetParams={onResetParams}
        />
      </div>
    </div>
  );
}
