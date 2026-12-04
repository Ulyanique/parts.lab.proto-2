import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { loadCatalog, MATERIALS } from '@/catalog';
import { resolveParams } from '@/core/build';
import { buildPartAsync } from '@/core/workerClient';
import type { Val } from '@/core/expr';
import type { BuiltPart, ParamState, PartDef } from '@/core/types';
import { exportBomCSV, exportGLB, exportOBJ, exportSTL, exportSTLAscii, fileBase, saveBlob } from '@/core/export';
import { export3MF } from '@/core/export3mf';
import { exportReportJSON } from '@/core/report';
import { exportSTEP } from '@/core/step';
import { checkJsonSize, checkInputLimits } from '@/core/limits';
import { deletePreset, loadPresets, savePreset, type PartPreset } from '@/utils/presets';
import { encodeState } from '@/utils/url';
import { readPartLink, stripPartLinkQuery } from '@/utils/partLink';
import type { Engine } from '@/render/engine';
import { Sidebar } from '@/ui/Sidebar';
import { Viewport } from '@/ui/Viewport';
import { Inspector, type ExportKind } from '@/ui/Inspector';
import { ErrorBoundary } from '@/ui/ErrorBoundary';
import { useTheme } from '@/ui/theme';
import { t } from '@/i18n';

const INITIAL = loadCatalog();
/** Сколько собранных конфигураций держать в памяти (LRU). */
const BUILD_CACHE_SIZE = 32;

export default function App() {
  const [catalog, setCatalog] = useState<PartDef[]>(INITIAL);
  const { pref: themePref, theme, setPref: setThemePref } = useTheme();
  // Инициализация из ссылки (LABS labs.part-link/1: hash ST-01 или query proto-4, src/utils/partLink.ts).
  // Неизвестная или битая ссылка = «ссылки нет»: открывается деталь по умолчанию.
  const [initialLink] = useState(() => readPartLink(location.hash, location.search, INITIAL, MATERIALS));
  const [sel, setSel] = useState<string>(() => initialLink?.partId ?? 'iso4014');
  const [inputs, setInputs] = useState<Record<string, Record<string, Val>>>(() =>
    initialLink ? { [initialLink.partId]: initialLink.params } : {},
  );
  const [mats, setMats] = useState<Record<string, Record<string, string>>>(() =>
    initialLink ? { [initialLink.partId]: initialLink.materials } : {},
  );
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
  const partRef = useRef<BuiltPart | null>(null);
  useEffect(() => { partRef.current = part; }, [part]);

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
    const cache = buildCache.current;
    // Геометрия, которая больше не в кэше и не на экране, освобождается (AGENTS.md §2.3).
    // Части из кэша не диспоузим: к ним можно вернуться без пересборки.
    const swapTo = (next: BuiltPart) => setPart((prev) => {
      if (prev && prev !== next && ![...cache.values()].includes(prev)) {
        const keep = new Set(next.meshes.map((m) => m.geometry));
        for (const m of prev.meshes) if (!keep.has(m.geometry)) m.geometry.dispose();
      }
      return next;
    });
    const cached = cache.get(cacheKey);
    if (cached) {
      // LRU: перемещаем в конец, чтобы показанная часть вытеснялась последней
      cache.delete(cacheKey);
      cache.set(cacheKey, cached);
      setMs(0);
      swapTo(cached);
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
          if (cache.size >= BUILD_CACHE_SIZE) {
            // вытесняем самый давно использованный вход (Map хранит порядок вставки)
            const oldestKey = cache.keys().next().value;
            if (oldestKey !== undefined) {
              const old = cache.get(oldestKey);
              cache.delete(oldestKey);
              if (old && old !== partRef.current) for (const m of old.meshes) m.geometry.dispose();
            }
          }
          cache.set(cacheKey, p);
          setMs(elapsed);
          swapTo(p);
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

  // Ссылку, вставленную в адресную строку открытой страницы (или Назад/Вперёд), читает тот же reader.
  // Значения и материалы целевой детали заменяются целиком, остальные детали в памяти не трогаются.
  // Наш replaceState событий не порождает, поэтому цикла нет.
  useEffect(() => {
    const onLink = () => {
      const link = readPartLink(location.hash, location.search, catalog, MATERIALS);
      if (!link) return;
      setSel(link.partId);
      setInputs((s) => ({ ...s, [link.partId]: link.params }));
      setMats((s) => ({ ...s, [link.partId]: link.materials }));
    };
    window.addEventListener('hashchange', onLink);
    window.addEventListener('popstate', onLink);
    return () => {
      window.removeEventListener('hashchange', onLink);
      window.removeEventListener('popstate', onLink);
    };
  }, [catalog]);

  useEffect(() => {
    // Писатель — hash ST-01; ключи query proto-4 после чтения убираются, чтобы hash и query не спорили.
    history.replaceState(null, '', location.pathname + stripPartLinkQuery(location.search) + encodeState(def.id, input ?? {}, matSel ?? {}));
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

  /** Каталог меняется — кэш сборок неактуален. Показанную часть не трогаем: её освободит swapTo. */
  const clearBuildCache = useCallback(() => {
    for (const p of buildCache.current.values()) {
      if (p !== partRef.current) for (const m of p.meshes) m.geometry.dispose();
    }
    buildCache.current.clear();
  }, []);

  const onApplyJson = useCallback(async (text: string): Promise<string | null> => {
    clearBuildCache();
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
        if (!p.id || !p.name || !Array.isArray(p.components) || !Array.isArray(p.standards)) throw new Error(t.errors.jsonFields);
      }
      const next = [...catalog];
      for (const p of list) {
        const i = next.findIndex((x) => x.id === p.id);
        if (i >= 0) next[i] = p; else next.push(p);
      }
      // пробная сборка — в воркере (там булево ядро); воркер сразу получает новый каталог,
      // поэтому после setCatalog(next) повторной инициализации не будет
      for (const p of list) await buildPartAsync(p, {}, next, {});
      setCatalog(next);
      setSel(list[0].id);
      return null;
    } catch (e) {
      return (e as Error).message;
    }
  }, [catalog, clearBuildCache]);

  const onReset = useCallback(() => {
    clearBuildCache();
    const orig = INITIAL.find((p) => p.id === def.id);
    setCatalog((c) => (orig ? c.map((p) => (p.id === def.id ? orig : p)) : c.filter((p) => p.id !== def.id)));
    if (!orig) setSel(INITIAL[0].id);
  }, [def.id, clearBuildCache]);

  const onExport = useCallback(async (kind: ExportKind) => {
    if (!part) return;
    setExporting(kind);
    try {
      const base = fileBase(part);
      switch (kind) {
        case 'stl': saveBlob(exportSTL(part), `${base}.stl`); break;
        case 'stla': saveBlob(exportSTLAscii(part), `${base}_ascii.stl`); break;
        case '3mf': saveBlob(await export3MF(part), `${base}.3mf`); break;
        case 'step': saveBlob(new Blob([exportSTEP(part)], { type: 'model/step' }), `${base}.stp`); break;
        case 'glb': saveBlob(await exportGLB(part), `${base}.glb`); break;
        case 'obj': {
          const { obj, mtl } = exportOBJ(part, `${base}.mtl`);
          saveBlob(obj, `${base}.obj`);
          setTimeout(() => saveBlob(mtl, `${base}.mtl`), 500);
          break;
        }
        case 'png': {
          const b = await engine.current?.snapshot();
          if (b) saveBlob(b, `${base}.png`);
          break;
        }
        case 'report': saveBlob(exportReportJSON(part), `${base}_report.json`); break;
        case 'csv': saveBlob(exportBomCSV(part), `${base}_bom.csv`); break;
        case 'json': saveBlob(new Blob([JSON.stringify(def, null, 2)], { type: 'application/json' }), `${def.id}.json`); break;
      }
    } catch (e) {
      setError(t.errors.export(kind.toUpperCase(), (e as Error).message));
    } finally {
      setTimeout(() => setExporting(null), 300);
    }
  }, [part, def]);

  return (
    <div className="relative grid h-full w-full grid-cols-[256px_minmax(0,1fr)_320px] bg-panel text-ink-strong max-xl:grid-cols-[220px_minmax(0,1fr)_288px] max-lg:grid-cols-1">
      <div id="panel-catalog" className={`max-lg:absolute max-lg:inset-y-0 max-lg:left-0 max-lg:z-30 max-lg:w-[280px] max-lg:shadow-xl ${panels.left ? '' : 'max-lg:hidden'} min-h-0`}>
        <Sidebar themePref={themePref} onThemePref={setThemePref} catalog={catalog} sel={def.id} onSel={(id) => { setSel(id); setPanels({ left: false, right: false }); }} query={query} onQuery={setQuery} />
      </div>
      <main className="relative min-h-0 min-w-0">
        <ErrorBoundary scope={t.errors.scopeViewport} compact>
          <Viewport theme={theme} part={part} busy={busy} error={error} ms={ms} onEngine={(e) => (engine.current = e)} />
        </ErrorBoundary>
        <div className="absolute right-3 top-3 z-20 hidden gap-1.5 max-lg:flex">
          <button type="button" aria-expanded={panels.left} aria-controls="panel-catalog" className="h-control border border-ink-strong bg-panel px-2 font-mono text-[10px] uppercase" onClick={() => setPanels((p) => ({ left: !p.left, right: false }))}>{t.layout.catalog}</button>
          <button type="button" aria-expanded={panels.right} aria-controls="panel-part" className="h-control border border-ink-strong bg-panel px-2 font-mono text-[10px] uppercase" onClick={() => setPanels((p) => ({ right: !p.right, left: false }))}>{t.layout.part}</button>
        </div>
      </main>
      <div id="panel-part" className={`max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:z-30 max-lg:w-[320px] max-lg:shadow-xl ${panels.right ? '' : 'max-lg:hidden'} min-h-0`}>
        <ErrorBoundary scope={t.errors.scopeInspector} compact>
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
        </ErrorBoundary>
      </div>
    </div>
  );
}
