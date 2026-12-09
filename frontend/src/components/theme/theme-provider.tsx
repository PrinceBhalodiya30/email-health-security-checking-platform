'use client';

import {
  createContext,
  ReactNode,
  useContext,
  useEffect,
  useState,
} from 'react';
import { SunMoon } from 'lucide-react';
import { cn } from '@/lib/utils/cn';

const THEME_STORAGE_KEY = 'domainpulse-theme';

export type ThemePreference = 'light' | 'dark';

interface ThemeContextValue {
  preference: ThemePreference;
  setPreference: (preference: ThemePreference) => void;
  persistenceUnavailable: boolean;
}

const ThemeContext = createContext<ThemeContextValue | undefined>(undefined);

function isThemePreference(value: string | null): value is ThemePreference {
  return value === 'light' || value === 'dark';
}

function applyTheme(preference: ThemePreference): void {
  document.documentElement.dataset.theme = preference;
}

export function ThemeProvider({
  children,
}: Readonly<{ children: ReactNode }>) {
  const [preference, setPreference] = useState<ThemePreference>('light');
  const [isReady, setIsReady] = useState(false);
  const [persistenceUnavailable, setPersistenceUnavailable] = useState(false);

  useEffect(() => {
    try {
      const savedPreference = window.localStorage.getItem(THEME_STORAGE_KEY);
      if (isThemePreference(savedPreference)) {
        setPreference(savedPreference);
      }
    } catch (error) {
      if (!(error instanceof DOMException)) {
        throw error;
      }
      setPersistenceUnavailable(true);
    }

    setIsReady(true);

    const handleStorage = (event: StorageEvent) => {
      if (event.key !== THEME_STORAGE_KEY && event.key !== null) {
        return;
      }
      setPreference(
        isThemePreference(event.newValue) ? event.newValue : 'light',
      );
    };

    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  useEffect(() => {
    if (!isReady) {
      return;
    }

    applyTheme(preference);
    if (persistenceUnavailable) {
      return;
    }

    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, preference);
    } catch (error) {
      if (!(error instanceof DOMException)) {
        throw error;
      }
      setPersistenceUnavailable(true);
    }
  }, [isReady, persistenceUnavailable, preference]);

  return (
    <ThemeContext.Provider
      value={{ preference, setPreference, persistenceUnavailable }}
    >
      {children}
    </ThemeContext.Provider>
  );
}

function useThemePreference(): ThemeContextValue {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error('ThemeSelector must be rendered inside ThemeProvider.');
  }
  return context;
}

export function ThemeSelector({
  className,
}: Readonly<{ className?: string }>) {
  const { preference, setPreference, persistenceUnavailable } =
    useThemePreference();
  const isDark = preference === 'dark';

  return (
    <>
      <button
        type="button"
        role="switch"
        aria-label="Dark mode"
        aria-checked={isDark}
        title={`Switch to ${isDark ? 'light' : 'dark'} mode`}
        onClick={() => setPreference(isDark ? 'light' : 'dark')}
        className={cn(
          'inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-outline-subtle bg-surface text-primary transition-colors hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-surface md:h-10 md:w-10',
          className,
        )}
      >
        <SunMoon className="h-5 w-5" aria-hidden="true" />
      </button>
      {persistenceUnavailable && (
        <span className="sr-only" role="status">
          Theme preference cannot be saved in this browser.
        </span>
      )}
    </>
  );
}
