import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type PropsWithChildren } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';

import { useAuth } from '@/core/auth/auth-context';

const FOREGROUND_COALESCE_MS = 300;

type RefreshContextValue = {
  revision: number;
  notifyRefreshHint(): void;
};

const RefreshContext = createContext<RefreshContextValue>({
  revision: 0,
  notifyRefreshHint: () => undefined,
});

/**
 * Coordinates automatic BFF revalidation triggers across mounted screens when the app
 * returns to the foreground or receives a push notification hint.
 */
export function RefreshProvider({ children }: PropsWithChildren) {
  const [revision, setRevision] = useState(0);
  const appStateRef = useRef<string | null | undefined>(AppState.currentState);
  const lastForegroundBumpAtRef = useRef(0);
  // Item 14: a sessão local (aberta sem rede com a opção ligada) acaba quando a renovação com o
  // servidor dá certo. Nesse instante as telas relêem os dados frescos e o selo sai.
  const { isLocalOnly } = useAuth();
  const wasLocalOnly = useRef(Boolean(isLocalOnly));
  useEffect(() => {
    const previous = wasLocalOnly.current;
    wasLocalOnly.current = Boolean(isLocalOnly);
    if (previous && !isLocalOnly) setRevision(current => current + 1);
  }, [isLocalOnly]);

  const notifyRefreshHint = useCallback(() => {
    setRevision(current => current + 1);
  }, []);

  useEffect(() => {
    appStateRef.current = AppState.currentState;
    if (typeof AppState?.addEventListener !== 'function') return;

    const subscription = AppState.addEventListener('change', nextState => {
      const previousState = appStateRef.current;
      appStateRef.current = nextState;

      if (previousState !== 'active' && nextState === 'active') {
        const now = Date.now();
        if (now - lastForegroundBumpAtRef.current >= FOREGROUND_COALESCE_MS) {
          lastForegroundBumpAtRef.current = now;
          setRevision(current => current + 1);
        }
      }
    });

    return () => {
      subscription?.remove?.();
    };
  }, []);

  const value = useMemo<RefreshContextValue>(() => ({
    revision,
    notifyRefreshHint,
  }), [notifyRefreshHint, revision]);

  return <RefreshContext.Provider value={value}>{children}</RefreshContext.Provider>;
}

export function useRefreshRevision(): number {
  return useContext(RefreshContext).revision;
}

export function useNotifyRefreshHint(): () => void {
  return useContext(RefreshContext).notifyRefreshHint;
}

/**
 * Revalidates canonical screen data whenever the screen is focused and whenever an
 * authenticated foreground resume, push hint, or reloadKey change occurs while focused.
 */
export function useScreenRefresh(load: () => void | Promise<void>, reloadKey = ''): void {
  const { accessToken, isRestoring } = useAuth();
  const revision = useRefreshRevision();
  const loadRef = useRef(load);
  loadRef.current = load;

  const isAuthenticated = !isRestoring && Boolean(accessToken);

  useFocusEffect(
    useCallback(() => {
      if (!isAuthenticated) return;
      void loadRef.current();
    }, [isAuthenticated, revision, reloadKey]),
  );
}
