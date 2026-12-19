import React, { Component, ErrorInfo, ReactNode } from 'react';

interface Props {
  children?: ReactNode;
}

interface State {
  hasError: boolean;
  error?: Error;
}

export class ErrorBoundary extends Component<Props, State> {
  declare props: Props;
  public state: State = {
    hasError: false
  };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('Uncaught error caught by ErrorBoundary:', error, errorInfo);
  }

  public render() {
    if (this.state.hasError) {
      const errorText = this.state.error ? this.state.error.toString() : '';
      const isChunkError =
        errorText.includes('dynamically imported module') ||
        errorText.includes('Loading chunk') ||
        errorText.includes('Failed to fetch');

      return (
        <div className="min-h-screen bg-slate-900 text-white flex flex-col items-center justify-center p-6 text-center">
          <div className="max-w-md w-full bg-slate-800 p-8 rounded-2xl shadow-2xl border border-slate-700">
            <div className="w-16 h-16 bg-red-500/20 text-red-400 rounded-full flex items-center justify-center mx-auto mb-4 text-2xl font-bold">
              ⚠️
            </div>
            <h1 className="text-xl font-bold mb-2">Application Notice</h1>
            <p className="text-slate-300 text-sm mb-4">
              {isChunkError
                ? 'A storefront module updated or failed to load temporarily. Click Retry or Reload Store to continue.'
                : 'A temporary rendering issue occurred. Please try retrying or refreshing the page.'}
            </p>
            {this.state.error && (
              <pre className="bg-slate-950 p-3 rounded text-xs text-red-300 text-left overflow-auto max-h-40 mb-6">
                {errorText}
              </pre>
            )}
            <div className="flex flex-col sm:flex-row gap-3">
              <button
                onClick={() => this.setState({ hasError: false, error: undefined })}
                className="flex-1 bg-emerald-600 hover:bg-emerald-500 text-white font-semibold py-2.5 px-4 rounded-xl transition-all shadow-lg cursor-pointer"
              >
                Retry
              </button>
              <button
                onClick={() => window.location.reload()}
                className="flex-1 bg-blue-600 hover:bg-blue-500 text-white font-semibold py-2.5 px-4 rounded-xl transition-all shadow-lg cursor-pointer"
              >
                Reload Store
              </button>
              <button
                onClick={() => {
                  try {
                    sessionStorage.clear();
                    localStorage.removeItem('zt_intro_played');
                  } catch (e) {}
                  window.location.reload();
                }}
                className="flex-1 bg-slate-700 hover:bg-slate-600 text-slate-200 font-semibold py-2.5 px-4 rounded-xl transition-all cursor-pointer text-xs"
              >
                Reset Temp
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

interface WidgetBoundaryProps {
  children?: ReactNode;
  fallback?: ReactNode;
  name?: string;
}

interface WidgetBoundaryState {
  hasError: boolean;
}

export class WidgetErrorBoundary extends Component<WidgetBoundaryProps, WidgetBoundaryState> {
  declare props: WidgetBoundaryProps;
  public state: WidgetBoundaryState = { hasError: false };

  public static getDerivedStateFromError(): WidgetBoundaryState {
    return { hasError: true };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.warn(`[WidgetErrorBoundary${this.props.name ? `:${this.props.name}` : ''}] Isolated widget error:`, error?.message || error, errorInfo);
  }

  public render() {
    if (this.state.hasError) {
      return this.props.fallback ?? null;
    }
    return this.props.children;
  }
}
