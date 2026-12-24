import { vi } from 'vitest';

// Em Node (vitest) o módulo nativo do expo-crypto não carrega. Dubla-se só essa borda com o
// gerador criptográfico do Web Crypto do próprio Node (globalThis.crypto.randomUUID); os testes
// conferem que a chave veio daqui (expo-crypto).
vi.mock('expo-crypto', () => ({
  randomUUID: vi.fn(() => globalThis.crypto.randomUUID()),
}));
