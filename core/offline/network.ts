import * as Network from 'expo-network';

import { apiUrl } from '@/core/api/config';

const HEALTH_TIMEOUT_MS = 4000;

/** Sinal do sistema: existe rede ativa e, quando o aparelho informa, acesso à internet. */
export async function systemHasNetwork(): Promise<boolean> {
  try {
    const state = await Network.getNetworkStateAsync();
    if (state.isConnected === false) return false;
    if (state.isInternetReachable === false) return false;
    return true;
  } catch {
    // Sem o sinal do sistema, a checagem real no servidor decide.
    return true;
  }
}

/** Checagem barata e real: GET /health no BFF, com tempo curto. */
export async function checkBffReachable(fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS);
  try {
    const response = await fetchImpl(apiUrl('/health'), {
      method: 'GET',
      headers: { Accept: 'application/json', skip_zrok_interstitial: 'true' },
      signal: controller.signal,
    });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Online de verdade = rede no aparelho e servidor respondendo. */
export async function checkOnline(): Promise<boolean> {
  if (!(await systemHasNetwork())) return false;
  return checkBffReachable();
}
