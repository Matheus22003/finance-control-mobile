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
import { useScreenRefresh } from '@/core/refresh/refresh-context';
import { palette, radius } from '@/constants/Colors';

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
  const mounted = useRef(true);
  const loadRequestId = useRef(0);
  const load = useCallback(async (force = false) => {
    const requestId = ++loadRequestId.current;
    if (!force && offlineRef.current) {
      // Amigos e grupos ficam só no servidor: sem conexão a tela só mostra o aviso.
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
      if (!offlineRef.current) showNotice('Não foi possível carregar', 'Tente novamente.');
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

  const blocked = offline.offline;
  return (
    <Screen
      avoidKeyboard
      keyboardShouldPersistTaps="always"
      keyboardDismissMode="none"
      refreshControl={<RefreshControl refreshing={loading} onRefresh={() => { setLoading(true); void load(); }} tintColor={c.primary} />}
    >
      <Brand />
      <Text style={[s.title, { color: c.text }]}>Amigos e grupos</Text>
      {blocked ? <OfflineNotice message={offlineAction ?? 'ver amigos, convidar pessoas e criar grupos'} onRetry={retry} /> : null}
      <View style={[s.card, { backgroundColor: c.surface, borderColor: c.border }]}>
        <Text style={[s.section, { color: c.text }]}>Convidar amigo</Text>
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
