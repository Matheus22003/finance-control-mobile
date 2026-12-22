import { afterEach, describe, expect, it, vi } from 'vitest';

import { aiErrorMessage, analyzeFinancialLife, askAboutFinancialLife, isValidAiQuestion } from './ai-api';
import { withAuthorizedAccessToken } from '@/core/auth/authorized-request';

afterEach(() => vi.unstubAllGlobals());

describe('AI BFF contract', () => {
  it('posts the selected month or trimmed question with only the current bearer', async () => {
    const response = { answer: 'Resposta fictícia', suggestedQuestions: ['E no próximo mês?'] };
    const fetch = vi.fn(async (_url: string, _options: RequestInit) => Response.json(response));
    vi.stubGlobal('fetch', fetch);

    await analyzeFinancialLife('account-a', '2026-11');
    await expect(askAboutFinancialLife('account-b', '  Qual o saldo?  ')).resolves.toEqual(response);

    expect(fetch).toHaveBeenNthCalledWith(1, expect.stringMatching(/\/api\/v1\/ai\/analyze$/), expect.objectContaining({
      method: 'POST', body: '{"month":"2026-11"}',
    }));
    expect(fetch).toHaveBeenNthCalledWith(2, expect.stringMatching(/\/api\/v1\/ai\/ask$/), expect.objectContaining({
      method: 'POST', body: '{"question":"Qual o saldo?"}',
    }));
    for (const [i, account] of ['account-a', 'account-b'].entries()) {
      const options = fetch.mock.calls[i][1];
      expect(new Headers(options.headers).get('authorization')).toBe('Bearer ' + account);
    }
  });

  it('renews after a 401 without replaying the AI request', async () => {
    const fetch = vi.fn(async () => Response.json({}, { status: 401 }));
    vi.stubGlobal('fetch', fetch);
    const refresh = vi.fn().mockResolvedValue('new-token');
    const failure = await withAuthorizedAccessToken('expired', refresh,
      token => askAboutFinancialLife(token, 'Qual o saldo?'), { replayOnUnauthorized: false },
    ).catch((error: unknown) => error);

    expect(aiErrorMessage(failure, 'ask')).toMatch(/Sessão renovada/);
    expect(refresh).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each([429, 502, 503, 504])('presents a safe message without retry for HTTP %s', async (status) => {
    const fetch = vi.fn(async () => Response.json({ detail: 'private provider detail' }, { status }));
    vi.stubGlobal('fetch', fetch);
    const error = await analyzeFinancialLife('account-a', '2026-11').catch((failure: unknown) => failure);
    expect(aiErrorMessage(error, 'analyze')).toMatch(/limite|indisponível|demorou/);
    expect(aiErrorMessage(error, 'analyze')).not.toContain('private provider detail');
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('uses the Web and BFF question bounds after trimming', () => {
    expect(isValidAiQuestion(' ab ')).toBe(false);
    expect(isValidAiQuestion(' abc ')).toBe(true);
    expect(isValidAiQuestion('a'.repeat(500))).toBe(true);
    expect(isValidAiQuestion('a'.repeat(501))).toBe(false);
  });
});
