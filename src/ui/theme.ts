import { useCallback, useEffect, useState } from 'react';

/**
 * Тема интерфейса (docs/labs/DECISIONS.md D-5, UI-UX proto-3): «система / тёмная / светлая».
 * Выбор хранится в localStorage под общим для LABS ключом `lab.theme` и применяется атрибутом
 * `data-theme` на <html>; «система» — атрибута нет, работает `prefers-color-scheme`
 * (standards/tokens/tokens.css). До первой отрисовки атрибут ставит встроенный скрипт в index.html —
 * без вспышки светлой темы.
 */
export type ThemePref = 'system' | 'dark' | 'light';
export type Theme = 'dark' | 'light';

export const THEME_KEY = 'lab.theme';
export const THEME_ORDER: readonly ThemePref[] = ['system', 'dark', 'light'];

export function parsePref(v: unknown): ThemePref {
  return v === 'dark' || v === 'light' ? v : 'system';
}

/** Следующее значение переключателя по кругу. */
export function nextPref(p: ThemePref): ThemePref {
  return THEME_ORDER[(THEME_ORDER.indexOf(p) + 1) % THEME_ORDER.length];
}

/** Действующая тема: явный выбор либо системная настройка (без настройки — тёмная, как в токенах). */
export function resolveTheme(p: ThemePref, systemLight: boolean): Theme {
  return p === 'system' ? (systemLight ? 'light' : 'dark') : p;
}

function readPref(): ThemePref {
  try {
    return parsePref(localStorage.getItem(THEME_KEY));
  } catch {
    return 'system';
  }
}

const lightQuery = () =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: light)')
    : null;

/** Выбор пользователя, его смена и действующая тема (для 3D-фона и т. п.). */
export function useTheme(): { pref: ThemePref; theme: Theme; setPref: (p: ThemePref) => void } {
  const [pref, setPrefState] = useState<ThemePref>(readPref);
  const [systemLight, setSystemLight] = useState(() => lightQuery()?.matches ?? false);

  useEffect(() => {
    const q = lightQuery();
    if (!q) return;
    const on = (e: MediaQueryListEvent) => setSystemLight(e.matches);
    q.addEventListener('change', on);
    return () => q.removeEventListener('change', on);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (pref === 'system') delete root.dataset.theme;
    else root.dataset.theme = pref;
  }, [pref]);

  const setPref = useCallback((p: ThemePref) => {
    setPrefState(p);
    try {
      if (p === 'system') localStorage.removeItem(THEME_KEY);
      else localStorage.setItem(THEME_KEY, p);
    } catch {
      /* приватный режим: выбор живёт до перезагрузки */
    }
  }, []);

  return { pref, theme: resolveTheme(pref, systemLight), setPref };
}

/** Значение CSS-переменной токена на <html> (после применения темы). */
export function tokenValue(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}
