import { createContext, useContext } from 'react';

/**
 * Estado dos dados locais para o ecrã (item 14). O AuthProvider publica-o; um Screen montado fora
 * do provedor (testes isolados) recebe o valor neutro: sem selo.
 */
export type LocalDataState = {
  /** true quando o app abriu sem rede com os dados locais guardados (opção ligada): o selo aparece. */
  stale: boolean;
  /** ISO da última sincronização com o servidor; é a hora que o selo mostra. */
  lastSyncedAt: string | null;
  /** Tenta renovar a sessão com o servidor agora (o selo sai quando a renovação dá certo). */
  retry(): Promise<boolean>;
};

const detached: LocalDataState = { stale: false, lastSyncedAt: null, retry: async () => false };

export const LocalDataContext = createContext<LocalDataState>(detached);

export function useLocalData(): LocalDataState {
  return useContext(LocalDataContext);
}

/** «27/12/2026 às 09:12» no fuso do aparelho; null quando não há hora válida. */
export function formatSyncedAt(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()} às ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Texto do selo de desatualizado: diz de quando são os dados, não só que a rede caiu. */
export function staleBadgeLabel(lastSyncedAt: string | null | undefined): string {
  const formatted = formatSyncedAt(lastSyncedAt);
  return formatted ? `Desatualizado desde ${formatted}` : 'Desatualizado';
}

export const STALE_DETAIL = 'Sem conexão com o servidor. Estes são os últimos dados guardados neste aparelho e serão atualizados quando a internet voltar.';
