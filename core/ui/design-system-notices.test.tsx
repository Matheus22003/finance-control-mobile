/// <reference types="node" />
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, type ReactElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root, type TestInstance } from 'test-renderer';

import { DISCREET_NOTICE_MS, NoticeProvider, useDiscreetNotice } from '@/components/DiscreetNotice';
import { NoticeDialog, useNoticeDialog } from '@/components/NoticeDialog';
import { SafeAreaProvider, ZERO_INSETS } from '@/core/ui/safe-area-test-double';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// Sem Alert nativo no dublê: qualquer uso de Alert.alert em código de produção quebraria aqui.
vi.mock('react-native', async () => {
  const React = await import('react');
  const host = (name: string) => (props: { children?: ReactNode; [key: string]: unknown }) =>
    React.createElement(name, props, props.children);
  return {
    Modal: host('Modal'),
    Pressable: host('Pressable'),
    StyleSheet: { create: (styles: Record<string, unknown>) => styles },
    Text: host('Text'),
    View: host('View'),
  };
});
vi.mock('@/components/useColorScheme', () => ({ useColorScheme: () => 'light' }));

// O dublê fiel do react-native-safe-area-context é registrado uma vez em vitest.setup.ts. Aqui cada
// teste monta o NoticeProvider sob o mesmo SafeAreaProvider que o app real tem no ExpoRoot.
const roots: Root[] = [];

/** Aparelho de teste: o app real sempre monta o NoticeProvider sob o SafeAreaProvider do ExpoRoot. */
function Device({ bottom = 0, children }: { bottom?: number; children: ReactNode }) {
  return (
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 360, height: 780 }, insets: { ...ZERO_INSETS, bottom } }}>
      {children}
    </SafeAreaProvider>
  );
}

function hostBottom(root: Root): number | undefined {
  const style = band(root)!.props.style as Array<Record<string, unknown>>;
  return Object.assign({}, ...style).bottom as number | undefined;
}

function getTextContent(instance: TestInstance): string {
  return instance.children.map(child => (typeof child === 'string' ? child : getTextContent(child))).join('');
}

function getAllText(root: Root): string {
  return root.container.queryAll(instance => instance.type === 'Text', { includeSelf: true }).map(getTextContent).join(' | ');
}

function pressable(root: Root, label: string): TestInstance | undefined {
  return root.container.queryAll(instance => instance.type === 'Pressable' && (instance.props.accessibilityLabel === label || getTextContent(instance) === label), { includeSelf: true })[0];
}

function band(root: Root): TestInstance | undefined {
  return root.container.queryAll(instance => instance.props.testID === 'aviso-discreto', { includeSelf: true })[0];
}

function render(element: ReactElement) {
  const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
  act(() => { root.render(element); });
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) act(() => { root.unmount(); });
  vi.useRealTimers();
});

function Probe({ onReady }: { onReady: (notice: ReturnType<typeof useDiscreetNotice>) => void }) {
  const notice = useDiscreetNotice();
  onReady(notice);
  return null;
}

describe('DiscreetNotice: aviso discreto, não bloqueante, do design system', () => {
  it('shows the band with title and message, is announced politely and is not a Modal (does not block the screen)', () => {
    let api: ReturnType<typeof useDiscreetNotice> | null = null;
    const root = render(<Device><NoticeProvider><Probe onReady={notice => { api = notice; }} /></NoticeProvider></Device>);
    expect(band(root)).toBeUndefined();

    act(() => { api!.show('Salvo no aparelho', 'Sem conexão com o servidor agora. O lançamento já aparece nas suas finanças e será enviado sozinho quando a conexão voltar.'); });

    const host = band(root);
    expect(host).toBeDefined();
    // Faixa flutuante: não é Modal (não trava a tela nem pede OK) e o host deixa o toque passar para o resto da tela.
    expect(host!.type).toBe('View');
    expect(root.container.queryAll(instance => instance.type === 'Modal', { includeSelf: true })).toHaveLength(0);
    expect(host!.props.pointerEvents).toBe('box-none');
    expect(getAllText(root)).toContain('Salvo no aparelho');
    expect(getAllText(root)).toContain('Sem conexão com o servidor agora. O lançamento já aparece nas suas finanças e será enviado sozinho quando a conexão voltar.');
    // Leitor de tela: anunciado em voz educada, sem roubar o foco.
    const polite = root.container.queryAll(instance => instance.props.accessibilityLiveRegion === 'polite' && getTextContent(instance).includes('Salvo no aparelho'), { includeSelf: true });
    expect(polite).toHaveLength(1);
    expect(polite[0]!.type).toBe('View');
    expect(polite[0]!.props.accessibilityRole).toBeUndefined();
    // Só um botão opcional de fechar; nada de "OK" obrigatório.
    expect(pressable(root, 'Fechar aviso')).toBeDefined();
    expect(getAllText(root)).not.toContain('Entendi');
    expect(getAllText(root)).not.toContain('OK');
  });

  it('goes away by itself after the configured time', () => {
    vi.useFakeTimers();
    let api: ReturnType<typeof useDiscreetNotice> | null = null;
    const root = render(<Device><NoticeProvider><Probe onReady={notice => { api = notice; }} /></NoticeProvider></Device>);
    act(() => { api!.show('Alteração guardada no aparelho', 'Sem conexão com o servidor agora.'); });
    expect(DISCREET_NOTICE_MS).toBe(6000);
    expect(band(root)).toBeDefined();

    // Ainda visível um milissegundo antes do prazo; some exatamente ao completar o tempo.
    act(() => { vi.advanceTimersByTime(DISCREET_NOTICE_MS - 1); });
    expect(band(root)).toBeDefined();
    act(() => { vi.advanceTimersByTime(1); });
    expect(band(root)).toBeUndefined();
    expect(getAllText(root)).not.toContain('Alteração guardada no aparelho');
  });

  it('can be dismissed by the Fechar button before the time runs out', () => {
    vi.useFakeTimers();
    let api: ReturnType<typeof useDiscreetNotice> | null = null;
    const root = render(<Device><NoticeProvider><Probe onReady={notice => { api = notice; }} /></NoticeProvider></Device>);
    act(() => { api!.show('Salvo no aparelho', 'Mensagem.'); });
    const close = pressable(root, 'Fechar aviso')!;
    expect(close.props.accessibilityRole).toBe('button');
    act(() => { close.props.onPress?.(); });
    expect(band(root)).toBeUndefined();
  });

  it('restarts the countdown when a new notice replaces the one on screen', () => {
    vi.useFakeTimers();
    let api: ReturnType<typeof useDiscreetNotice> | null = null;
    const root = render(<Device><NoticeProvider><Probe onReady={notice => { api = notice; }} /></NoticeProvider></Device>);
    act(() => { api!.show('Salvo no aparelho', 'Primeira mensagem.'); });
    act(() => { vi.advanceTimersByTime(4000); });
    // Segunda mensagem antes de a primeira sumir: a contagem recomeça do zero para ela.
    act(() => { api!.show('Alteração guardada no aparelho', 'Segunda mensagem.'); });
    expect(getAllText(root)).toContain('Segunda mensagem.');
    expect(getAllText(root)).not.toContain('Primeira mensagem.');
    act(() => { vi.advanceTimersByTime(4000); });
    expect(band(root)).toBeDefined();
    act(() => { vi.advanceTimersByTime(DISCREET_NOTICE_MS - 4000); });
    expect(band(root)).toBeUndefined();
  });

  it('keeps the same provider across a route change: the notice stays while only the child route changes', () => {
    vi.useFakeTimers();
    let api: ReturnType<typeof useDiscreetNotice> | null = null;
    const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
    roots.push(root);
    const tree = (name: string) => (
      <Device>
        <NoticeProvider>
          <Probe key={name} onReady={notice => { api = notice; }} />
        </NoticeProvider>
      </Device>
    );
    act(() => { root.render(tree('create')); });
    act(() => { api!.show('Salvo no aparelho', 'Sem conexão com o servidor agora.'); });
    // router.replace('/finances'): o filho muda, o provider (layout raiz) fica e o aviso sobrevive.
    act(() => { root.render(tree('finances')); });
    expect(band(root)).toBeDefined();
    expect(getAllText(root)).toContain('Salvo no aparelho');
    act(() => { vi.advanceTimersByTime(DISCREET_NOTICE_MS); });
    expect(band(root)).toBeUndefined();
  });

  it('keeps bottom at 132 when the bottom safe area inset is 0', () => {
    let api: ReturnType<typeof useDiscreetNotice> | null = null;
    const root = render(<Device bottom={0}><NoticeProvider><Probe onReady={notice => { api = notice; }} /></NoticeProvider></Device>);
    act(() => { api!.show('Salvo no aparelho', 'Mensagem.'); });

    const host = band(root)!;
    expect(hostBottom(root)).toBe(132);
    // Continua flutuando fora do fluxo do layout, sem empurrar o conteúdo.
    const style = Object.assign({}, ...(host.props.style as Array<Record<string, unknown>>));
    expect(style.position).toBe('absolute');
    expect(style.left).toBe(16);
    expect(style.right).toBe(16);
    expect(host.props.pointerEvents).toBe('box-none');
  });

  it('adds the bottom safe area inset to the 132 base (166 with inset 34)', () => {
    let api: ReturnType<typeof useDiscreetNotice> | null = null;
    const root = render(<Device bottom={34}><NoticeProvider><Probe onReady={notice => { api = notice; }} /></NoticeProvider></Device>);
    act(() => { api!.show('Salvo no aparelho', 'Mensagem.'); });

    expect(hostBottom(root)).toBe(166);
  });

  it('follows the inset when the device reports another bottom safe area value', () => {
    let api: ReturnType<typeof useDiscreetNotice> | null = null;
    const tree = (bottom: number) => (
      <Device bottom={bottom}><NoticeProvider><Probe onReady={notice => { api = notice; }} /></NoticeProvider></Device>
    );
    const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
    roots.push(root);
    act(() => { root.render(tree(0)); });
    act(() => { api!.show('Salvo no aparelho', 'Mensagem.'); });
    expect(hostBottom(root)).toBe(132);
    act(() => { root.render(tree(24)); });
    expect(hostBottom(root)).toBe(156);
  });

  it('fails loudly without a SafeAreaProvider instead of silently falling back to a guessed inset', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(() => render(<NoticeProvider><Probe onReady={() => undefined} /></NoticeProvider>)).toThrow(/No safe area value available/);
    } finally {
      consoleError.mockRestore();
    }
  });
});

function DialogProbe({ onReady }: { onReady: (api: ReturnType<typeof useNoticeDialog>) => void }) {
  const [notice, show, close] = useNoticeDialog();
  onReady([notice, show, close]);
  return <NoticeDialog notice={notice} onClose={close} />;
}

describe('NoticeDialog: cartão de aviso do design system para erros, validações e bloqueios', () => {
  it('renders nothing until opened, then shows title, message and a single Entendi button inside a modal card with alert role', () => {
    let api: ReturnType<typeof useNoticeDialog> | null = null;
    const root = render(<DialogProbe onReady={value => { api = value; }} />);
    expect(root.container.queryAll(instance => instance.type === 'Modal' && instance.props.visible === true, { includeSelf: true })).toHaveLength(0);

    act(() => { api![1]('Revise a data', 'Informe uma data válida no formato dd/mm/aaaa.'); });
    const modal = root.container.queryAll(instance => instance.type === 'Modal' && instance.props.visible === true, { includeSelf: true });
    expect(modal).toHaveLength(1);
    expect(modal[0]!.props.transparent).toBe(true);
    expect(modal[0]!.props.onRequestClose).toBeTypeOf('function');
    const card = root.container.queryAll(instance => instance.props.accessibilityRole === 'alert' && instance.props.accessibilityViewIsModal === true, { includeSelf: true });
    expect(card).toHaveLength(1);
    expect(card[0]!.props.importantForAccessibility).toBe('yes');
    expect(getTextContent(card[0]!)).toBe('!Revise a dataInforme uma data válida no formato dd/mm/aaaa.Entendi');
    // Um único botão, com rótulo e papel de botão.
    const buttons = root.container.queryAll(instance => instance.type === 'Pressable' && instance.props.accessibilityRole === 'button', { includeSelf: true });
    expect(buttons).toHaveLength(1);
    expect(buttons[0]!.props.accessibilityLabel).toBe('Entendi');

    act(() => { buttons[0]!.props.onPress?.(); });
    expect(root.container.queryAll(instance => instance.type === 'Modal' && instance.props.visible === true, { includeSelf: true })).toHaveLength(0);
  });

  it('closes on close() and shows the neutral icon for info notices', () => {
    let api: ReturnType<typeof useNoticeDialog> | null = null;
    const root = render(<DialogProbe onReady={value => { api = value; }} />);
    act(() => { api![1]('Meta concluída', 'Esta meta não precisa de novo aporte.', 'info'); });
    const card = () => root.container.queryAll(instance => instance.props.accessibilityRole === 'alert', { includeSelf: true })[0]!;
    expect(getTextContent(card())).toBe('iMeta concluídaEsta meta não precisa de novo aporte.Entendi');
    act(() => { api![2](); });
    expect(root.container.queryAll(instance => instance.type === 'Modal' && instance.props.visible === true, { includeSelf: true })).toHaveLength(0);
  });
});

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git' || name === '.expo' || name === 'dist') continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx|js|jsx)$/.test(name) && !/\.test\.(ts|tsx|js|jsx)$/.test(name)) out.push(full);
  }
  return out;
}

describe('zero diálogo nativo do sistema no código de produção', () => {
  const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
  const sources = ['app', 'components', 'core'].flatMap(dir => walk(join(repoRoot, dir)));

  it('scans the real production sources (sanity: the files exist and the scan is not empty)', () => {
    expect(sources.length).toBeGreaterThan(60);
    const rel = sources.map(file => relative(repoRoot, file).split(sep).join('/'));
    // As telas do app estão todas dentro da varredura.
    expect(rel).toEqual(expect.arrayContaining([
      'app/(tabs)/finances.tsx', 'app/(tabs)/index.tsx', 'app/(tabs)/friends.tsx', 'app/(tabs)/debts.tsx', 'app/(tabs)/reports.tsx',
      'app/create.tsx', 'app/transaction-edit.tsx', 'app/debt-create.tsx', 'app/debt/[id].tsx', 'app/group/[id].tsx', 'app/settlement.tsx',
    ]));
    expect(rel.some(file => file.endsWith('.test.tsx'))).toBe(false);
  });

  it('has zero Alert.alert, native Alert import, ToastAndroid, window.alert or Alert.prompt in production code', () => {
    const offenders: string[] = [];
    const patterns: Array<[string, RegExp]> = [
      ['Alert.alert', /\bAlert\s*\.\s*alert\s*\(/],
      ['native Alert identifier', /\bAlert\b/],
      ['ToastAndroid', /\bToastAndroid\b/],
      ['window.alert', /\bwindow\s*\.\s*alert\s*\(/],
      ['Alert.prompt', /\bAlert\s*\.\s*prompt\s*\(/],
    ];
    for (const file of sources) {
      const text = readFileSync(file, 'utf8');
      for (const [label, re] of patterns) {
        if (re.test(text)) offenders.push(`${relative(repoRoot, file).split(sep).join('/')}: ${label}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
