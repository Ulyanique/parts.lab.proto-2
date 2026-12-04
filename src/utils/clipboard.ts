/**
 * Копирование текста в буфер обмена. Clipboard API доступен только в безопасном контексте (HTTPS,
 * localhost); для остальных случаев (файл, открытый с диска; старые WebView) — запасной путь через
 * скрытое текстовое поле. Возвращает true при успехе.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // пробуем запасной путь
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    ta.remove();
  }
}
