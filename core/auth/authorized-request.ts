import { ApiError } from '@/core/api/request';

export type AuthorizedRequestOptions = {
  replayOnUnauthorized?: boolean;
  signal?: AbortSignal;
};

export class SessionRenewedError extends ApiError {
  constructor() {
    super('Sessão renovada. Envie a solicitação novamente.', 401);
  }
}

export async function withAuthorizedAccessToken<T>(
  accessToken: string | null,
  refresh: () => Promise<string | null>,
  operation: (token: string) => Promise<T>,
  options: AuthorizedRequestOptions = {},
): Promise<T> {
  if (!accessToken) throw new ApiError('Sua sessão expirou. Entre novamente.', 401);
  try {
    return await operation(accessToken);
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 401) throw error;
    if (options.signal?.aborted) throw error;
    const rotatedAccessToken = await refresh();
    if (!rotatedAccessToken || options.signal?.aborted) throw error;
    if (options.replayOnUnauthorized === false) throw new SessionRenewedError();
    return operation(rotatedAccessToken);
  }
}
