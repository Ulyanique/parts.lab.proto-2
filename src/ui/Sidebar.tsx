import { useMemo } from 'react';
import { CATEGORIES } from '@/catalog';
import type { PartDef } from '@/core/types';
import { t } from '@/i18n';

interface Props {
  catalog: PartDef[];
  sel: string;
  onSel: (id: string) => void;
  query: string;
  onQuery: (q: string) => void;
}

export function Sidebar({ catalog, sel, onSel, query, onQuery }: Props) {
  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const match = (p: PartDef) =>
      !q || p.name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q) || p.standards.some((s) => s.code.toLowerCase().includes(q)) || (p.sub ?? '').toLowerCase().includes(q);
    const known = CATEGORIES.map((c) => ({ ...c, items: catalog.filter((p) => p.category === c.id && match(p)) }));
    const other = catalog.filter((p) => !CATEGORIES.some((c) => c.id === p.category) && match(p));
    if (other.length) known.push({ id: 'other', name: t.sidebar.other, items: other });
    return known.filter((g) => g.items.length);
  }, [catalog, query]);

  return (
    <aside className="flex h-full min-h-0 flex-col border-r border-neutral-200 bg-white">
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-neutral-200 px-4">
        <div className="flex items-baseline gap-2">
          <span className="text-[13px] font-semibold tracking-[0.02em]">{t.app.name}</span>
          <span className="font-mono text-[10px] text-neutral-400">v1</span>
        </div>
        <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-neutral-500">{t.app.tagline}</span>
      </div>
      <div className="shrink-0 border-b border-neutral-200 px-4 py-2.5">
        <input
          type="search"
          aria-label={t.sidebar.search}
          aria-controls="catalog-nav"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          placeholder={t.sidebar.searchPlaceholder}
          className="h-7 w-full border-0 border-b border-neutral-300 bg-transparent px-0 text-[12px] outline-none placeholder:text-neutral-400 focus:border-neutral-900 [&::-webkit-search-cancel-button]:cursor-pointer"
        />
      </div>
      <nav id="catalog-nav" aria-label={t.sidebar.nav} className="min-h-0 flex-1 overflow-y-auto pb-6">
        {groups.map((g) => (
          <section key={g.id} aria-labelledby={`cat-${g.id}`}>
            <h3 id={`cat-${g.id}`} className="sticky top-0 z-10 flex items-center justify-between bg-white/95 px-4 pb-1.5 pt-4 font-mono text-[10px] uppercase tracking-[0.16em] text-neutral-500 backdrop-blur">
              <span>{g.name}</span>
              <span aria-hidden="true" className="text-neutral-300">{String(g.items.length).padStart(2, '0')}</span>
            </h3>
            <ul>
              {g.items.map((p) => {
                const active = p.id === sel;
                return (
                  <li key={p.id}>
                    <button
                      type="button"
                      aria-current={active ? 'true' : undefined}
                      onClick={() => onSel(p.id)}
                      className={`group relative block w-full px-4 py-2 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-neutral-900 ${active ? 'bg-neutral-100' : 'hover:bg-neutral-50'}`}
                    >
                      <span aria-hidden="true" className={`absolute inset-y-0 left-0 w-[2px] ${active ? 'bg-neutral-900' : 'bg-transparent group-hover:bg-neutral-300'}`} />
                      <span className="block font-mono text-[11px] font-medium text-neutral-900">
                        {p.standards[0]?.code}
                      </span>
                      <span className="block truncate text-[11.5px] leading-snug text-neutral-600">{p.name}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        {!groups.length && <div className="px-4 py-6 text-[11px] text-neutral-400">{t.sidebar.notFound}</div>}
      </nav>
      <div className="shrink-0 border-t border-neutral-200 px-4 py-2.5 font-mono text-[10px] leading-relaxed text-neutral-400">
        {t.sidebar.footer(catalog.length)}
        {/* объявление для скринридеров о числе результатов поиска */}
        <span className="sr-only" aria-live="polite">{query.trim() ? t.sidebar.found(groups.reduce((n, g) => n + g.items.length, 0)) : ''}</span>
      </div>
    </aside>
  );
}
