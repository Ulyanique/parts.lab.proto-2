import { Component, type ErrorInfo, type ReactNode } from 'react';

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
      'h-8 border border-neutral-900 px-3 font-mono text-[10.5px] uppercase tracking-[0.1em] hover:bg-neutral-900 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-900';
    return (
      <div
        role="alert"
        className={`flex h-full w-full flex-col items-center justify-center gap-3 bg-white p-6 text-center text-neutral-900 ${this.props.compact ? '' : 'min-h-screen'}`}
      >
        <div className="font-mono text-[10px] uppercase tracking-[0.18em] text-neutral-400">
          {this.props.scope ?? 'Ошибка'}
        </div>
        <div className="max-w-md text-[13px] font-medium">Что-то пошло не так при отображении.</div>
        <pre className="max-h-32 max-w-md overflow-auto whitespace-pre-wrap break-words border border-neutral-200 p-2 text-left font-mono text-[11px] text-red-700">
          {error.message}
        </pre>
        <div className="flex flex-wrap justify-center gap-2">
          <button type="button" className={btn} onClick={this.retry}>
            Повторить
          </button>
          <button type="button" className={btn} onClick={this.resetLink}>
            Сбросить ссылку
          </button>
          <button type="button" className={btn} onClick={() => location.reload()}>
            Перезагрузить
          </button>
        </div>
      </div>
    );
  }
}
