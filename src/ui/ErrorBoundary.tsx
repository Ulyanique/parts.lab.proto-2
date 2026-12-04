import { Component, type ErrorInfo, type ReactNode } from 'react';
import { t } from '@/i18n';

interface Props {
  children: ReactNode;
  /** Область, которую защищает граница (для сообщения), например «Приложение» или «3D-вид». */
  scope?: string;
  /** Компактный вид — для вложенных границ внутри раскладки. */
  compact?: boolean;
}

interface State {
  error: Error | null;
}

/**
 * Граница ошибок React: исключение при рендере (WebGL, сборка, неожиданные данные из URL/JSON)
 * не роняет приложение в белый экран, а показывает понятное сообщение и способы восстановления.
 * «Сбросить ссылку» убирает параметры из URL-хэша — частая причина повторяющегося падения.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[Geometria] ${this.props.scope ?? 'UI'}:`, error, info.componentStack);
  }

  private retry = () => this.setState({ error: null });

  private resetLink = () => {
    history.replaceState(null, '', location.pathname + location.search);
    location.reload();
  };

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const btn =
      'h-control border border-ink-strong px-3 font-mono text-[10.5px] uppercase tracking-[0.1em] hover:bg-ink-strong hover:text-panel focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus';
    return (
      <div
        role="alert"
        className={`flex h-full w-full flex-col items-center justify-center gap-3 bg-panel p-6 text-center text-ink-strong ${this.props.compact ? '' : 'min-h-screen'}`}
      >
        <div className="font-mono text-[10px] uppercase tracking-[0.18em] text-ink-faint">
          {this.props.scope ?? t.errors.title}
        </div>
        <div className="max-w-md text-[13px] font-medium">{t.errors.message}</div>
        <pre className="max-h-32 max-w-md overflow-auto whitespace-pre-wrap break-words border border-line p-2 text-left font-mono text-[11px] text-danger">
          {error.message}
        </pre>
        <div className="flex flex-wrap justify-center gap-2">
          <button type="button" className={btn} onClick={this.retry}>
            {t.errors.retry}
          </button>
          <button type="button" className={btn} onClick={this.resetLink}>
            {t.errors.resetLink}
          </button>
          <button type="button" className={btn} onClick={() => location.reload()}>
            {t.errors.reload}
          </button>
        </div>
      </div>
    );
  }
}
