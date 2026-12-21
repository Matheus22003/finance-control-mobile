import { ApiError, request } from './request';
import { SessionRenewedError } from '@/core/auth/authorized-request';

type Insight = { severity: string; title: string; description: string };
export type AiAnalysis = {
  provider: string;
  referenceMonth: string;
  overview: string;
  financeInsights: Insight[];
  debtInsights: Insight[];
  recommendations: string[];
};

type AiAnswer = { answer: string; suggestedQuestions: string[] };

const AI_TIMEOUT_MS = 45_000;
export const QUESTION_MAX_LENGTH = 500;
export function isValidAiQuestion(value: string) {
  const length = value.trim().length;
  return length >= 3 && length <= QUESTION_MAX_LENGTH;
}

export function analyzeFinancialLife(token: string, month: string, signal?: AbortSignal) {
  return request<AiAnalysis>('/api/v1/ai/analyze', {
    method: 'POST', body: JSON.stringify({ month }), signal, timeoutMs: AI_TIMEOUT_MS,
  }, token);
}

export function askAboutFinancialLife(token: string, question: string, signal?: AbortSignal) {
  return request<AiAnswer>('/api/v1/ai/ask', {
    method: 'POST', body: JSON.stringify({ question: question.trim() }), signal, timeoutMs: AI_TIMEOUT_MS,
  }, token);
}

export function aiErrorMessage(error: unknown, action: 'analyze' | 'ask') {
  if (error instanceof SessionRenewedError) return 'Sessão renovada. Envie a solicitação novamente.';
  const status = error instanceof ApiError ? error.status : undefined;
  if (status === 401) return 'Sua sessão expirou. Entre novamente.';
  if (status === 429) {
    return action === 'ask'
      ? 'O limite temporário de perguntas foi atingido. Tente novamente em alguns minutos.'
      : 'O limite temporário de análises foi atingido. Tente novamente em alguns minutos.';
  }
  if (status === 408 || status === 504) return 'A IA demorou mais que o esperado. Tente novamente.';
  if (status === 502 || status === 503) return 'A IA está indisponível no momento. Tente novamente mais tarde.';
  return action === 'ask' ? 'Não foi possível responder agora.' : 'Não foi possível gerar a análise agora.';
}
