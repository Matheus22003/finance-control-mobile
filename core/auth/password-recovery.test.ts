import { describe, expect, it } from 'vitest';

import { ApiError } from '@/core/api/request';
import { PASSWORD_RECOVERY_SENT_MESSAGE, passwordRecoveryErrorMessage } from '@/core/auth/password-recovery';

describe('password recovery messages', () => {
  it('uses one neutral sentence that never depends on the account existing', () => {
    expect(PASSWORD_RECOVERY_SENT_MESSAGE).toContain('Se houver uma conta para este endereço');
    expect(PASSWORD_RECOVERY_SENT_MESSAGE).toContain('caixa de spam');
    expect(PASSWORD_RECOVERY_SENT_MESSAGE.toLowerCase()).not.toContain('não existe');
    expect(PASSWORD_RECOVERY_SENT_MESSAGE.toLowerCase()).not.toContain('não encontrad');
  });

  it('explains only real failures, in Portuguese', () => {
    expect(passwordRecoveryErrorMessage(new ApiError('rate limited', 429))).toBe('Muitas tentativas. Aguarde um pouco e tente novamente.');
    expect(passwordRecoveryErrorMessage(new ApiError('unavailable', 503))).toBe('Serviço indisponível. Tente novamente em instantes.');
    expect(passwordRecoveryErrorMessage(new ApiError('boom', 500))).toBe('Serviço indisponível. Tente novamente em instantes.');
    expect(passwordRecoveryErrorMessage(new ApiError('timeout', 408))).toBe('A solicitação demorou mais que o esperado. Tente novamente.');
    // 400/422: o servidor recusou o formato do e-mail que a checagem local aceitou.
    expect(passwordRecoveryErrorMessage(new ApiError('validation', 400))).toBe('Confira o e-mail informado.');
    expect(passwordRecoveryErrorMessage(new ApiError('validation', 422))).toBe('Confira o e-mail informado.');
    expect(passwordRecoveryErrorMessage(new TypeError('Network request failed'))).toBe('Confira sua conexão e tente novamente.');
    expect(passwordRecoveryErrorMessage(new Error('qualquer outra coisa'))).toBe('Não foi possível processar a solicitação agora. Tente novamente.');
  });

  it('never echoes server or error text that could reveal whether the account exists', () => {
    const leaky = new ApiError('User not found for taylor@example.invalid', 404);
    const message = passwordRecoveryErrorMessage(leaky);
    expect(message).not.toContain('not found');
    expect(message).not.toContain('example.invalid');
  });
});
