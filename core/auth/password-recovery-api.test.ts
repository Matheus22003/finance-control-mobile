import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
}));

vi.mock('@/core/api/request', () => ({ request: mocks.request }));

import { requestPasswordRecovery } from '@/core/auth/mobile-auth-api';

describe('password recovery API call', () => {
  beforeEach(() => {
    mocks.request.mockReset();
  });

  it('posts only the email to the neutral forgot-password endpoint', async () => {
    mocks.request.mockResolvedValue(undefined);

    await expect(requestPasswordRecovery('taylor@example.invalid')).resolves.toBeUndefined();

    expect(mocks.request).toHaveBeenCalledOnce();
    expect(mocks.request).toHaveBeenCalledWith('/api/v1/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email: 'taylor@example.invalid' }),
    });
    // O corpo é só o e-mail: sem senha, sem token e sem userId.
    const body = JSON.parse((mocks.request.mock.calls[0]![1] as { body: string }).body) as Record<string, unknown>;
    expect(Object.keys(body)).toEqual(['email']);
  });

  it('accepts the 202 empty response without inventing a body', async () => {
    // request() devolve undefined para 202 vazio; a tela só troca pelo texto neutro.
    mocks.request.mockResolvedValue(undefined);

    await requestPasswordRecovery('someone@example.invalid');

    expect(mocks.request).toHaveBeenCalledWith('/api/v1/auth/forgot-password', expect.objectContaining({ method: 'POST' }));
  });
});
