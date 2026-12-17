'use client';

import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useMemo,
  useState,
} from 'react';

export type ToastVariant = 'success' | 'error' | 'info';

interface ToastItem {
  id: string;
  variant: ToastVariant;
  message: string;
}

interface ToastContextValue {
  showToast: (message: string, variant?: ToastVariant) => void;
}

const ToastContext = createContext<ToastContextValue>({
  showToast: () => undefined,
});

export function useToast() {
  return useContext(ToastContext);
}

export function ToastProvider({ children }: Readonly<{ children: ReactNode }>) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const showToast = useCallback(
    (message: string, variant: ToastVariant = 'info') => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      setToasts((prev) => [...prev.slice(-3), { id, variant, message }]);
      // Errors stay longer so they can be read; success/info are brief.
      setTimeout(() => {
        dismiss(id);
      }, variant === 'error' ? 10000 : 4500);
    },
    [dismiss],
  );

  const value = useMemo(() => ({ showToast }), [showToast]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      {/* The live region is always mounted so assistive tech registers it before content arrives. */}
      <div
        aria-live="polite"
        data-testid="toast-region"
        className="fixed bottom-4 right-4 z-50 flex w-full max-w-sm flex-col gap-2 px-4 sm:px-0"
      >
        {toasts.length > 0 && (
          <>
          {toasts.map((toast) => {
            const style = {
              success:
                'border-pass/30 bg-pass-container text-on-pass-container',
              error:
                'border-error/30 bg-error-container text-on-error-container',
              info: 'border-outline bg-surface text-on-surface',
            }[toast.variant];

            const Icon = {
              success: CheckCircle2,
              error: AlertCircle,
              info: Info,
            }[toast.variant];

            return (
              <div
                key={toast.id}
                role={toast.variant === 'error' ? 'alert' : 'status'}
                className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-body-sm shadow-lg ${style}`}
              >
                <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="flex-1 leading-snug">{toast.message}</span>
                <button
                  type="button"
                  aria-label="Dismiss notification"
                  onClick={() => dismiss(toast.id)}
                  className="rounded p-0.5 opacity-75 hover:opacity-100"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            );
          })}
          </>
        )}
      </div>
    </ToastContext.Provider>
  );
}
