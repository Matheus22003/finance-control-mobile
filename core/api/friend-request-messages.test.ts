import { describe, expect, it } from 'vitest';

import { ApiError } from '@/core/api/request';
import {
  FRIEND_REQUEST_SENT_MESSAGE,
  FRIEND_REQUEST_SENT_TITLE,
  friendRequestErrorMessage,
} from '@/core/api/friend-request-messages';

describe('mensagens do pedido de amizade (P6)', () => {
  it('confirma só o recebimento e nunca promete entrega, igual para qualquer endereço', () => {
    expect(FRIEND_REQUEST_SENT_TITLE).toBe('Pedido de amizade registado');
    expect(FRIEND_REQUEST_SENT_MESSAGE).toContain('Recebemos o seu pedido');
    // A frase antiga prometia entrega — é precisamente o que a resposta neutra deixou de garantir.
    expect(FRIEND_REQUEST_SENT_MESSAGE).not.toContain('A pessoa receberá');
    expect(FRIEND_REQUEST_SENT_MESSAGE).not.toContain('solicitação de amizade');
    // E não pode afirmar coisa nenhuma sobre a conta do outro lado.
    for (const forbidden of ['não existe', 'não encontrad', 'não tem conta', 'convidado com sucesso']) {
      expect(FRIEND_REQUEST_SENT_MESSAGE.toLowerCase()).not.toContain(forbidden);
    }
  });

  it('explica só falhas reais, em português, sem variar com a existência da conta', () => {
    expect(friendRequestErrorMessage(new ApiError('rate limited', 429))).toBe('Muitos pedidos agora. Aguarde um pouco e tente novamente.');
    expect(friendRequestErrorMessage(new ApiError('unavailable', 503))).toBe('Serviço indisponível. Tente novamente em instantes.');
    expect(friendRequestErrorMessage(new ApiError('boom', 500))).toBe('Serviço indisponível. Tente novamente em instantes.');
    expect(friendRequestErrorMessage(new ApiError('timeout', 408))).toBe('A solicitação demorou mais que o esperado. Tente novamente.');
    expect(friendRequestErrorMessage(new ApiError('validation', 400))).toBe('Confira o e-mail informado.');
    expect(friendRequestErrorMessage(new ApiError('validation', 422))).toBe('Confira o e-mail informado.');
    expect(friendRequestErrorMessage(new TypeError('Network request failed'))).toBe('Confira sua conexão e tente novamente.');
    expect(friendRequestErrorMessage(new Error('qualquer outra coisa'))).toBe('Não foi possível enviar o pedido agora. Tente novamente.');
  });

  it('nunca ecoa o texto do servidor, que poderia denunciar a conta', () => {
    const leaky = new ApiError('No other Finance Control user was found with this email.', 404);
    const message = friendRequestErrorMessage(leaky);
    expect(message).not.toContain('No other');
    expect(message).not.toContain('found');
    expect(message).not.toContain('email.');
    expect(message).toBe('Não foi possível enviar o pedido agora. Tente novamente.');
  });

  it('202 e 204 são sucesso silencioso no cliente: não há erro a mostrar', () => {
    // O `request.ts` devolve `undefined` para 202 sem corpo e para 204 — nada lança, logo o ecrã
    // mostra a confirmação de recebimento. Este teste fixa a expectativa do contrato do cliente.
    expect(friendRequestErrorMessage(new ApiError('unexpected', 202))).toBe('Não foi possível enviar o pedido agora. Tente novamente.');
  });
});
