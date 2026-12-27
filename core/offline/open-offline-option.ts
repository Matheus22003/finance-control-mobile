import * as SecureStore from 'expo-secure-store';

import type { AuthUser } from '@/core/auth/types';

/**
 * Item 14 — opção do utilizador, depois de logado, para abrir o app sem rede com os dados locais.
 * Padrão desligado: sem registo guardado, a opção está desligada. Desligar (ou terminar sessão)
 * apaga o registo. A identidade fica aqui para o arranque sem rede, em que o servidor não é
 * consultado — por isso só é aproveitada com a sessão (refresh token) ainda guardada.
 */
export type OpenOfflineOption = {
  version: 1;
  userId: string;
  enabled: true;
  user: AuthUser;
};

const OPEN_OFFLINE_OPTION_KEY = 'finance-control.mobile.open-offline';

const secureOptions: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

/** Lê o registo do armazenamento seguro; qualquer coisa inválida ou desligada conta como ausente. */
export function parseOpenOfflineOption(raw: string | null | undefined): OpenOfflineOption | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<OpenOfflineOption> | null;
    if (!value || value.version !== 1 || value.enabled !== true) return null;
    if (typeof value.userId !== 'string' || !value.userId) return null;
    const user = value.user as Partial<AuthUser> | undefined;
    if (!user || typeof user !== 'object' || user.id !== value.userId) return null;
    if (typeof user.email !== 'string' || typeof user.displayName !== 'string') return null;
    return { version: 1, userId: value.userId, enabled: true, user: { id: user.id, email: user.email, displayName: user.displayName } };
  } catch {
    return null;
  }
}

export async function readOpenOfflineOption(): Promise<OpenOfflineOption | null> {
  try {
    return parseOpenOfflineOption(await SecureStore.getItemAsync(OPEN_OFFLINE_OPTION_KEY, secureOptions));
  } catch {
    return null;
  }
}

export async function writeOpenOfflineOption(option: OpenOfflineOption): Promise<void> {
  await SecureStore.setItemAsync(OPEN_OFFLINE_OPTION_KEY, JSON.stringify(option), secureOptions);
}

export async function clearOpenOfflineOption(): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(OPEN_OFFLINE_OPTION_KEY, secureOptions);
  } catch {
    // Nada a limpar.
  }
}
