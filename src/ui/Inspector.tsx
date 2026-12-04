import { useEffect, useMemo, useState } from 'react';
import * as THREE from 'three';
import { MATERIALS } from '@/catalog';
import type { BomItem, BuiltPart, ParamState, PartDef } from '@/core/types';
import type { Val } from '@/core/expr';
import type { PartPreset } from '@/utils/presets';
import { fmtNum } from '@/i18n';
import { copyText } from '@/utils/clipboard';

type Tab = 'params' | 'dims' | 'bom' | 'json';

/** Форматы экспорта. Основные — сразу на панели, остальные — в раскрываемом блоке «Ещё». */
export type ExportKind = 'stl' | 'stla' | 'obj' | 'glb' | '3mf' | 'step' | 'png' | 'json' | 'report' | 'csv';

interface ExportFormat { kind: ExportKind; label: string; hint: string }

const EXPORT_PRIMARY: ExportFormat[] = [
  { kind: 'stl', label: 'STL', hint: 'Бинарный STL · мм, Z вверх' },
  { kind: '3mf', label: '3MF', hint: '3MF для слайсеров · мм, цвета материалов' },
  { kind: 'step', label: 'STEP', hint: 'STEP AP203 · тесселированное B-rep тело, мм' },
  { kind: 'glb', label: 'GLB', hint: 'glTF 2.0 · PBR-материалы, метры, Y вверх' },
  { kind: 'png', label: 'PNG', hint: 'Снимок вьюпорта' },
];

const EXPORT_MORE: ExportFormat[] = [
  { kind: 'stla', label: 'STL ASCII', hint: 'Текстовый STL — читаемый, удобен для diff' },
  { kind: 'obj', label: 'OBJ', hint: 'Wavefront OBJ + MTL · мм, Z вверх' },
  { kind: 'report', label: 'Отчёт', hint: 'Отчёт JSON: параметры, размеры, масса, BOM' },
  { kind: 'csv', label: 'BOM CSV', hint: 'Спецификация для Excel / LibreOffice' },
  { kind: 'json', label: 'Описание', hint: 'Исходное JSON-описание детали (PartDef)' },
];

interface Props {
  def: PartDef;
  states: ParamState[];
  part: BuiltPart | null;
  mats: Record<string, string>;
  onParam: (id: string, v: Val) => void;
  onMat: (slot: string, v: string) => void;
  onApplyJson: (text: string) => Promise<string | null>;
  onReset: () => void;
  onExport: (kind: ExportKind) => void;
  exporting: string | null;
  presets: PartPreset[];
  onSavePreset: (name: string) => void;
  onLoadPreset: (p: PartPreset) => void;
  onDeletePreset: (name: string) => void;
  hasCustomParams: boolean;
  onResetParams: () => void;
}

const num = (v: number, d = 3) => fmtNum(v, d);

const Label = ({ children }: { children: React.ReactNode }) => (
  <div className="mb-1 font-mono text-[10px] uppercase tracking-[0.14em] text-neutral-500">{children}</div>
);

const selectCls = 'h-8 w-full cursor-pointer border border-neutral-300 bg-white pl-2.5 font-mono text-[12px] outline-none transition-colors hover:border-neutral-500 focus:border-neutral-900';

function bbox(part: BuiltPart) {
  const box = new THREE.Box3();
  const tmp = new THREE.Box3();
  for (const m of part.meshes) {
    if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
    tmp.copy(m.geometry.boundingBox!).applyMatrix4(m.matrix);
    box.union(tmp);
  }
  return box.getSize(new THREE.Vector3());
}

function Bom({ item, depth = 0 }: { item: BomItem; depth?: number }) {
  return (
    <>
      <tr className="border-b border-neutral-100 align-top">
        <td className="py-1.5 pr-2" style={{ paddingLeft: depth * 12 }}>
          <div className={depth === 0 ? 'font-medium text-neutral-900' : 'text-neutral-800'}>{item.name}</div>
          {item.designation && item.designation !== item.name && <div className="font-mono text-[10px] text-neutral-400">{item.designation}</div>}
          {item.material && <div className="text-[10.5px] text-neutral-500">{item.material}</div>}
        </td>
        <td className="py-1.5 pr-2 text-right font-mono text-neutral-700">{item.qty}</td>
        <td className="py-1.5 text-right font-mono text-neutral-700">{num(item.mass, 2)}</td>
      </tr>
      {item.children?.map((c, i) => <Bom key={i} item={c} depth={depth + 1} />)}
    </>
  );
}

export function Inspector({ def, states, part, mats, onParam, onMat, onApplyJson, onReset, onExport, exporting, presets, onSavePreset, onLoadPreset, onDeletePreset, hasCustomParams, onResetParams }: Props) {
  const [tab, setTab] = useState<Tab>('params');
  const [draft, setDraft] = useState('');
  const [presetName, setPresetName] = useState('');
  const [presetsOpen, setPresetsOpen] = useState(false);
  const [jsonErr, setJsonErr] = useState<string | null>(null);
  const [exportMore, setExportMore] = useState(false);
  const [linkState, setLinkState] = useState<'idle' | 'ok' | 'fail'>('idle');
  useEffect(() => {
    if (linkState === 'idle') return;
    const t = setTimeout(() => setLinkState('idle'), 1800);
    return () => clearTimeout(t);
  }, [linkState]);
  useEffect(() => { setDraft(JSON.stringify(def, null, 2)); setJsonErr(null); }, [def]);

  const size = useMemo(() => (part ? bbox(part) : null), [part]);
  const tabs: [Tab, string][] = [['params', 'Параметры'], ['dims', 'Размеры'], ['bom', 'Состав'], ['json', 'JSON']];

  return (
    <aside className="flex h-full min-h-0 flex-col border-l border-neutral-200 bg-white">
      <div className="shrink-0 border-b border-neutral-200 px-4 pb-3 pt-3.5">
        <div className="font-mono text-[10px] uppercase tracking-[0.16em] text-neutral-500">{def.standards[0]?.code}</div>
        <h1 className="mt-1 text-[14px] font-semibold leading-snug">{def.name}</h1>
        {def.sub && <div className="mt-0.5 text-[11px] text-neutral-500">{def.sub}</div>}
      </div>

      <div
        role="tablist"
        aria-label="Разделы детали"
        className="flex shrink-0 border-b border-neutral-200"
        onKeyDown={(e) => {
          // WAI-ARIA Tabs: стрелки / Home / End переключают вкладки
          const i = tabs.findIndex(([id]) => id === tab);
          const n = tabs.length;
          const next = e.key === 'ArrowRight' ? (i + 1) % n : e.key === 'ArrowLeft' ? (i - 1 + n) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
          if (next < 0) return;
          e.preventDefault();
          setTab(tabs[next][0]);
          document.getElementById(`tab-${tabs[next][0]}`)?.focus();
        }}
      >
        {tabs.map(([id, name]) => (
          <button
            key={id}
            id={`tab-${id}`}
            type="button"
            role="tab"
            aria-selected={tab === id}
            aria-controls="inspector-panel"
            tabIndex={tab === id ? 0 : -1}
            onClick={() => setTab(id)}
            className={`relative h-9 flex-1 font-mono text-[10px] uppercase tracking-[0.12em] transition-colors ${tab === id ? 'text-neutral-900' : 'text-neutral-400 hover:text-neutral-700'}`}
          >
            {name}
            {tab === id && <span aria-hidden="true" className="absolute inset-x-0 bottom-[-1px] h-[2px] bg-neutral-900" />}
          </button>
        ))}
      </div>

      <div id="inspector-panel" role="tabpanel" aria-labelledby={`tab-${tab}`} className="min-h-0 flex-1 overflow-y-auto">
        {tab === 'params' && (
          <div className="space-y-4 px-4 py-4">
            <div className="border-b border-neutral-200 pb-3">
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setPresetsOpen((v) => !v)}
                  className="flex flex-1 items-center justify-between font-mono text-[10px] uppercase tracking-[0.12em] text-neutral-500 hover:text-neutral-900"
                >
                  <span>Пресеты{presets.length > 0 ? ` (${presets.length})` : ''}</span>
                  <span>{presetsOpen ? '▾' : '▸'}</span>
                </button>
                {hasCustomParams && (
                  <button
                    type="button"
                    onClick={onResetParams}
                    className="font-mono text-[10px] uppercase tracking-[0.1em] text-neutral-500 underline-offset-2 hover:text-neutral-900 hover:underline"
                    title="Сбросить параметры и материалы"
                  >
                    Сброс
                  </button>
                )}
                <button
                  type="button"
                  onClick={async () => setLinkState((await copyText(location.href)) ? 'ok' : 'fail')}
                  className="font-mono text-[10px] uppercase tracking-[0.1em] text-neutral-500 underline-offset-2 hover:text-neutral-900 hover:underline"
                  title="Скопировать ссылку на эту конфигурацию (деталь, параметры, материалы)"
                >
                  <span aria-live="polite">{linkState === 'ok' ? 'Скопировано' : linkState === 'fail' ? 'Не удалось' : 'Ссылка'}</span>
                </button>
              </div>
              {presetsOpen && (
                <div className="mt-2">
                  <div className="flex gap-1.5">
                    <input
                      value={presetName}
                      onChange={(e) => setPresetName(e.target.value)}
                      placeholder="Название..."
                      className="h-7 min-w-0 flex-1 border border-neutral-300 px-2 text-xs outline-none focus:border-neutral-900"
                    />
                    <button
                      onClick={() => { if (presetName.trim()) { onSavePreset(presetName); setPresetName(''); } }}
                      className="h-7 border border-neutral-900 px-2.5 font-mono text-[10px] uppercase tracking-[0.1em] hover:bg-neutral-900 hover:text-white"
                    >
                      Сохр.
                    </button>
                  </div>
                  {presets.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {presets.map((p) => (
                        <span key={p.name} className="inline-flex items-center border border-neutral-300 bg-neutral-50 text-[11px]">
                          <button onClick={() => onLoadPreset(p)} className="px-2 py-0.5 hover:bg-neutral-200">{p.name}</button>
                          <button onClick={() => onDeletePreset(p.name)} className="border-l border-neutral-300 px-1.5 py-0.5 text-neutral-500 hover:bg-red-50 hover:text-red-700" title="Удалить" aria-label={`Удалить пресет «${p.name}»`}>×</button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
            {states.map((s) => {
              const p = s.def;
              return (
                <div key={p.id}>
                  <Label>{p.label}{p.unit ? `, ${p.unit}` : ''}</Label>
                  {p.type === 'number' ? (
                    <div className="flex items-center gap-2">
                      <input
                        type="number" min={s.min} max={s.max} step={p.step ?? 1} value={s.value}
                        onChange={(e) => onParam(p.id, e.target.value === '' ? 0 : parseFloat(e.target.value))}
                        className="h-8 w-full border border-neutral-300 px-2.5 font-mono text-[12px] outline-none hover:border-neutral-500 focus:border-neutral-900"
                      />
                      <span className="shrink-0 font-mono text-[10px] text-neutral-400">{num(s.min ?? 0, 0)}–{num(s.max ?? 0, 0)}</span>
                    </div>
                  ) : (
                    <select
                      className={selectCls}
                      value={String(s.value)}
                      onChange={(e) => {
                        const o = s.options?.find((x) => String(x.v) === e.target.value);
                        onParam(p.id, (o?.v ?? e.target.value) as Val);
                      }}
                    >
                      {s.options?.map((o) => <option key={String(o.v)} value={String(o.v)}>{o.label}</option>)}
                    </select>
                  )}
                </div>
              );
            })}

            {def.materials && Object.entries(def.materials).map(([slot, m]) => {
              const cur = mats[slot] ?? m.default;
              return (
                <div key={slot}>
                  <Label>{m.label}</Label>
                  <div className="flex items-center gap-2">
                    <span className="h-8 w-3 shrink-0 border border-neutral-300" style={{ background: MATERIALS[cur]?.color }} />
                    <select className={selectCls} value={cur} onChange={(e) => onMat(slot, e.target.value)}>
                      {m.options.map((o) => <option key={o} value={o}>{MATERIALS[o]?.name ?? o}</option>)}
                    </select>
                  </div>
                </div>
              );
            })}

            <div className="border-t border-neutral-200 pt-4">
              <Label>Стандарты</Label>
              <ul className="space-y-1.5">
                {def.standards.map((s) => (
                  <li key={s.code} className="flex items-start gap-2">
                    <span className="mt-[1px] inline-flex h-4 min-w-[28px] items-center justify-center border border-neutral-300 px-1 font-mono text-[9.5px] text-neutral-600">{s.rel ?? ''}</span>
                    <span>
                      <span className="font-mono text-[11.5px] text-neutral-900">{s.code}</span>
                      {s.note && <span className="block text-[10.5px] leading-snug text-neutral-500">{s.note}</span>}
                    </span>
                  </li>
                ))}
              </ul>
              <div className="mt-2 text-[10px] text-neutral-400">= идентичен · ≈ близкий аналог · осн. — основной в каталоге</div>
              {def.checked && (
                <div className="mt-1.5 border-t border-neutral-100 pt-1.5 text-[10px] leading-snug text-neutral-400">
                  Сверено {def.checked.date.split('-').reverse().join('.')}
                  {def.checked.source && def.checked.source !== '—' ? ` · ${def.checked.source}` : ''}
                </div>
              )}
              {(() => {
                // вариант со своей сверкой (patch по другому стандарту) — показываем, когда он выбран
                const vs = states.find((s) => s.def.type === 'variant');
                const v = vs ? def.variants?.find((x) => x.id === vs.value) : undefined;
                if (!v?.checked) return null;
                return (
                  <div className="mt-1 text-[10px] leading-snug text-neutral-400">
                    {v.id}: сверено {v.checked.date.split('-').reverse().join('.')} · {v.checked.source}
                  </div>
                );
              })()}
            </div>

            {part && (
              <div className="border-t border-neutral-200 pt-4">
                <Label>Расчёт по геометрии</Label>
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 font-mono text-[12px]">
                  <dt className="text-neutral-500">Масса</dt>
                  <dd className="text-right">{part.mass >= 1000 ? `${num(part.mass / 1000, 3)} кг` : `${num(part.mass, 2)} г`}</dd>
                  <dt className="text-neutral-500">Объём</dt>
                  <dd className="text-right">{num(part.volume / 1000, 3)} см³</dd>
                  <dt className="text-neutral-500">Габариты</dt>
                  <dd className="text-right">{size ? `${num(size.x, 2)} × ${num(size.y, 2)} × ${num(size.z, 2)} мм` : '—'}</dd>
                  <dt className="text-neutral-500">Тел</dt>
                  <dd className="text-right">{part.meshes.length}</dd>
                </dl>
              </div>
            )}
            {def.notes && (
              <div className="border-t border-neutral-200 pt-4">
                <Label>Примечания</Label>
                <ul className="space-y-1 text-[11px] leading-snug text-neutral-600">
                  {def.notes.map((n, i) => <li key={i}>— {n}</li>)}
                </ul>
              </div>
            )}
          </div>
        )}

        {tab === 'dims' && (
          <div className="px-4 py-4">
            <table className="w-full text-[12px]">
              <tbody>
                {part?.dims.map((d) => (
                  <tr key={d.id} className="border-b border-neutral-100">
                    <td className="py-2 pr-3 text-neutral-600">{d.label}</td>
                    <td className="py-2 text-right font-mono text-neutral-900">{num(d.value)}</td>
                    <td className="w-8 py-2 pl-2 font-mono text-[10px] text-neutral-400">{d.unit}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-4 text-[10.5px] leading-snug text-neutral-400">
              Значения — из таблицы стандарта (номинал / среднее значение поля допуска). Геометрия строится по ним без упрощений профиля.
            </p>
          </div>
        )}

        {tab === 'bom' && part && (
          <div className="px-4 py-4">
            <table className="w-full text-[12px]">
              <thead>
                <tr className="border-b border-neutral-300 font-mono text-[9.5px] uppercase tracking-[0.12em] text-neutral-500">
                  <th className="pb-1.5 text-left font-normal">Позиция</th>
                  <th className="pb-1.5 pr-2 text-right font-normal">Шт</th>
                  <th className="pb-1.5 text-right font-normal">г</th>
                </tr>
              </thead>
              <tbody>{part.bom.children?.map((c, i) => <Bom key={i} item={c} />) ?? <Bom item={part.bom} />}</tbody>
              <tfoot>
                <tr className="font-mono">
                  <td className="pt-2 text-neutral-500" colSpan={2}>Итого</td>
                  <td className="pt-2 text-right">{num(part.mass, 2)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}

        {tab === 'json' && (
          <div className="flex h-full flex-col px-4 py-4">
            <p className="mb-2 text-[10.5px] leading-snug text-neutral-500">
              Деталь целиком описана JSON: параметры, таблицы стандарта, формулы и дерево операций. Правьте и применяйте — геометрия пересоберётся.
            </p>
            <textarea
              value={draft}
              spellCheck={false}
              onChange={(e) => setDraft(e.target.value)}
              className="min-h-[300px] w-full flex-1 resize-none border border-neutral-300 bg-neutral-50 p-2.5 font-mono text-[10.5px] leading-[1.5] outline-none focus:border-neutral-900"
            />
            {jsonErr && <div className="mt-2 break-words font-mono text-[10.5px] text-red-700">{jsonErr}</div>}
            <div className="mt-2 flex gap-1.5">
              <button className="h-7 flex-1 border border-neutral-900 bg-neutral-900 font-mono text-[10px] uppercase tracking-[0.12em] text-white hover:bg-neutral-700" onClick={() => void onApplyJson(draft).then(setJsonErr)}>Применить</button>
              <button className="h-7 flex-1 border border-neutral-300 font-mono text-[10px] uppercase tracking-[0.12em] hover:border-neutral-900" onClick={() => { onReset(); setJsonErr(null); }}>Сбросить</button>
              <label className="flex h-7 flex-1 cursor-pointer items-center justify-center border border-neutral-300 font-mono text-[10px] uppercase tracking-[0.12em] hover:border-neutral-900">
                Загрузить
                <input
                  type="file" accept="application/json,.json" className="hidden"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    const t = await f.text();
                    setDraft(t);
                    setJsonErr(await onApplyJson(t));
                    e.target.value = '';
                  }}
                />
              </label>
            </div>
          </div>
        )}
      </div>

      <div className="shrink-0 border-t border-neutral-200 px-4 pb-4 pt-3">
        <Label>Экспорт модели · мм</Label>
        <div className="grid grid-cols-5 gap-1.5">
          {EXPORT_PRIMARY.map((f) => <ExportButton key={f.kind} f={f} part={part} exporting={exporting} onExport={onExport} />)}
        </div>
        <button
          type="button"
          aria-expanded={exportMore}
          aria-controls="export-more"
          onClick={() => setExportMore((v) => !v)}
          className="mt-2 font-mono text-[10px] uppercase tracking-[0.12em] text-neutral-500 hover:text-neutral-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-neutral-900"
        >
          {exportMore ? '− Скрыть форматы' : '+ Ещё форматы'}
        </button>
        {exportMore && (
          <div id="export-more" className="mt-1.5 grid grid-cols-3 gap-1.5">
            {EXPORT_MORE.map((f) => <ExportButton key={f.kind} f={f} part={part} exporting={exporting} onExport={onExport} />)}
          </div>
        )}
        <div className="mt-2 text-[10px] leading-snug text-neutral-400">STL/3MF/STEP/OBJ — мм, Z вверх · GLB — метры, Y вверх · полигональная сетка</div>
      </div>
    </aside>
  );
}

function ExportButton({ f, part, exporting, onExport }: { f: ExportFormat; part: BuiltPart | null; exporting: string | null; onExport: (k: ExportKind) => void }) {
  const busy = exporting === f.kind;
  return (
    <button
      type="button"
      title={f.hint}
      aria-label={`Экспорт: ${f.hint}`}
      aria-busy={busy}
      disabled={!part || exporting !== null}
      onClick={() => onExport(f.kind)}
      className="h-8 truncate border border-neutral-900 px-1 font-mono text-[10.5px] uppercase tracking-[0.08em] transition-colors hover:bg-neutral-900 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-900 disabled:cursor-not-allowed disabled:border-neutral-200 disabled:text-neutral-300 disabled:hover:bg-transparent disabled:hover:text-neutral-300"
    >
      {busy ? '…' : f.label}
    </button>
  );
}
