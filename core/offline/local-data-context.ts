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

/** B1: a opção não liga enquanto não houver dados desta conta guardados neste aparelho. */
export const OPEN_OFFLINE_NO_DATA_MESSAGE = 'Sem conexão com o servidor agora, não deu para guardar os dados neste aparelho. A opção continua desligada; tente de novo com internet.';

/**
 * B2 — a sessão local (aberta sem internet) é só de leitura para o que vem da cache. Escritas que
 * não entram na fila offline de lançamentos (orçamento, metas, recorrências, dívidas, amigos,
 * grupos, liquidação, importação de PDF, exportar CSV, trocar o tipo) precisam da rede: ficam
 * desligadas e o aviso diz a verdade — «sem internet, precisa da rede para isto» — em vez de
 * deixar o pedido falhar com a culpa no servidor.
 */
export const NEEDS_NETWORK_TEXT = 'sem internet, precisa da rede para isto';

/** Aviso honesto de uma ação que a sessão local não pode fazer: nomeia a ação e diz que precisa da rede. */
export function needsNetworkNotice(action: string): string {
  return `Sem internet: ${action} precisa da rede para isto. Conecte-se e tente novamente.`;
}
