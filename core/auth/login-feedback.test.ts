import { describe, expect, it } from 'vitest';

import { ApiError } from '@/core/api/request';
import { getLoginFeedback } from './login-feedback';

describe('getLoginFeedback', () => {
  it('explains invalid credentials without exposing server text', () => {
    expect(getLoginFeedback(new ApiError('The supplied email or password is invalid.', 401))).toEqual({
      title: 'E-mail ou senha incorretos',
      message: 'Confira seus dados e tente novamente.',
    });
  });

  it('guides users with an unconfirmed email', () => {
    expect(getLoginFeedback(new ApiError('Email not confirmed', 403))).toEqual({
      title: 'Confirme seu e-mail',
      message: 'Use o link de confirmação enviado para sua caixa de entrada e tente entrar novamente.',
    });
  });

  it('shows retry guidance for server errors', () => {
    expect(getLoginFeedback(new ApiError('Internal server error', 503))).toEqual({
      title: 'Serviço indisponível',
      message: 'Tente novamente em instantes.',
    });
  });

  it('shows connection guidance for network failures', () => {
    expect(getLoginFeedback(new TypeError('Network request failed'))).toEqual({
      title: 'Conexão instável',
      message: 'Confira sua conexão e tente novamente.',
    });
  });

  it('shows neutral retry guidance for unknown failures', () => {
    expect(getLoginFeedback(new Error('Unexpected failure'))).toEqual({
      title: 'Não foi possível entrar',
      message: 'Tente novamente em instantes.',
    });
  });
});
