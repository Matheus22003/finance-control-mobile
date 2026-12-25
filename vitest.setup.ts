import { vi } from 'vitest';

// Em Node (vitest) o módulo nativo do expo-crypto não carrega. Dubla-se só essa borda com o
// gerador criptográfico do Web Crypto do próprio Node (globalThis.crypto.randomUUID); os testes
// conferem que a chave veio daqui (expo-crypto).
vi.mock('expo-crypto', () => ({
  randomUUID: vi.fn(() => globalThis.crypto.randomUUID()),
}));

// Em Node (vitest) o react-native-safe-area-context real não carrega (depende do código nativo do
// React Native). Todo teste recebe o dublê fiel: SafeAreaProvider entrega os insets por contexto e
// useSafeAreaInsets lança o mesmo erro do pacote real quando não há provider. Ver
// core/ui/safe-area-test-double.tsx.
vi.mock('react-native-safe-area-context', async () => (await import('@/core/ui/safe-area-test-double')).safeAreaTestDouble());
