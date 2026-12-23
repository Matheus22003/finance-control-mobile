/** Mensagens padrão para ações que dependem do servidor e ficam desligadas sem conexão. */
export const OFFLINE_TITLE = 'Sem conexão com o servidor';

export function offlineGuidance(action: string): string {
  return `Para ${action}, conecte-se à internet e tente novamente.`;
}

type Connectivity = {
  online: boolean;
  refreshOnline(): Promise<boolean>;
};

/**
 * Confirma se dá para chamar o servidor agora. Se o estado conhecido é "offline", refaz a
 * checagem real uma vez (a rede pode ter voltado) antes de desligar a ação.
 */
export async function ensureOnline(
  connectivity: Connectivity,
  action: string,
): Promise<{ ok: true } | { ok: false; title: string; message: string }> {
  const online = connectivity.online || (await connectivity.refreshOnline().catch(() => false));
  if (online) return { ok: true };
  return { ok: false, title: OFFLINE_TITLE, message: offlineGuidance(action) };
}
