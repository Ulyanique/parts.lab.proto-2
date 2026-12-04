import { t } from '@/i18n';

/** Действия, доступные с клавиатуры во вьюпорте. */
export type HotkeyAction = 'fit' | 'wire' | 'bbox' | 'section' | 'ao' | 'rotate' | 'help';

export interface Hotkey {
  /** подписи клавиш (event.key без учёта регистра) */
  keys: string[];
  /** физические клавиши (event.code, без Shift) — работают в любой раскладке */
  codes: string[];
  label: string;
  action: HotkeyAction;
  /** id действия в общей раскладке LABS (standards/keymap.json) */
  labs: string;
}

/**
 * Единый реестр: по нему работает обработчик и строится подсказка — документация не расходится с
 * поведением. Клавиши — из общей раскладки LABS (standards/keymap.json, parts.lab.proto-3): если
 * действие реализовано, у него именно эта клавиша (tests/a11y.test.ts сверяет). До 2026-12-04
 * «вписать» было на R, разрез — на S; R в LABS занята mat.lab («случайный материал»).
 */
export const HOTKEYS: Hotkey[] = [
  { keys: ['F', 'Home'], codes: ['KeyF', 'Home'], label: t.hotkeys.fit, action: 'fit', labs: 'view.fit' },
  { keys: ['W'], codes: ['KeyW'], label: t.hotkeys.wire, action: 'wire', labs: 'view.wire' },
  { keys: ['B'], codes: ['KeyB'], label: t.hotkeys.bbox, action: 'bbox', labs: 'view.bbox' },
  { keys: ['X'], codes: ['KeyX'], label: t.hotkeys.section, action: 'section', labs: 'view.section' },
  { keys: ['A'], codes: ['KeyA'], label: t.hotkeys.ao, action: 'ao', labs: 'view.ao' },
  { keys: ['T'], codes: ['KeyT'], label: t.hotkeys.rotate, action: 'rotate', labs: 'view.rotate' },
  { keys: ['?'], codes: [], label: t.hotkeys.help, action: 'help', labs: 'app.help' },
];

const BY_KEY = new Map<string, HotkeyAction>(
  HOTKEYS.flatMap((h) => h.keys.map((k) => [k.toLowerCase(), h.action] as const)),
);
// раскладка-независимость: физические клавиши (для русской раскладки «а», «ц», «и», «ч», «ф», «е»)
const BY_CODE = new Map<string, HotkeyAction>(HOTKEYS.flatMap((h) => h.codes.map((c) => [c, h.action] as const)));

/** Подпись клавиш действия для подсказок кнопок: «F / Home». */
export function keyHint(action: HotkeyAction): string {
  return HOTKEYS.find((h) => h.action === action)?.keys.join(' / ') ?? '';
}

/**
 * Действие для события клавиатуры или null. Игнорирует ввод в полях, contenteditable,
 * сочетания с Ctrl/⌘/Alt (чтобы не перехватывать Ctrl+S, Ctrl+R и т. п.) и автоповтор.
 * Физическая клавиша (code) учитывается только без Shift — как в standards/keymap.json.
 */
export function hotkeyAction(
  e: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'repeat' | 'target'> & { shiftKey?: boolean },
): HotkeyAction | null {
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return null;
  const el = e.target as (HTMLElement & { isContentEditable?: boolean }) | null;
  const tag = el?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable) return null;
  if (e.key === '?') return 'help';
  return BY_KEY.get(e.key.toLowerCase()) ?? (e.shiftKey ? null : (BY_CODE.get(e.code) ?? null));
}
