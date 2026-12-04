import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
}));

vi.mock('@/core/api/request', () => ({ request: mocks.request }));

import { registerMobileAccount, resendMobileConfirmation } from '@/core/auth/mobile-auth-api';

describe('mobile account registration API', () => {
  beforeEach(() => {
    mocks.request.mockReset();
  });

  it('posts the account details to the public registration endpoint', async () => {
    const input = {
      displayName: 'Taylor Example',
      email: 'taylor@example.invalid',
      password: 'ExamplePassword123!',
    };
    const response = { email: input.email, message: 'Check your email.' };
    mocks.request.mockResolvedValue(response);

    await expect(registerMobileAccount(input)).resolves.toEqual(response);

    expect(mocks.request).toHaveBeenCalledWith('/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  });

  it('requests another confirmation email without creating a session', async () => {
    mocks.request.mockResolvedValue(undefined);

    await expect(resendMobileConfirmation('taylor@example.invalid')).resolves.toBeUndefined();

    expect(mocks.request).toHaveBeenCalledWith('/api/v1/auth/resend-confirmation', {
      method: 'POST',
      body: JSON.stringify({ email: 'taylor@example.invalid' }),
    });
  });
});
