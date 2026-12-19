import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('Kapi-Studio render error:', error, info.componentStack);
  }

  render() {
    if (!this.state.hasError) return this.props.children;

    return (
      <div className="min-h-[100dvh] w-full flex items-center justify-center bg-[#090A0C] p-5 text-[#f4f5f7]">
        <div className="w-full max-w-md rounded-2xl border border-white/10 bg-[#15171B] p-6 text-center shadow-2xl">
          <AlertTriangle className="mx-auto h-9 w-9 text-amber-400" />
          <h1 className="mt-4 text-xl font-bold">Nie udało się wyświetlić aplikacji</h1>
          <p className="mt-2 text-sm leading-relaxed text-zinc-400">
            Wystąpił nieoczekiwany błąd interfejsu. Odśwież widok; zapisany projekt pozostanie
            dostępny w pamięci przeglądarki.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-5 inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[#D5D8DE] px-5 text-sm font-bold text-[#08090B] transition-colors hover:bg-[#F2F3F5]"
          >
            <RefreshCw className="h-4 w-4" />
            Odśwież aplikację
          </button>
        </div>
      </div>
    );
  }
}
