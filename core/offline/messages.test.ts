import { describe, expect, it, vi } from 'vitest';

import { OFFLINE_TITLE, ensureOnline, offlineGuidance } from './messages';

describe('offline action guard', () => {
  it('lets online actions through without rechecking the connection', async () => {
    const refreshOnline = vi.fn(async () => false);
    await expect(ensureOnline({ online: true, refreshOnline }, 'criar uma dívida')).resolves.toEqual({ ok: true });
    expect(refreshOnline).not.toHaveBeenCalled();
  });

  it('rechecks once when offline and lets the action through if the server answers again', async () => {
    const refreshOnline = vi.fn(async () => true);
    await expect(ensureOnline({ online: false, refreshOnline }, 'criar uma dívida')).resolves.toEqual({ ok: true });
    expect(refreshOnline).toHaveBeenCalledOnce();
  });

  it('blocks with a clear message when the connection is really down', async () => {
    const refreshOnline = vi.fn(async () => false);
    await expect(ensureOnline({ online: false, refreshOnline }, 'criar uma dívida')).resolves.toEqual({
      ok: false,
      title: OFFLINE_TITLE,
      message: 'Para criar uma dívida, conecte-se à internet e tente novamente.',
    });
  });

  it('blocks when the connection check itself fails', async () => {
    const refreshOnline = vi.fn(async () => { throw new Error('sem rede'); });
    await expect(ensureOnline({ online: false, refreshOnline }, 'entrar na sua conta')).resolves.toMatchObject({ ok: false, title: 'Sem conexão com o servidor' });
    expect(offlineGuidance('entrar na sua conta')).toBe('Para entrar na sua conta, conecte-se à internet e tente novamente.');
  });
});
