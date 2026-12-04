import { t } from '@/i18n';

/** Действия, доступные с клавиатуры во вьюпорте. */
export type HotkeyAction = 'fit' | 'wire' | 'bbox' | 'section' | 'ao' | 'help';

export interface Hotkey {
  keys: string[];
  label: string;
  action: HotkeyAction;
}

/** Единый реестр: по нему работает обработчик и строится подсказка — документация не расходится с поведением. */
export const HOTKEYS: Hotkey[] = [
  { keys: ['R'], label: t.hotkeys.fit, action: 'fit' },
  { keys: ['W'], label: t.hotkeys.wire, action: 'wire' },
  { keys: ['B'], label: t.hotkeys.bbox, action: 'bbox' },
  { keys: ['S'], label: t.hotkeys.section, action: 'section' },
  { keys: ['A'], label: t.hotkeys.ao, action: 'ao' },
  { keys: ['?'], label: t.hotkeys.help, action: 'help' },
];

const BY_KEY = new Map<string, HotkeyAction>(
  HOTKEYS.flatMap((h) => h.keys.map((k) => [k.toLowerCase(), h.action] as const)),
);
// раскладка-независимость: физические клавиши (для русской раскладки «к», «ц», «и», «ы», «ф»)
const BY_CODE: Record<string, HotkeyAction> = { KeyR: 'fit', KeyW: 'wire', KeyB: 'bbox', KeyS: 'section', KeyA: 'ao' };

/**
 * Действие для события клавиатуры или null. Игнорирует ввод в полях, contenteditable,
 * сочетания с Ctrl/⌘/Alt (чтобы не перехватывать Ctrl+S, Ctrl+R и т. п.) и автоповтор.
 */
export function hotkeyAction(
  e: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'repeat' | 'target'>,
): HotkeyAction | null {
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return null;
  const el = e.target as (HTMLElement & { isContentEditable?: boolean }) | null;
  const tag = el?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable) return null;
  if (e.key === '?') return 'help';
  return BY_KEY.get(e.key.toLowerCase()) ?? BY_CODE[e.code] ?? null;
}
