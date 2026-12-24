import { ApiError } from '@/core/api/request';

/**
 * Texto neutro mostrado depois do envio, igual para conta existente ou não. Mesmo tom do Web
 * ("Se houver uma conta confirmada para esse endereço, o link de recuperação chegará em instantes."),
 * acrescentando o lembrete da caixa de spam.
 */
export const PASSWORD_RECOVERY_SENT_MESSAGE =
  'Se houver uma conta para este endereço, o link de recuperação chegará em instantes. Confira também a caixa de spam.';

/**
 * Mensagem para falha real do envio (rede, 429, 503 e afins). Nunca muda por causa de e-mail
 * existente ou inexistente: quem não existe recebe 202 do servidor e cai no texto neutro.
 */
export function passwordRecoveryErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 429) return 'Muitas tentativas. Aguarde um pouco e tente novamente.';
    if (error.status === 408) return 'A solicitação demorou mais que o esperado. Tente novamente.';
    if (error.status === 503 || error.status >= 500) return 'Serviço indisponível. Tente novamente em instantes.';
  }
  if (error instanceof TypeError) return 'Confira sua conexão e tente novamente.';
  return 'Não foi possível processar a solicitação agora. Tente novamente.';
}
