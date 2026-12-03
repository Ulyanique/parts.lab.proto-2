import type { Val } from '@/core/expr';

export interface PartPreset {
  name: string;
  partId: string;
  params: Record<string, Val>;
  mats: Record<string, string>;
}

const KEY = 'geometria.presets.v1';

export function loadPresets(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): PartPreset[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function savePreset(
  preset: PartPreset,
  storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = globalThis.localStorage,
): PartPreset[] {
  const list = loadPresets(storage).filter((p) => !(p.partId === preset.partId && p.name === preset.name));
  const next = [...list, preset];
  storage?.setItem(KEY, JSON.stringify(next));
  return next;
}

export function deletePreset(
  partId: string,
  name: string,
  storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = globalThis.localStorage,
): PartPreset[] {
  const next = loadPresets(storage).filter((p) => !(p.partId === partId && p.name === name));
  storage?.setItem(KEY, JSON.stringify(next));
  return next;
}
