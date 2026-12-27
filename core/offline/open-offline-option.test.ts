import { describe, expect, it, vi } from 'vitest';

vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY',
  getItemAsync: async () => null,
  setItemAsync: async () => undefined,
  deleteItemAsync: async () => undefined,
}));

import { formatSyncedAt, staleBadgeLabel } from './local-data-context';
import { parseOpenOfflineOption } from './open-offline-option';

describe('item 14 — registo da opção «abrir sem internet»', () => {
  const valid = { version: 1, userId: 'user-a', enabled: true, user: { id: 'user-a', email: 'a@example.invalid', displayName: 'Pessoa A' } };

  it('aceita um registo válido e ligado', () => {
    expect(parseOpenOfflineOption(JSON.stringify(valid))).toEqual(valid);
  });

  it('trata como ausente tudo o que não é um registo válido (padrão desligado)', () => {
    expect(parseOpenOfflineOption(null)).toBeNull();
    expect(parseOpenOfflineOption(undefined)).toBeNull();
    expect(parseOpenOfflineOption('')).toBeNull();
    expect(parseOpenOfflineOption('isto não é json')).toBeNull();
    expect(parseOpenOfflineOption(JSON.stringify({ ...valid, enabled: false }))).toBeNull();
    expect(parseOpenOfflineOption(JSON.stringify({ ...valid, version: 2 }))).toBeNull();
    expect(parseOpenOfflineOption(JSON.stringify({ ...valid, userId: '' }))).toBeNull();
    expect(parseOpenOfflineOption(JSON.stringify({ ...valid, user: { ...valid.user, id: 'outra' } }))).toBeNull();
    expect(parseOpenOfflineOption(JSON.stringify({ ...valid, user: { id: 'user-a', displayName: 'X' } }))).toBeNull();
  });
});

describe('item 14 — texto do selo de desatualizado (C2)', () => {
  it('diz de quando são os dados, com dia, mês, ano, hora e minuto no fuso do aparelho', () => {
    const iso = new Date(2026, 11, 27, 9, 12, 30).toISOString();
    expect(formatSyncedAt(iso)).toBe('27/12/2026 às 09:12');
    expect(staleBadgeLabel(iso)).toBe('Desatualizado desde 27/12/2026 às 09:12');
  });

  it('sem hora válida o selo continua a dizer que está desatualizado, sem inventar uma data', () => {
    expect(formatSyncedAt(null)).toBeNull();
    expect(formatSyncedAt('')).toBeNull();
    expect(formatSyncedAt('não é data')).toBeNull();
    expect(staleBadgeLabel(null)).toBe('Desatualizado');
  });
});
