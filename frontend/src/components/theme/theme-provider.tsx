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

const THEME_STORAGE_KEY = 'sendora-theme';
// Pre-rename key. Still read so existing users keep their saved theme.
const LEGACY_THEME_STORAGE_KEY = 'domainpulse-theme';

function readStoredTheme(): string | null {
  return (
    window.localStorage.getItem(THEME_STORAGE_KEY) ??
    window.localStorage.getItem(LEGACY_THEME_STORAGE_KEY)
  );
}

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

function getSystemPreference(): ThemePreference {
  if (
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-color-scheme: dark)').matches
  ) {
    return 'dark';
  }
  return 'light';
}

export function ThemeProvider({
  children,
}: Readonly<{ children: ReactNode }>) {
  const [preference, setPreferenceState] = useState<ThemePreference>('light');
  const [isReady, setIsReady] = useState(false);
  const [hasSavedPreference, setHasSavedPreference] = useState(false);
  const [persistenceUnavailable, setPersistenceUnavailable] = useState(false);

  useEffect(() => {
    let initial: ThemePreference = getSystemPreference();
    let saved = false;
    try {
      const savedPreference = readStoredTheme();
      if (isThemePreference(savedPreference)) {
        initial = savedPreference;
        saved = true;
      }
    } catch (error) {
      if (!(error instanceof DOMException)) {
        throw error;
      }
      setPersistenceUnavailable(true);
    }

    setPreferenceState(initial);
    setHasSavedPreference(saved);
    applyTheme(initial);
    setIsReady(true);

    const mediaQuery = window.matchMedia?.('(prefers-color-scheme: dark)');
    const handleMediaChange = (event: MediaQueryListEvent) => {
      try {
        const currentSaved = readStoredTheme();
        if (isThemePreference(currentSaved)) return;
      } catch {
        // Ignore storage read failures and follow system change
      }
      const next: ThemePreference = event.matches ? 'dark' : 'light';
      setPreferenceState(next);
      applyTheme(next);
    };

    const handleStorage = (event: StorageEvent) => {
      if (event.key !== THEME_STORAGE_KEY && event.key !== null) {
        return;
      }
      if (isThemePreference(event.newValue)) {
        setHasSavedPreference(true);
        setPreferenceState(event.newValue);
        applyTheme(event.newValue);
      } else {
        setHasSavedPreference(false);
        const sys = getSystemPreference();
        setPreferenceState(sys);
        applyTheme(sys);
      }
    };

    mediaQuery?.addEventListener('change', handleMediaChange);
    window.addEventListener('storage', handleStorage);
    return () => {
      mediaQuery?.removeEventListener('change', handleMediaChange);
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  const setPreference = (next: ThemePreference) => {
    setPreferenceState(next);
    setHasSavedPreference(true);
    applyTheme(next);
    if (persistenceUnavailable) {
      return;
    }
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch (error) {
      if (!(error instanceof DOMException)) {
        throw error;
      }
      setPersistenceUnavailable(true);
    }
  };

  useEffect(() => {
    if (!isReady || !hasSavedPreference) {
      return;
    }
    applyTheme(preference);
  }, [isReady, hasSavedPreference, preference]);

  return (
    <ThemeContext.Provider
      value={{ preference, setPreference, persistenceUnavailable }}
    >
      {children}
    </ThemeContext.Provider>
  );
}

export function useThemePreference(): ThemeContextValue {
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
          'inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-transparent bg-transparent text-on-surface-subtle transition-colors hover:bg-surface-subtle hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-surface',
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
