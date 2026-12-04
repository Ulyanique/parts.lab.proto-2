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

const labelCls = 'mb-1 block font-mono text-[10px] uppercase tracking-[0.14em] text-ink-muted';
/** Подпись раздела; с `htmlFor` — настоящий <label> поля (WCAG 1.3.1/4.1.2, axe select-name/label). */
const Label = ({ children, htmlFor }: { children: React.ReactNode; htmlFor?: string }) =>
  htmlFor ? (
    <label htmlFor={htmlFor} className={labelCls}>
      {children}
    </label>
  ) : (
    <div className={labelCls}>{children}</div>
  );

const selectCls = 'h-field w-full cursor-pointer border border-line-strong bg-panel pl-2.5 font-mono text-[12px] outline-none transition-colors hover:border-control focus:border-focus';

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
      <tr className="border-b border-line align-top">
        <td className="py-1.5 pr-2" style={{ paddingLeft: depth * 12 }}>
          <div className={depth === 0 ? 'font-medium text-ink-strong' : 'text-ink'}>{item.name}</div>
          {item.designation && item.designation !== item.name && <div className="font-mono text-[10px] text-ink-faint">{item.designation}</div>}
          {item.material && <div className="text-[10.5px] text-ink-muted">{item.material}</div>}
        </td>
        <td className="py-1.5 pr-2 text-right font-mono text-ink">{item.qty}</td>
        <td className="py-1.5 text-right font-mono text-ink">{num(item.mass, 2)}</td>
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
    <aside className="flex h-full min-h-0 flex-col border-l border-line bg-panel">
      <div className="shrink-0 border-b border-line px-4 pb-3 pt-3.5">
        <div className="font-mono text-[10px] uppercase tracking-[0.16em] text-ink-muted">{def.standards[0]?.code}</div>
        <h1 className="mt-1 text-[14px] font-semibold leading-snug">{def.name}</h1>
        {def.sub && <div className="mt-0.5 text-[11px] text-ink-muted">{def.sub}</div>}
      </div>

      <div
        role="tablist"
        aria-label="Разделы детали"
        className="flex shrink-0 border-b border-line"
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
            className={`relative h-header flex-1 font-mono text-[10px] uppercase tracking-[0.12em] transition-colors ${tab === id ? 'text-ink-strong' : 'text-ink-faint hover:text-ink'}`}
          >
            {name}
            {tab === id && <span aria-hidden="true" className="absolute inset-x-0 bottom-[-1px] h-[2px] bg-ink-strong" />}
          </button>
        ))}
      </div>

      <div id="inspector-panel" role="tabpanel" aria-labelledby={`tab-${tab}`} className="min-h-0 flex-1 overflow-y-auto">
        {tab === 'params' && (
          <div className="space-y-4 px-4 py-4">
            <div className="border-b border-line pb-3">
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  aria-expanded={presetsOpen}
                  onClick={() => setPresetsOpen((v) => !v)}
                  className="flex h-control flex-1 items-center justify-between font-mono text-[10px] uppercase tracking-[0.12em] text-ink-muted hover:text-ink-strong"
                >
                  <span>Пресеты{presets.length > 0 ? ` (${presets.length})` : ''}</span>
                  <span>{presetsOpen ? '▾' : '▸'}</span>
                </button>
                {hasCustomParams && (
                  <button
                    type="button"
                    onClick={onResetParams}
                    className="h-control font-mono text-[10px] uppercase tracking-[0.1em] text-ink-muted underline-offset-2 hover:text-ink-strong hover:underline"
                    title="Сбросить параметры и материалы"
                  >
                    Сброс
                  </button>
                )}
                <button
                  type="button"
                  onClick={async () => setLinkState((await copyText(location.href)) ? 'ok' : 'fail')}
                  className="h-control font-mono text-[10px] uppercase tracking-[0.1em] text-ink-muted underline-offset-2 hover:text-ink-strong hover:underline"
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
                      aria-label="Название пресета"
                      className="h-field min-w-0 flex-1 border border-line-strong px-2 text-xs outline-none focus:border-focus"
                    />
                    <button
                      onClick={() => { if (presetName.trim()) { onSavePreset(presetName); setPresetName(''); } }}
                      className="h-control border border-ink-strong px-2.5 font-mono text-[10px] uppercase tracking-[0.1em] hover:bg-ink-strong hover:text-panel"
                    >
                      Сохр.
                    </button>
                  </div>
                  {presets.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {presets.map((p) => (
                        <span key={p.name} className="inline-flex items-center border border-line-strong bg-bg text-[11px]">
                          <button type="button" onClick={() => onLoadPreset(p)} className="h-control px-2 hover:bg-line">{p.name}</button>
                          <button type="button" onClick={() => onDeletePreset(p.name)} className="h-control border-l border-line-strong px-1.5 text-ink-muted hover:bg-danger/10 hover:text-danger" title="Удалить" aria-label={`Удалить пресет «${p.name}»`}>×</button>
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
                  <Label htmlFor={`param-${p.id}`}>{p.label}{p.unit ? `, ${p.unit}` : ''}</Label>
                  {p.type === 'number' ? (
                    <div className="flex items-center gap-2">
                      <input
                        id={`param-${p.id}`}
                        type="number" min={s.min} max={s.max} step={p.step ?? 1} value={s.value}
                        onChange={(e) => onParam(p.id, e.target.value === '' ? 0 : parseFloat(e.target.value))}
                        className="h-field w-full border border-line-strong px-2.5 font-mono text-[12px] outline-none hover:border-control focus:border-focus"
                      />
                      <span className="shrink-0 font-mono text-[10px] text-ink-faint">{num(s.min ?? 0, 0)}–{num(s.max ?? 0, 0)}</span>
                    </div>
                  ) : (
                    <select
                      id={`param-${p.id}`}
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
                  <Label htmlFor={`mat-${slot}`}>{m.label}</Label>
                  <div className="flex items-center gap-2">
                    {/* data-content-color: цвет образца — данные материала, а не токен интерфейса */}
                    <span data-content-color aria-hidden="true" className="h-field w-3 shrink-0 border border-line-strong" style={{ background: MATERIALS[cur]?.color }} />
                    <select id={`mat-${slot}`} className={selectCls} value={cur} onChange={(e) => onMat(slot, e.target.value)}>
                      {m.options.map((o) => <option key={o} value={o}>{MATERIALS[o]?.name ?? o}</option>)}
                    </select>
                  </div>
                </div>
              );
            })}

            <div className="border-t border-line pt-4">
              <Label>Стандарты</Label>
              <ul className="space-y-1.5">
                {def.standards.map((s) => (
                  <li key={s.code} className="flex items-start gap-2">
                    <span className="mt-[1px] inline-flex h-4 min-w-[28px] items-center justify-center border border-line-strong px-1 font-mono text-[9.5px] text-ink-muted">{s.rel ?? ''}</span>
                    <span>
                      <span className="font-mono text-[11.5px] text-ink-strong">{s.code}</span>
                      {s.note && <span className="block text-[10.5px] leading-snug text-ink-muted">{s.note}</span>}
                    </span>
                  </li>
                ))}
              </ul>
              <div className="mt-2 text-[10px] text-ink-faint">= идентичен · ≈ близкий аналог · осн. — основной в каталоге</div>
              {def.checked && (
                <div className="mt-1.5 border-t border-line pt-1.5 text-[10px] leading-snug text-ink-faint">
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
                  <div className="mt-1 text-[10px] leading-snug text-ink-faint">
                    {v.id}: сверено {v.checked.date.split('-').reverse().join('.')} · {v.checked.source}
                  </div>
                );
              })()}
            </div>

            {part && (
              <div className="border-t border-line pt-4">
                <Label>Расчёт по геометрии</Label>
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 font-mono text-[12px]">
                  <dt className="text-ink-muted">Масса</dt>
                  <dd className="text-right">{part.mass >= 1000 ? `${num(part.mass / 1000, 3)} кг` : `${num(part.mass, 2)} г`}</dd>
                  <dt className="text-ink-muted">Объём</dt>
                  <dd className="text-right">{num(part.volume / 1000, 3)} см³</dd>
                  <dt className="text-ink-muted">Габариты</dt>
                  <dd className="text-right">{size ? `${num(size.x, 2)} × ${num(size.y, 2)} × ${num(size.z, 2)} мм` : '—'}</dd>
                  <dt className="text-ink-muted">Тел</dt>
                  <dd className="text-right">{part.meshes.length}</dd>
                </dl>
              </div>
            )}
            {def.notes && (
              <div className="border-t border-line pt-4">
                <Label>Примечания</Label>
                <ul className="space-y-1 text-[11px] leading-snug text-ink-muted">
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
                  <tr key={d.id} className="border-b border-line">
                    <td className="py-2 pr-3 text-ink-muted">{d.label}</td>
                    <td className="py-2 text-right font-mono text-ink-strong">{num(d.value)}</td>
                    <td className="w-8 py-2 pl-2 font-mono text-[10px] text-ink-faint">{d.unit}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-4 text-[10.5px] leading-snug text-ink-faint">
              Значения — из таблицы стандарта (номинал / среднее значение поля допуска). Геометрия строится по ним без упрощений профиля.
            </p>
          </div>
        )}

        {tab === 'bom' && part && (
          <div className="px-4 py-4">
            <table className="w-full text-[12px]">
              <thead>
                <tr className="border-b border-line-strong font-mono text-[9.5px] uppercase tracking-[0.12em] text-ink-muted">
                  <th className="pb-1.5 text-left font-normal">Позиция</th>
                  <th className="pb-1.5 pr-2 text-right font-normal">Шт</th>
                  <th className="pb-1.5 text-right font-normal">г</th>
                </tr>
              </thead>
              <tbody>{part.bom.children?.map((c, i) => <Bom key={i} item={c} />) ?? <Bom item={part.bom} />}</tbody>
              <tfoot>
                <tr className="font-mono">
                  <td className="pt-2 text-ink-muted" colSpan={2}>Итого</td>
                  <td className="pt-2 text-right">{num(part.mass, 2)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}

        {tab === 'json' && (
          <div className="flex h-full flex-col px-4 py-4">
            <p className="mb-2 text-[10.5px] leading-snug text-ink-muted">
              Деталь целиком описана JSON: параметры, таблицы стандарта, формулы и дерево операций. Правьте и применяйте — геометрия пересоберётся.
            </p>
            <textarea
              value={draft}
              spellCheck={false}
              onChange={(e) => setDraft(e.target.value)}
              className="min-h-[300px] w-full flex-1 resize-none border border-line-strong bg-bg p-2.5 font-mono text-[10.5px] leading-[1.5] outline-none focus:border-focus"
            />
            {jsonErr && <div className="mt-2 break-words font-mono text-[10.5px] text-danger">{jsonErr}</div>}
            <div className="mt-2 flex gap-1.5">
              <button className="h-control flex-1 border border-ink-strong bg-ink-strong font-mono text-[10px] uppercase tracking-[0.12em] text-panel hover:bg-ink" onClick={() => void onApplyJson(draft).then(setJsonErr)}>Применить</button>
              <button className="h-control flex-1 border border-line-strong font-mono text-[10px] uppercase tracking-[0.12em] hover:border-ink-strong" onClick={() => { onReset(); setJsonErr(null); }}>Сбросить</button>
              <label className="flex h-control flex-1 cursor-pointer items-center justify-center border border-line-strong font-mono text-[10px] uppercase tracking-[0.12em] hover:border-ink-strong">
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

      <div className="shrink-0 border-t border-line px-4 pb-4 pt-3">
        <Label>Экспорт модели · мм</Label>
        <div className="grid grid-cols-5 gap-1.5">
          {EXPORT_PRIMARY.map((f) => <ExportButton key={f.kind} f={f} part={part} exporting={exporting} onExport={onExport} />)}
        </div>
        <button
          type="button"
          aria-expanded={exportMore}
          aria-controls="export-more"
          onClick={() => setExportMore((v) => !v)}
          className="mt-2 inline-flex h-control items-center font-mono text-[10px] uppercase tracking-[0.12em] text-ink-muted hover:text-ink-strong focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
        >
          {exportMore ? '− Скрыть форматы' : '+ Ещё форматы'}
        </button>
        {exportMore && (
          <div id="export-more" className="mt-1.5 grid grid-cols-3 gap-1.5">
            {EXPORT_MORE.map((f) => <ExportButton key={f.kind} f={f} part={part} exporting={exporting} onExport={onExport} />)}
          </div>
        )}
        <div className="mt-2 text-[10px] leading-snug text-ink-faint">STL/3MF/STEP/OBJ — мм, Z вверх · GLB — метры, Y вверх · полигональная сетка</div>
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
      aria-label={`${f.label} — ${f.hint}`}
      aria-busy={busy}
      disabled={!part || exporting !== null}
      onClick={() => onExport(f.kind)}
      className="h-control truncate border border-ink-strong px-1 font-mono text-[10.5px] uppercase tracking-[0.08em] transition-colors hover:bg-ink-strong hover:text-panel focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed disabled:border-line disabled:text-ink-faint disabled:hover:bg-transparent disabled:hover:text-ink-faint"
    >
      {busy ? '…' : f.label}
    </button>
  );
}
