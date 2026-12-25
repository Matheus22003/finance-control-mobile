import { createContext, useContext, type ReactNode } from 'react';

/**
 * Dublê de teste fiel ao contrato de react-native-safe-area-context. O pacote real depende do
 * código nativo (codegen do React Native) e não carrega no Node do vitest; aqui o SafeAreaProvider
 * entrega os insets por contexto, como o pacote real, e useSafeAreaInsets lança o mesmo erro
 * quando não há provider. Só para testes: nenhum arquivo de produção importa este módulo.
 */

export type SafeAreaInsets = { top: number; right: number; bottom: number; left: number };
type Metrics = { frame: { x: number; y: number; width: number; height: number }; insets: SafeAreaInsets };

export const ZERO_INSETS: SafeAreaInsets = { top: 0, right: 0, bottom: 0, left: 0 };
export const TEST_FRAME = { x: 0, y: 0, width: 360, height: 780 };
export const NO_INSETS_ERROR = 'No safe area value available. Make sure you are rendering `<SafeAreaProvider>` at the top of your app.';

const InsetsContext = createContext<SafeAreaInsets | null>(null);

export function SafeAreaProvider({ children, initialMetrics }: { children?: ReactNode; initialMetrics?: Metrics | null }) {
  return <InsetsContext.Provider value={initialMetrics?.insets ?? ZERO_INSETS}>{children}</InsetsContext.Provider>;
}

export function useSafeAreaInsets(): SafeAreaInsets {
  const insets = useContext(InsetsContext);
  if (insets == null) throw new Error(NO_INSETS_ERROR);
  return insets;
}

/** Valor para vi.mock('react-native-safe-area-context', ...): o módulo dublado expõe só o contrato usado pelo app. */
export function safeAreaTestDouble() {
  return { SafeAreaProvider, useSafeAreaInsets };
}
