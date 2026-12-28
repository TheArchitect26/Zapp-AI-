import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error.message || 'An unexpected application error occurred.',
    };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('Zapp AI ErrorBoundary caught error:', error, errorInfo);
    try {
      fetch('/api/autonomy/incidents/client-error', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ZappAI',
        },
        body: JSON.stringify({
          component: 'react-error-boundary',
          message: String(error?.message || 'Unexpected frontend error').slice(0, 500),
          stack: String(errorInfo?.componentStack || error?.stack || '').slice(0, 2500),
          route: window.location.pathname,
        }),
      }).catch(() => {});
    } catch {
      // Never throw inside ErrorBoundary
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-[100dvh] flex items-center justify-center bg-zinc-50 dark:bg-[#09090B] p-4 text-zinc-900 dark:text-zinc-100">
          <div className="w-full max-w-md rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-6 space-y-4">
            <h1 className="font-display text-lg font-semibold">Something went wrong</h1>
            <p className="text-sm text-zinc-600 dark:text-zinc-400">
              Zapp AI encountered an unexpected error. Reload the application to recover your workspace.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="rounded-lg bg-blue-600 hover:bg-blue-500 px-4 py-2 text-xs font-medium text-white transition-colors"
            >
              Reload Zapp AI
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
