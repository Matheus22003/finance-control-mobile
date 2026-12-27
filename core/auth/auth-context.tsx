import Constants from 'expo-constants';
import { AppState, Platform } from 'react-native';
import { createContext, PropsWithChildren, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

import { ApiError } from '@/core/api/request';
import { unregisterMobileDevice } from '@/core/api/mobile-device-api';
import { LocalDataContext, type LocalDataState } from '@/core/offline/local-data-context';
import { clearOpenOfflineOption, readOpenOfflineOption, writeOpenOfflineOption, type OpenOfflineOption } from '@/core/offline/open-offline-option';
import { createReadCache, emptyReadSnapshot, type ReadCache, type ReadCacheSnapshot } from '@/core/offline/read-cache';
import { setReadGateway, type ReadGateway } from '@/core/offline/read-gateway';
import { createReportCache, type ReportCache } from '@/core/offline/report-cache';
import { hasHomeEntryRead, warmLocalData } from '@/core/offline/warm-local-data';
import { mobileLogin, mobileLogout, mobileRefresh } from './mobile-auth-api';
import { clearRefreshToken, getInstallationId, getRefreshToken, replaceRefreshToken } from './secure-session';
import { applySessionResponse, clearSession, createInitialSessionState } from './session-state';
import type { SessionState } from './types';
import { withAuthorizedAccessToken, type AuthorizedRequestOptions } from './authorized-request';

/**
 * Item 14: valor de sessão de uma abertura sem rede com dados locais (opção ligada). Nunca é um
 * token de verdade e nunca sai do aparelho: com `localOnly` o `request` não chama a rede para
 * pedidos com token — as leituras vêm da cache da conta e as escritas ficam na fila offline.
 */
export const LOCAL_SESSION_TOKEN = 'local-session';

/** De quanto em quanto tempo a sessão local tenta renovar com o servidor (a rede pode ter voltado). */
export const LOCAL_REFRESH_RETRY_MS = 10_000;

/** Leituras guardadas (por caminho) antes de descartar as mais antigas. */
export const MAX_CACHED_READS = 200;

type AuthContextValue = SessionState & {
  isRestoring: boolean;
  /** Item 14: opção «abrir sem internet» ligada para a conta atual (padrão desligado). */
  openOfflineEnabled: boolean;
  /** Sessão aberta sem rede com os dados locais: o selo «Desatualizado desde …» aparece. */
  isLocalOnly: boolean;
  /** Hora ISO da última leitura bem-sucedida do servidor (é o que o selo mostra). */
  lastSyncedAt: string | null;
  /**
   * Liga ou desliga a opção; só vale com sessão de verdade e desligar apaga os dados locais de leitura.
   * B1: ligar só resolve depois de os dados da conta estarem guardados; sem eles, recusa e não liga.
   * Devolve `true` quando a operação valeu (ligou com dados guardados, ou desligou).
   */
  setOpenOffline(enabled: boolean): Promise<boolean>;
  /** Tenta renovar a sessão agora (sai da sessão local quando a rede voltou). */
  renewSession(): Promise<boolean>;
  signIn(email: string, password: string): Promise<void>;
  refresh(): Promise<string | null>;
  authorizedRequest<T>(operation: (accessToken: string) => Promise<T>, options?: AuthorizedRequestOptions): Promise<T>;
  signOut(): Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

function platform(): 'android' | 'ios' {
  if (Platform.OS === 'ios') return 'ios';
  return 'android';
}

function deviceName(): string {
  return Platform.OS === 'ios' ? 'iPhone/iPad' : 'Android device';
}

/**
 * C3 — a distinção que decide se a opção é uma escolha ou um prolongamento de sessão revogada:
 * «o servidor disse que não» (4xx, exceto tempo esgotado e excesso de pedidos) ≠ «não consegui
 * falar com o servidor» (rede em baixo, tempo esgotado, 429, 5xx). Só o primeiro termina sessão.
 */
export function isSessionRejected(error: unknown): boolean {
  return error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429;
}

/** Junta dois retratos da mesma conta: por caminho fica a leitura mais recente. */
function mergeSnapshots(base: ReadCacheSnapshot, newer: ReadCacheSnapshot): ReadCacheSnapshot {
  if (base.userId !== newer.userId) return newer;
  const entries = { ...base.entries };
  for (const [path, entry] of Object.entries(newer.entries)) {
    const existing = entries[path];
    if (!existing || existing.savedAt <= entry.savedAt) entries[path] = entry;
  }
  let savedAt = base.savedAt;
  if (newer.savedAt && (!savedAt || newer.savedAt > savedAt)) savedAt = newer.savedAt;
  return { version: 1, userId: base.userId, savedAt, entries };
}

export function AuthProvider({ children }: PropsWithChildren) {
  const [session, setSession] = useState<SessionState>(createInitialSessionState);
  const [isRestoring, setIsRestoring] = useState(true);
  const [localOnly, setLocalOnlyState] = useState(false);
  const [openOfflineEnabled, setOpenOfflineEnabled] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const refreshInFlight = useRef<Promise<string | null> | null>(null);
  const localOnlyRef = useRef(false);
  const enabledRef = useRef(false);
  const accountRef = useRef<string | null>(null);
  const cacheRef = useRef<ReadCache | null>(null);
  const reportCacheRef = useRef<ReportCache | null>(null);
  const snapshotRef = useRef<ReadCacheSnapshot>(emptyReadSnapshot(''));
  // Escritas do retrato em série (uma de cada vez) e geração: desligar/sair/trocar de conta sobe a
  // geração, e uma escrita que ainda esperava na fila desiste em vez de recriar o ficheiro apagado.
  const persistChain = useRef<Promise<void>>(Promise.resolve());
  const generationRef = useRef(0);
  // Último erro de renovação: o ligar da opção usa-o para distinguir «o servidor recusou a
  // sessão» (C3: a renovação forçada pela releitura limpou tudo) de «não deu para ler agora».
  const lastSessionErrorRef = useRef<unknown>(null);

  const cache = useCallback((): ReadCache => {
    if (!cacheRef.current) cacheRef.current = createReadCache();
    return cacheRef.current;
  }, []);

  const reportCache = useCallback((): ReportCache => {
    if (!reportCacheRef.current) reportCacheRef.current = createReportCache();
    return reportCacheRef.current;
  }, []);

  /**
   * Grava o retrato em disco já, em série. B1: sem janela de coalescência — cada leitura guardada
   * fica no ficheiro assim que chega, e `setOpenOffline(true)` só resolve depois desta escrita.
   */
  const persistSnapshot = useCallback((): Promise<void> => {
    const snapshot = snapshotRef.current;
    const userId = snapshot.userId;
    if (!userId || !enabledRef.current) return Promise.resolve();
    const generation = generationRef.current;
    persistChain.current = persistChain.current.then(async () => {
      if (generationRef.current !== generation || !enabledRef.current) return;
      try {
        await cache().save(userId, snapshot);
      } catch {
        // Sem disco: o retrato continua valendo em memória enquanto o app estiver aberto.
      }
    });
    return persistChain.current;
  }, [cache]);

  /**
   * Apaga a opção e todos os dados locais de leitura que ela guardou (cache de leitura e relatório
   * offline, ambos por conta). A fila de operações pendentes é outra coisa e não é tocada.
   */
  const forgetLocalData = useCallback(async () => {
    generationRef.current += 1;
    enabledRef.current = false;
    const option = await readOpenOfflineOption().catch(() => null);
    await clearOpenOfflineOption();
    // Uma escrita já em curso termina antes de apagar; as que ainda esperavam desistem (geração).
    await persistChain.current.catch(() => undefined);
    const ids = new Set<string>();
    if (option?.userId) ids.add(option.userId);
    if (accountRef.current) ids.add(accountRef.current);
    for (const id of ids) {
      try {
        await cache().remove(id);
      } catch {
        // Nada a apagar.
      }
      try {
        await reportCache().remove?.(id);
      } catch {
        // Nada a apagar.
      }
    }
    enabledRef.current = false;
    snapshotRef.current = emptyReadSnapshot('');
    setOpenOfflineEnabled(false);
    setLastSyncedAt(null);
  }, [cache, reportCache]);

  const erase = useCallback(async () => {
    await clearRefreshToken();
    await forgetLocalData();
    localOnlyRef.current = false;
    setLocalOnlyState(false);
    accountRef.current = null;
    setSession(clearSession);
  }, [forgetLocalData]);

  /**
   * Sessão renovada ou iniciada com o servidor. A opção só vale para a conta que a ligou: um
   * registo de outra conta é apagado; sem opção, nada é guardado nem mostrado.
   */
  const accept = useCallback(async (response: Awaited<ReturnType<typeof mobileLogin>>) => {
    await replaceRefreshToken(response.refreshToken);
    const userId = response.user.id;
    const option = await readOpenOfflineOption();
    if (option && option.userId !== userId) await forgetLocalData();
    const enabled = Boolean(option && option.userId === userId && option.enabled);
    enabledRef.current = enabled;
    setOpenOfflineEnabled(enabled);
    accountRef.current = userId;
    if (enabled) {
      const stored = (await cache().load(userId)) ?? emptyReadSnapshot(userId);
      // Uma renovação no meio da sessão não pode perder leituras ainda por gravar em disco.
      snapshotRef.current = snapshotRef.current.userId === userId ? mergeSnapshots(stored, snapshotRef.current) : stored;
      setLastSyncedAt(snapshotRef.current.savedAt);
    } else {
      snapshotRef.current = emptyReadSnapshot(userId);
      setLastSyncedAt(null);
      try {
        await cache().remove(userId);
      } catch {
        // Nada a apagar.
      }
    }
    setSession(current => applySessionResponse(current, response));
  }, [cache, forgetLocalData]);

  const refresh = useCallback(async (): Promise<string | null> => {
    if (refreshInFlight.current) return refreshInFlight.current;

    const operation = (async () => {
      const [refreshToken, installationId] = await Promise.all([getRefreshToken(), getInstallationId()]);
      if (!refreshToken) {
        // Sem refresh token não há sessão para renovar; um registo da opção sem sessão é rasto: apaga.
        if (enabledRef.current || await readOpenOfflineOption()) await forgetLocalData();
        return null;
      }

      try {
        const response = await mobileRefresh(refreshToken, installationId);
        await accept(response);
        if (localOnlyRef.current) {
          // A rede voltou e o servidor aceitou a sessão: deixa de ser leitura local.
          localOnlyRef.current = false;
          setLocalOnlyState(false);
        }
        return response.accessToken;
      } catch (error) {
        lastSessionErrorRef.current = error;
        if (isSessionRejected(error)) await erase();
        throw error;
      }
    })();
    refreshInFlight.current = operation;
    try {
      return await operation;
    } finally {
      refreshInFlight.current = null;
    }
  }, [accept, erase, forgetLocalData]);

  /**
   * C2 — abre com os dados locais da conta quando, sem resposta do servidor, a opção está ligada
   * e o refresh token continua guardado. Nada aqui fala com a rede.
   */
  const openLocalSession = useCallback(async (option: OpenOfflineOption) => {
    const stored = (await cache().load(option.userId)) ?? emptyReadSnapshot(option.userId);
    // B1: opção ligada sem nenhum dado guardado (ex.: o app foi fechado no meio da gravação ao
    // ligar) não abre uma sessão local vazia com «Desatualizado» sem hora: pede login como hoje e
    // tira o registo, para a próxima vez com internet ligar de novo já com dados.
    // Parecer da QA Release (head 0c1c2f9b): o mesmo vale para um retrato guardado SEM o resumo
    // do Início (cópia parcial de uma versão anterior): a opção só abre com a leitura de entrada.
    if (!stored.savedAt || Object.keys(stored.entries).length === 0 || !hasHomeEntryRead(stored.entries)) {
      accountRef.current = option.userId;
      await forgetLocalData();
      return false;
    }
    enabledRef.current = true;
    accountRef.current = option.userId;
    snapshotRef.current = stored;
    setOpenOfflineEnabled(true);
    setLastSyncedAt(stored.savedAt);
    localOnlyRef.current = true;
    setLocalOnlyState(true);
    setSession({ accessToken: LOCAL_SESSION_TOKEN, expiresAt: null, user: option.user });
    return true;
  }, [cache, forgetLocalData]);

  useEffect(() => {
    void (async () => {
      try {
        await refresh();
      } catch (error) {
        // C3: o servidor recusou a sessão (4xx) → o refresh já limpou tudo e fica o login.
        // Sem resposta (rede em baixo, tempo esgotado, servidor a falhar): com a opção ligada e o
        // refresh token ainda guardado, abre com os dados locais desta conta.
        if (!isSessionRejected(error)) {
          const [option, refreshToken] = await Promise.all([readOpenOfflineOption(), getRefreshToken()]);
          // C1/B1: só com a opção ligada (registo válido; padrão desligado = sem registo) e com dados
          // desta conta já guardados; sem eles, fica o login como hoje.
          if (option && refreshToken) await openLocalSession(option);
        }
      } finally {
        setIsRestoring(false);
      }
    })();
  }, [refresh, openLocalSession]);

  // Sessão local: tenta renovar sozinha (a rede pode ter voltado) e ao voltar ao app.
  useEffect(() => {
    if (!localOnly) return;
    const attempt = () => {
      if (refreshInFlight.current) return;
      void refresh().catch(() => undefined);
    };
    const timer = setInterval(attempt, LOCAL_REFRESH_RETRY_MS);
    const subscription = AppState.addEventListener?.('change', nextState => {
      if (nextState === 'active') attempt();
    });
    return () => {
      clearInterval(timer);
      subscription?.remove?.();
    };
  }, [localOnly, refresh]);

  // Porta da cache para o cliente HTTP: instalada enquanto o provedor está montado.
  const gateway = useMemo<ReadGateway>(() => ({
    get localOnly() {
      return localOnlyRef.current;
    },
    has: path => Object.prototype.hasOwnProperty.call(snapshotRef.current.entries, path),
    read: path => snapshotRef.current.entries[path]?.body,
    record: (path, body) => {
      const userId = accountRef.current;
      if (!userId || !enabledRef.current) return;
      const snapshot = snapshotRef.current;
      // Nunca mistura contas: só grava no retrato da própria conta.
      if (snapshot.userId !== userId) return;
      const now = new Date().toISOString();
      snapshot.entries[path] = { savedAt: now, body };
      snapshot.savedAt = now;
      const paths = Object.keys(snapshot.entries);
      if (paths.length > MAX_CACHED_READS) {
        paths.sort((a, b) => snapshot.entries[a]!.savedAt.localeCompare(snapshot.entries[b]!.savedAt));
        for (const oldest of paths.slice(0, paths.length - MAX_CACHED_READS)) delete snapshot.entries[oldest];
      }
      setLastSyncedAt(now);
      void persistSnapshot();
    },
  }), [persistSnapshot]);

  useEffect(() => {
    setReadGateway(gateway);
    return () => {
      setReadGateway(null);
      void persistSnapshot();
    };
  }, [gateway, persistSnapshot]);

  const signIn = useCallback(async (email: string, password: string) => {
    const response = await mobileLogin({
      email: email.trim(),
      password,
      deviceInstallationId: await getInstallationId(),
      deviceName: deviceName(),
      platform: platform(),
      appVersion: Constants.expoConfig?.version ?? '1.0.0',
    });
    await accept(response);
  }, [accept]);

  const authorizedRequest = useCallback(async <T,>(operation: (accessToken: string) => Promise<T>, options?: AuthorizedRequestOptions): Promise<T> => {
    return withAuthorizedAccessToken(session.accessToken, refresh, operation, options);
  }, [refresh, session.accessToken]);

  /**
   * O1/O2 — padrão desligado: só liga com sessão de verdade (não na sessão local nem no login).
   * O4 — desligar apaga a opção e os dados locais de leitura; na sessão local volta ao login.
   * B1 — ligar só vale depois de os dados desta conta estarem guardados neste aparelho: relê
   * agora as leituras canônicas das abas e grava o retrato em disco antes de resolver. Se nada
   * puder ser guardado (sem servidor neste instante), a opção volta a desligada e devolve
   * `false`, para o ecrã dizer a verdade em vez de ligar uma opção que abriria o app vazio.
   * A aceitação exige a leitura de entrada (o resumo do Início, `HOME_ENTRY_READ_PATH`): com o
   * resumo em falta a opção não liga, mesmo que as outras leituras tenham entrado.
   */
  const setOpenOffline = useCallback(async (enabled: boolean): Promise<boolean> => {
    const user = session.user;
    const realSession = Boolean(session.accessToken) && !localOnlyRef.current;
    if (enabled) {
      // Defesa em profundidade (O2): sem sessão de verdade — ou na sessão local, que é só leitura —
      // não liga nada, não grava nada e não esvazia o que já está guardado.
      if (!user || !realSession) return false;
      lastSessionErrorRef.current = null;
      await writeOpenOfflineOption({ version: 1, userId: user.id, enabled: true, user: { id: user.id, email: user.email, displayName: user.displayName } });
      enabledRef.current = true;
      accountRef.current = user.id;
      snapshotRef.current = emptyReadSnapshot(user.id);
      setLastSyncedAt(null);
      let saved = 0;
      try {
        saved = await warmLocalData(authorizedRequest);
      } catch {
        saved = 0;
      }
      const savedAt = snapshotRef.current.savedAt;
      await persistSnapshot();
      // C3: se a renovação que a leitura forçou descobriu que o servidor recusou a sessão, o
      // refresh já limpou tudo (e a geração já fez a escrita pendente desistir); nada para ligar.
      if (isSessionRejected(lastSessionErrorRef.current) || !(await getRefreshToken())) return false;
      // Parecer da QA Release (head 0c1c2f9b) — cópia parcial não basta: a aceitação exige a
      // leitura de entrada (o resumo do Início). As outras onze podem falhar sem impedir ligar;
      // os três estados ficam fixados por teste: só o resumo (1/12) liga; 11/12 sem o resumo não
      // liga; 12/12 liga.
      const hasHomeSummary = hasHomeEntryRead(snapshotRef.current.entries);
      if (saved === 0 || !savedAt || !hasHomeSummary) {
        await forgetLocalData();
        return false;
      }
      setLastSyncedAt(savedAt);
      setOpenOfflineEnabled(true);
      return true;
    }
    await forgetLocalData();
    if (localOnlyRef.current) {
      localOnlyRef.current = false;
      setLocalOnlyState(false);
      accountRef.current = null;
      setSession(createInitialSessionState());
    }
    return true;
  }, [authorizedRequest, forgetLocalData, persistSnapshot, session]);

  const renewSession = useCallback(async (): Promise<boolean> => {
    lastSessionErrorRef.current = null;
    try {
      return Boolean(await refresh());
    } catch {
      return false;
    }
  }, [refresh]);

  const signOut = useCallback(async () => {
    const [refreshToken, installationId] = await Promise.all([getRefreshToken(), getInstallationId()]);
    try {
      // Remove the push device while the current access token is still valid.
      if (session.accessToken && !localOnlyRef.current) {
        await authorizedRequest(accessToken => unregisterMobileDevice(
          accessToken,
          { installationId },
          Platform.OS === 'ios' ? 'ios' : 'android',
        ));
      }
    } catch {
      // Logout must continue if the future device contract is unavailable.
    }
    try {
      if (refreshToken) await mobileLogout(refreshToken, installationId);
    } catch {
      // Local credential removal is intentional even if the network is unavailable.
    } finally {
      await erase();
    }
  }, [authorizedRequest, erase, session.accessToken]);

  const value = useMemo<AuthContextValue>(() => ({
    ...session,
    isRestoring,
    openOfflineEnabled,
    isLocalOnly: localOnly,
    lastSyncedAt,
    setOpenOffline,
    renewSession,
    signIn,
    refresh,
    authorizedRequest,
    signOut,
  }), [authorizedRequest, isRestoring, lastSyncedAt, localOnly, openOfflineEnabled, refresh, renewSession, session, setOpenOffline, signIn, signOut]);
  const localData = useMemo<LocalDataState>(() => ({ stale: localOnly, lastSyncedAt, retry: renewSession }), [lastSyncedAt, localOnly, renewSession]);
  return (
    <LocalDataContext.Provider value={localData}>
      <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
    </LocalDataContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be rendered inside AuthProvider.');
  return value;
}
