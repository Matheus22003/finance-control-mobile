import { ApiError } from '@/core/api/request';

export type LoginFeedback = {
  title: string;
  message: string;
};

export function getLoginFeedback(error: unknown): LoginFeedback {
  if (error instanceof ApiError && error.status === 401) {
    return {
      title: 'E-mail ou senha incorretos',
      message: 'Confira seus dados e tente novamente.',
    };
  }

  if (
    error instanceof ApiError
    && error.status === 403
    && /email not confirmed|e-mail não confirmado/i.test(error.message)
  ) {
    return {
      title: 'Confirme seu e-mail',
      message: 'Use o link de confirmação enviado para sua caixa de entrada e tente entrar novamente.',
    };
  }

  if (error instanceof ApiError && error.status >= 500) {
    return {
      title: 'Serviço indisponível',
      message: 'Tente novamente em instantes.',
    };
  }

  if (error instanceof TypeError) {
    return {
      title: 'Conexão instável',
      message: 'Confira sua conexão e tente novamente.',
    };
  }

  return {
    title: 'Não foi possível entrar',
    message: 'Tente novamente em instantes.',
  };
}
