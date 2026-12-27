import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, StyleSheet, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';

import { Brand } from '@/components/Brand';
import { useDiscreetNotice } from '@/components/DiscreetNotice';
import { NoticeDialog, useNoticeDialog } from '@/components/NoticeDialog';
import { OfflineNotice, useOfflineGate } from '@/components/OfflineNotice';
import { Screen } from '@/components/Screen';
import { useColorScheme } from '@/components/useColorScheme';
import { createGroup, getFriends, getGroups, sendFriendRequest, type Friend, type Group } from '@/core/api/social-api';
import {
  FRIEND_REQUEST_SENT_MESSAGE,
  FRIEND_REQUEST_SENT_TITLE,
  friendRequestErrorMessage,
} from '@/core/api/friend-request-messages';
import { useAuth } from '@/core/auth/auth-context';
import { useOffline } from '@/core/offline/context';
import { needsNetworkNotice, useLocalData } from '@/core/offline/local-data-context';
import { useScreenRefresh } from '@/core/refresh/refresh-context';
import { palette, radius } from '@/constants/Colors';

/** B2: na sessão local, convidar amigos e criar grupos precisam da rede (aviso honesto, sem pedido). */
export const READ_ONLY_FRIENDS_TEXT = 'Sem internet: convidar amigos e criar grupos precisam da rede para isto.';
export const NETWORK_ONLY_TITLE = 'Sem internet';

export default function Friends() {
  const c = palette[useColorScheme() ?? 'light'];
  const { authorizedRequest } = useAuth();
  const offline = useOffline();
  const offlineRef = useRef(offline.offline);
  offlineRef.current = offline.offline;
  const [friends, setFriends] = useState<Friend[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [email, setEmail] = useState('');
  const [groupName, setGroupName] = useState('');
  const [loading, setLoading] = useState(true);
  const [notice, showNotice, closeNotice] = useNoticeDialog();
  const discreetNotice = useDiscreetNotice();
  const [offlineAction, blockOffline] = useOfflineGate(offline.offline);
  // B2: na sessão local (aberta sem internet) os dados vêm guardados, e convidar ou criar grupo
  // precisa da rede: fica desligado com aviso honesto, sem pedido que falhe com culpa no servidor.
  const localOnly = useLocalData().stale;
  const localOnlyRef = useRef(localOnly);
  localOnlyRef.current = localOnly;
  const mounted = useRef(true);
  const loadRequestId = useRef(0);
  const load = useCallback(async (force = false) => {
    const requestId = ++loadRequestId.current;
    if (!force && offlineRef.current && !localOnlyRef.current) {
      // Amigos e grupos ficam só no servidor: sem conexão a tela só mostra o aviso.
      // Na sessão local (item 14), mesmo sem rede, os dados guardados aparecem: vêm da cache de leitura.
      if (mounted.current && requestId === loadRequestId.current) setLoading(false);
      return;
    }
    try {
      const [f, g] = await Promise.all([authorizedRequest(getFriends), authorizedRequest(getGroups)]);
      if (!mounted.current || requestId !== loadRequestId.current) return;
      setFriends(f);
      setGroups(g);
    } catch {
      if (!mounted.current || requestId !== loadRequestId.current) return;
      if (!offlineRef.current) {
        if (localOnlyRef.current) showNotice('Sem internet', 'Sem internet: amigos e grupos não estão guardados neste aparelho. Conecte-se e tente novamente.', 'info');
        else showNotice('Não foi possível carregar', 'Tente novamente.');
      }
    } finally {
      if (mounted.current && requestId === loadRequestId.current) setLoading(false);
    }
  }, [authorizedRequest, showNotice]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useScreenRefresh(load);

  async function retry() {
    if (await offline.refreshOnline().catch(() => false)) {
      setLoading(true);
      await load(true);
    }
  }

  async function invite() {
    if (localOnly) {
      showNotice(NETWORK_ONLY_TITLE, needsNetworkNotice('enviar o convite de amizade'), 'info');
      return;
    }
    if (!email.trim()) return;
    if (offline.offline) {
      blockOffline('enviar um convite de amizade');
      return;
    }
    try {
      await authorizedRequest(t => sendFriendRequest(t, email.trim()));
      setEmail('');
      // P6: o servidor não diz se o endereço tem conta, por isso o app confirma só o recebimento.
      discreetNotice.show(FRIEND_REQUEST_SENT_TITLE, FRIEND_REQUEST_SENT_MESSAGE);
    } catch (error) {
      showNotice('Não foi possível convidar', friendRequestErrorMessage(error));
    }
  }

  async function makeGroup() {
    if (localOnly) {
      showNotice(NETWORK_ONLY_TITLE, needsNetworkNotice('criar o grupo'), 'info');
      return;
    }
    if (!groupName.trim()) return;
    if (offline.offline) {
      blockOffline('criar um grupo');
      return;
    }
    try {
      await authorizedRequest(t => createGroup(t, { name: groupName.trim(), description: null, memberUserIds: friends.map(x => x.userId) }));
      setGroupName('');
      void load();
    } catch {
      showNotice('Não foi possível criar grupo', 'Tente novamente.');
    }
  }

  // B2: na sessão local, convidar e criar grupo ficam desligados (o aviso acima diz por quê).
  // Sem servidor de verdade (offline): cartão de verificação. Na sessão local, os dados guardados aparecem para consulta.
  const offlineBlocked = offline.offline && !localOnly;
  const blocked = offlineBlocked || localOnly;
  return (
    <Screen
      avoidKeyboard
      keyboardShouldPersistTaps="always"
      keyboardDismissMode="none"
      refreshControl={<RefreshControl refreshing={loading} onRefresh={() => { setLoading(true); void load(); }} tintColor={c.primary} />}
    >
      <Brand />
      <Text style={[s.title, { color: c.text }]}>Amigos e grupos</Text>
      {offlineBlocked ? <OfflineNotice message={offlineAction ?? 'ver amigos, convidar pessoas e criar grupos'} onRetry={retry} /> : null}
      {localOnly ? <Text style={[s.muted, { color: c.warning }]}>{READ_ONLY_FRIENDS_TEXT}</Text> : null}
      <View style={[s.card, { backgroundColor: c.surface, borderColor: c.border }]}>
        <Text style={[s.section, { color: c.text }]}>Convidar amigo</Text>
        {localOnly ? <Text style={[s.muted, { color: c.warning }]}>{needsNetworkNotice('enviar o convite de amizade')}</Text> : null}
        <TextInput value={email} onChangeText={setEmail} editable={!blocked} autoCapitalize="none" keyboardType="email-address" placeholder="email@exemplo.com" placeholderTextColor={c.textMuted} style={[s.input, { borderColor: c.border, color: c.text }, blocked && s.disabled]} />
        <Pressable accessibilityRole="button" accessibilityLabel="Enviar convite" accessibilityState={{ disabled: blocked }} disabled={blocked} onPress={() => void invite()} style={[s.button, { backgroundColor: c.primary }, blocked && s.disabled]}>
          <Text style={s.buttonText}>Enviar convite</Text>
        </Pressable>
      </View>
      <Text style={[s.section, { color: c.text }]}>Seus amigos</Text>
      {!blocked && loading && !friends.length ? <ActivityIndicator color={c.primary} /> : friends.map(friend => (
        <View key={friend.friendshipId} style={[s.row, { backgroundColor: c.surface, borderColor: c.border }]}>
          <View>
            <Text style={[s.name, { color: c.text }]}>{friend.displayName}</Text>
            <Text style={[s.muted, { color: c.textMuted }]}>{friend.email}</Text>
          </View>
        </View>
      ))}
      {!blocked && !loading && !friends.length ? <Text style={[s.muted, { color: c.textMuted }]}>Convide alguém para compartilhar dívidas e entrar em grupos.</Text> : null}
      <View style={[s.card, { backgroundColor: c.surface, borderColor: c.border }]}>
        <Text style={[s.section, { color: c.text }]}>Novo grupo</Text>
        {localOnly ? <Text style={[s.muted, { color: c.warning }]}>{needsNetworkNotice('criar o grupo')}</Text> : null}
        <TextInput value={groupName} onChangeText={setGroupName} editable={!blocked} placeholder="Ex.: Viagem de férias" placeholderTextColor={c.textMuted} style={[s.input, { borderColor: c.border, color: c.text }, blocked && s.disabled]} />
        <Pressable accessibilityRole="button" accessibilityLabel="Criar com amigos" accessibilityState={{ disabled: blocked }} disabled={blocked} onPress={() => void makeGroup()} style={[s.button, { backgroundColor: c.primary }, blocked && s.disabled]}>
          <Text style={s.buttonText}>Criar com amigos</Text>
        </Pressable>
      </View>
      <Text style={[s.section, { color: c.text }]}>Grupos</Text>
      {groups.map(group => (
        <Pressable key={group.id} onPress={() => router.push({ pathname: '/group/[id]', params: { id: group.id } })} style={[s.row, { backgroundColor: c.surface, borderColor: c.border }]}>
          <View style={{ flex: 1 }}>
            <Text style={[s.name, { color: c.text }]}>{group.name}</Text>
            <Text style={[s.muted, { color: c.textMuted }]}>{group.members.length} membro{group.members.length === 1 ? '' : 's'}</Text>
          </View>
          <Text style={{ color: c.primary, fontFamily: 'Inter_800ExtraBold', fontSize: 20 }}>›</Text>
        </Pressable>
      ))}
      <NoticeDialog notice={notice} onClose={closeNotice} />
    </Screen>
  );
}

const s = StyleSheet.create({
  title: { fontFamily: 'Inter_800ExtraBold', fontSize: 28, letterSpacing: -.8 },
  section: { fontFamily: 'Inter_700Bold', fontSize: 18 },
  card: { borderWidth: 1, borderRadius: radius.component, padding: 16, gap: 12 },
  input: { minHeight: 48, borderWidth: 1, borderRadius: radius.control, paddingHorizontal: 13, fontFamily: 'Inter_400Regular' },
  button: { minHeight: 48, borderRadius: radius.control, alignItems: 'center', justifyContent: 'center' },
  buttonText: { fontFamily: 'Inter_700Bold', color: '#fff' },
  row: { borderWidth: 1, borderRadius: radius.component, padding: 15 },
  name: { fontFamily: 'Inter_700Bold', fontSize: 15 },
  muted: { fontFamily: 'Inter_400Regular', fontSize: 13 },
  disabled: { opacity: .45 },
});
