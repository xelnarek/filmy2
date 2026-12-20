import React, { createContext, useContext, useState, useCallback } from 'react';
import { CheckCircle2, AlertTriangle, Info, XCircle, X } from 'lucide-react';

type ToastKind = 'success' | 'error' | 'warning' | 'info';

interface ToastItem {
  id: string;
  kind: ToastKind;
  message: string;
}

interface ToastContextValue {
  showSuccess: (message: string) => void;
  showError: (message: string) => void;
  showWarning: (message: string) => void;
  showInfo: (message: string) => void;
}

const ToastContext = createContext<ToastContextValue>({
  showSuccess: () => {},
  showError: () => {},
  showWarning: () => {},
  showInfo: () => {}
});

function isCompactMobileViewport(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(max-width: 1023px)').matches;
}

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const push = useCallback((kind: ToastKind, message: string) => {
    // Keep mobile editing/typing screen free from routine popup spam.
    if ((kind === 'success' || kind === 'info') && isCompactMobileViewport()) {
      return;
    }
    const id = `toast_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    // Never stack multiple banners — show at most one concise message.
    setToasts([{ id, kind, message }]);
    const ttlMs = kind === 'error' ? 4000 : 2800;
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, ttlMs);
  }, []);

  const dismiss = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const value: ToastContextValue = {
    showSuccess: useCallback((m: string) => push('success', m), [push]),
    showError: useCallback((m: string) => push('error', m), [push]),
    showWarning: useCallback((m: string) => push('warning', m), [push]),
    showInfo: useCallback((m: string) => push('info', m), [push])
  };

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        aria-live="polite"
        className="fixed top-[calc(58px+env(safe-area-inset-top))] left-1/2 -translate-x-1/2 lg:top-auto lg:left-auto lg:translate-x-0 lg:bottom-5 lg:right-5 z-[70] flex flex-col gap-2 max-w-sm w-[calc(100vw-24px)] sm:w-auto pointer-events-none"
      >
        {toasts.map((toast) => {
          const Icon =
            toast.kind === 'success'
              ? CheckCircle2
              : toast.kind === 'error'
              ? XCircle
              : toast.kind === 'warning'
              ? AlertTriangle
              : Info;
          const iconColor =
            toast.kind === 'success'
              ? 'text-[#22C55E]'
              : toast.kind === 'error'
              ? 'text-rose-400'
              : toast.kind === 'warning'
              ? 'text-[#D6A75F]'
              : 'text-[#F5F7FA]';

          return (
            <div
              key={toast.id}
              className="pointer-events-auto flex items-center gap-2 bg-[#1D2026]/95 border border-white/[0.12] text-[#F5F7FA] px-3 py-2 rounded-xl shadow-xl text-xs animate-fade-in"
            >
              <Icon className={`w-4 h-4 shrink-0 ${iconColor}`} />
              <span className="flex-1 leading-snug">{toast.message}</span>
              <button
                type="button"
                onClick={() => dismiss(toast.id)}
                className="w-7 h-7 flex items-center justify-center text-[#A9B3C1] hover:text-white rounded-lg hover:bg-white/[0.06] cursor-pointer shrink-0"
                aria-label="Zamknij powiadomienie"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

export function useStudioToast() {
  return useContext(ToastContext);
}

export const useToast = useStudioToast;

