import { useLayoutEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import {
  aiErrorMessage, analyzeFinancialLife, askAboutFinancialLife, isValidAiQuestion,
  QUESTION_MAX_LENGTH, type AiAnalysis,
} from '@/core/api/ai-api';
import { useAuth } from '@/core/auth/auth-context';
import { formatMonth, localMonth, shiftMonth } from '@/core/finance/month';
import { useOffline } from '@/core/offline/context';
import { needsNetworkNotice, useLocalData } from '@/core/offline/local-data-context';
import { offlineGuidance } from '@/core/offline/messages';
import { palette, radius } from '@/constants/Colors';
import { useColorScheme } from './useColorScheme';

const initialQuestions = [
  'Quem ainda me deve dinheiro?',
  'De onde acumulei minhas dívidas?',
  'Quanto gastei com alimentação?',
  'Consigo atingir minha meta?',
];
type Turn = { question: string; answer?: string };

export function IntelligentAnalysis() {
  const colors = palette[useColorScheme() ?? 'light'];
  const { authorizedRequest } = useAuth();
  const offline = useOffline();
  // B2: na sessão local (aberta sem internet) a análise e as perguntas precisam da rede; ficam desligadas com aviso honesto.
  const localOnly = useLocalData().stale;
  const needsNetwork = offline.offline || localOnly;
  const networkGuidance = (action: string) => (localOnly ? needsNetworkNotice(action) : offlineGuidance(action));
  const [month, setMonth] = useState(localMonth);
  const [analysis, setAnalysis] = useState<AiAnalysis | null>(null);
  const [analysisError, setAnalysisError] = useState('');
  const [analyzing, setAnalyzing] = useState(false);
  const [question, setQuestion] = useState('');
  const [questionError, setQuestionError] = useState('');
  const [asking, setAsking] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [suggestions, setSuggestions] = useState(initialQuestions);
  const analysisRequest = useRef<AbortController | null>(null);
  const questionRequest = useRef<AbortController | null>(null);

  useLayoutEffect(() => () => {
    analysisRequest.current?.abort();
    questionRequest.current?.abort();
  }, []);

  function changeMonth(delta: number) {
    analysisRequest.current?.abort();
    analysisRequest.current = null;
    setAnalyzing(false);
    setAnalysis(null);
    setAnalysisError('');
    setMonth(current => shiftMonth(current, delta));
  }

  async function analyze() {
    if (analysisRequest.current) return;
    if (needsNetwork) {
      setAnalysisError(networkGuidance('gerar a análise'));
      return;
    }
    const controller = new AbortController();
    analysisRequest.current = controller;
    setAnalyzing(true);
    setAnalysisError('');
    try {
      const result = await authorizedRequest(token => analyzeFinancialLife(token, month, controller.signal), {
        replayOnUnauthorized: false, signal: controller.signal,
      });
      if (!controller.signal.aborted) setAnalysis(result);
    } catch (error) {
      if (!controller.signal.aborted) setAnalysisError(aiErrorMessage(error, 'analyze'));
    } finally {
      if (analysisRequest.current === controller && !controller.signal.aborted) {
        analysisRequest.current = null;
        setAnalyzing(false);
      }
    }
  }

  async function ask(rawQuestion: string) {
    const trimmed = rawQuestion.trim();
    if (!isValidAiQuestion(trimmed) || questionRequest.current) return;
    if (needsNetwork) {
      setQuestionError(networkGuidance('perguntar aos seus dados'));
      return;
    }
    const controller = new AbortController();
    questionRequest.current = controller;
    setAsking(true);
    setQuestion('');
    setQuestionError('');
    setTurns(current => [...current, { question: trimmed }]);
    try {
      const result = await authorizedRequest(token => askAboutFinancialLife(token, trimmed, controller.signal), {
        replayOnUnauthorized: false, signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setTurns(current => [...current.slice(0, -1), { question: trimmed, answer: result.answer }]);
      setSuggestions(result.suggestedQuestions);
    } catch (error) {
      if (controller.signal.aborted) return;
      setTurns(current => current.slice(0, -1));
      setQuestion(trimmed);
      setQuestionError(aiErrorMessage(error, 'ask'));
    } finally {
      if (!controller.signal.aborted) {
        questionRequest.current = null;
        setAsking(false);
      }
    }
  }

  const title = [styles.title, { color: colors.text }];
  const body = [styles.body, { color: colors.text }];
  const muted = [styles.body, { color: colors.textMuted }];
  const insightColors: Record<string, string> = {
    INFO: colors.borderStrong, POSITIVE: colors.positive, WARNING: colors.warning, CRITICAL: colors.danger,
  };

  return (
    <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      <Text accessibilityRole="header" style={title}>Análise Inteligente</Text>
      <Text style={muted}>Entenda suas finanças e descubra de onde vêm suas dívidas.</Text>
      {needsNetwork ? (
        <Text accessibilityRole="alert" style={[body, { color: colors.warning }]}>
          {localOnly
            ? 'Sem internet: a Análise Inteligente precisa da rede para isto. Conecte-se para gerar a análise e fazer perguntas.'
            : 'A Análise Inteligente precisa de internet. Conecte-se para gerar a análise e fazer perguntas.'}
        </Text>
      ) : null}
      <View style={styles.month}>
        <Action label="‹" accessibilityLabel="Mês anterior" colors={colors} onPress={() => changeMonth(-1)} />
        <Text accessibilityLiveRegion="polite" style={[body, styles.monthLabel]}>{formatMonth(month)}</Text>
        <Action label="›" accessibilityLabel="Mês seguinte" colors={colors} onPress={() => changeMonth(1)} />
      </View>
      <Action label={analyzing ? 'Analisando…' : analysis ? 'Atualizar análise' : 'Gerar análise'}
        colors={colors} disabled={analyzing || needsNetwork} onPress={() => void analyze()} />
      {analysisError ? <Text accessibilityRole="alert" style={body}>{analysisError}</Text> : null}
      {analysis ? (
        <View style={styles.group}>
          <Text accessibilityLiveRegion="polite" style={body}>{analysis.overview}</Text>
          {([
            ['Seu mês', analysis.financeInsights],
            ['Suas dívidas', analysis.debtInsights],
          ] as const).map(([label, insights]) => (
            <View key={label} style={styles.group}>
              <Text accessibilityRole="header" style={title}>{label}</Text>
              {insights.map((insight, index) => (
                <View key={index} style={[styles.insight, { borderColor: insightColors[insight.severity.toUpperCase()] ?? colors.borderStrong }]}>
                  <Text style={title}>{insight.title}</Text>
                  <Text style={body}>{insight.description}</Text>
                </View>
              ))}
            </View>
          ))}
          <Text accessibilityRole="header" style={title}>Próximos passos</Text>
          {analysis.recommendations.map((item, index) => (
            <Text key={index} style={body}>{index + 1}. {item}</Text>
          ))}
          <Text style={muted}>{analysis.provider === 'mock' ? 'Análise demonstrativa' : 'Análise por IA'}</Text>
        </View>
      ) : null}
      <View style={[styles.questions, { borderColor: colors.border }]}>
        <Text accessibilityRole="header" style={title}>Pergunte aos seus dados</Text>
        <Text style={muted}>A conversa fica no app durante a sessão. Evite dados pessoais nas perguntas.</Text>
        {turns.map((turn, index) => (
          <View key={index} style={[styles.turn, { backgroundColor: colors.surfaceMuted }]}>
            <Text style={title}>Você</Text>
            <Text style={body}>{turn.question}</Text>
            {turn.answer ? <Text accessibilityLiveRegion="polite" style={body}>{turn.answer}</Text> : null}
          </View>
        ))}
        {asking ? <Text accessibilityLiveRegion="polite" style={muted}>Consultando seus dados…</Text> : null}
        {questionError ? <Text accessibilityRole="alert" style={body}>{questionError}</Text> : null}
        <View style={styles.suggestions}>
          {suggestions.map((suggestion, index) => (
            <Action key={index} label={suggestion} colors={colors} disabled={asking || needsNetwork} onPress={() => void ask(suggestion)} />
          ))}
        </View>
        <View style={styles.composer}>
          <TextInput
            accessibilityLabel="Pergunta sobre suas finanças"
            editable={!asking && !needsNetwork} maxLength={QUESTION_MAX_LENGTH}
            value={question} onChangeText={setQuestion}
            returnKeyType="send" submitBehavior="submit" onSubmitEditing={() => void ask(question)}
            placeholder="Digite sua pergunta" placeholderTextColor={colors.textMuted}
            style={[body, styles.input, { borderColor: colors.borderStrong }]}
          />
          <Action label="Perguntar" colors={colors}
            disabled={asking || needsNetwork || !isValidAiQuestion(question)} onPress={() => void ask(question)} />
        </View>
      </View>
    </View>
  );
}

function Action({ label, accessibilityLabel, colors, disabled = false, onPress }: {
  label: string;
  accessibilityLabel?: string;
  colors: typeof palette.light;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
      style={[styles.action, { backgroundColor: colors.primarySoft, opacity: disabled ? 0.55 : 1 }]}>
      <Text style={[styles.title, { color: colors.primary }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: radius.card, padding: 16, gap: 12 },
  title: { fontFamily: 'Inter_700Bold', fontSize: 15 },
  body: { fontFamily: 'Inter_400Regular', fontSize: 14, lineHeight: 21 },
  group: { gap: 8 },
  month: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  monthLabel: { flex: 1, textAlign: 'center' },
  action: { minHeight: 44, borderRadius: radius.control, paddingHorizontal: 12, paddingVertical: 8, justifyContent: 'center', alignItems: 'center' },
  insight: { borderLeftWidth: 3, paddingLeft: 10, gap: 3 },
  questions: { borderTopWidth: 1, paddingTop: 14, gap: 10 },
  turn: { padding: 12, borderRadius: radius.control, gap: 4 },
  suggestions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  composer: { flexDirection: 'row', alignItems: 'stretch', gap: 8 },
  input: { flex: 1, minWidth: 0, borderWidth: 1, borderRadius: radius.control, minHeight: 48, padding: 12 },
});
