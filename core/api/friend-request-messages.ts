import { ApiError } from '@/core/api/request';

/**
 * P6: o servidor responde de forma neutra a um pedido de amizade — não diz se o e-mail tem conta
 * nem se já existe relação. O texto do app não pode prometer mais do que isso: antes dizia «A
 * pessoa receberá uma solicitação», o que é falso quando o endereço não tem conta. Confirma só o
 * recebimento do pedido, igual para qualquer endereço.
 */
export const FRIEND_REQUEST_SENT_TITLE = 'Pedido de amizade registado';
export const FRIEND_REQUEST_SENT_MESSAGE =
  'Recebemos o seu pedido. Se a pessoa tiver conta no Finance Control, verá o convite em Amigos.';

/**
 * Mensagem para falha real do pedido (rede, 429, 503 e afins). Nunca muda por causa de o e-mail
 * existir ou não: o servidor responde 202 nos dois casos e só cai aqui quando algo correu mal a
 * sério. Nunca ecoa o texto do servidor, que poderia denunciar a conta.
 */
export function friendRequestErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    // 400/422 só acontece quando a validação do e-mail recusa o endereço — não depende de a conta
    // existir, por isso a mensagem própria não revela nada sobre ela.
    if (error.status === 400 || error.status === 422) return 'Confira o e-mail informado.';
    if (error.status === 429) return 'Muitos pedidos agora. Aguarde um pouco e tente novamente.';
    if (error.status === 408) return 'A solicitação demorou mais que o esperado. Tente novamente.';
    if (error.status === 503 || error.status >= 500) return 'Serviço indisponível. Tente novamente em instantes.';
  }
  if (error instanceof TypeError) return 'Confira sua conexão e tente novamente.';
  return 'Não foi possível enviar o pedido agora. Tente novamente.';
}
