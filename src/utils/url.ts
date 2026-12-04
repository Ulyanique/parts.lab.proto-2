/**
 * URL-шаринг параметров: состояние детали (параметры + материалы) кодируется
 * в хэш URL — `#<id>?<param>=<val>&<mat>=<val>`. Позволяет делиться конфигурацией
 * через ссылку без сервера. Параметры кодируются с URL-encoding.
 *
 * Писатель — `encodeState` (формат hash ST-01 LABS). Приложение читает ссылки через
 * `readPartLink` (src/utils/partLink.ts): проверки, бюджеты, query proto-4. `decodeState` —
 * только синтаксический разбор без проверки каталога (для тестов и инструментов).
 */
import type { Val } from '@/core/expr';

export interface SharedState {
  partId: string;
  params: Record<string, Val>;
  materials: Record<string, string>;
}

/** Собрать хэш-строку из состояния детали. */
export function encodeState(partId: string, params: Record<string, Val>, materials: Record<string, string>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) q.set(k, String(v));
  for (const [k, v] of Object.entries(materials)) q.set(`m_${k}`, v);
  const query = q.toString();
  return `#${encodeURIComponent(partId)}${query ? `?${query}` : ''}`;
}

/** Разобрать хэш-строку на состояние детали. */
export function decodeState(hash: string): SharedState | null {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!raw) return null;
  const [idPart, queryPart] = raw.split('?');
  const partId = decodeURIComponent(idPart);
  if (!partId) return null;
  const params: Record<string, Val> = {};
  const materials: Record<string, string> = {};
  if (queryPart) {
    const q = new URLSearchParams(queryPart);
    for (const [k, v] of q.entries()) {
      if (k.startsWith('m_')) materials[k.slice(2)] = v;
      else params[k] = v;
    }
  }
  return { partId, params, materials };
}

/** Применить разобранное состояние к хранилищу параметров/материалов. */
export function applySharedState(
  state: SharedState,
  setInputs: (fn: (s: Record<string, Record<string, Val>>) => Record<string, Record<string, Val>>) => void,
  setMats: (fn: (s: Record<string, Record<string, string>>) => Record<string, Record<string, string>>) => void,
): void {
  setInputs((s) => ({ ...s, [state.partId]: { ...(s[state.partId] ?? {}), ...state.params } }));
  setMats((s) => ({ ...s, [state.partId]: { ...(s[state.partId] ?? {}), ...state.materials } }));
}
