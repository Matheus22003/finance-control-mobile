import { act, type ReactElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { Text, View } from 'react-native';

import { Screen } from '@/components/Screen';
import { SafeAreaProvider, TEST_FRAME, ZERO_INSETS } from '@/core/ui/safe-area-test-double';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const testState = vi.hoisted(() => ({ os: 'android' as 'android' | 'ios' }));

/** Teclado dublado: os listeners ficam aqui e o teste dispara keyboardDidShow/Hide à vontade. */
const keyboardDouble = vi.hoisted(() => {
  const listeners: Record<string, Array<() => void>> = {};
  return {
    listeners,
    addListener: (event: string, handler: () => void) => {
      (listeners[event] ??= []).push(handler);
      return { remove: () => { listeners[event] = (listeners[event] ?? []).filter(h => h !== handler); } };
    },
    emit: (event: string) => { for (const handler of [...(listeners[event] ?? [])]) handler(); },
    reset: () => { for (const key of Object.keys(listeners)) delete listeners[key]; },
  };
});

// Mesmos hosts leves dos outros testes de tela: o react-native de verdade depende do código nativo.
vi.mock('react-native', async () => {
  const React = await import('react');
  const host = (name: string) => (props: { children?: ReactNode; [key: string]: unknown }) =>
    React.createElement(name, props, props.children);

  return {
    Keyboard: { addListener: keyboardDouble.addListener },
    KeyboardAvoidingView: host('KeyboardAvoidingView'),
    Platform: { get OS() { return testState.os; } },
    ScrollView: host('ScrollView'),
    StyleSheet: { create: (styles: Record<string, unknown>) => styles },
    Text: host('Text'),
    View: host('View'),
  };
});

// O dublê registrado em vitest.setup.ts não tem SafeAreaView; aqui ele vira host e os insets seguem do dublê fiel.
vi.mock('react-native-safe-area-context', async () => {
  const React = await import('react');
  const double = await vi.importActual<typeof import('@/core/ui/safe-area-test-double')>('@/core/ui/safe-area-test-double');
  return {
    ...double.safeAreaTestDouble(),
    SafeAreaView: ({ children, ...props }: { children?: ReactNode; [key: string]: unknown }) =>
      React.createElement('SafeAreaView', props, children),
  };
});

vi.mock('@/components/useColorScheme', () => ({ useColorScheme: () => 'light' }));

const roots: Root[] = [];

async function render(element: ReactElement, insets = ZERO_INSETS): Promise<Root> {
  const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
  // O app real monta o Screen sob o SafeAreaProvider do ExpoRoot; este é o mesmo contrato.
  await act(async () => {
    root.render(
      <SafeAreaProvider initialMetrics={{ frame: TEST_FRAME, insets }}>{element}</SafeAreaProvider>,
    );
  });
  roots.push(root);
  return root;
}

function byType(root: Root, type: string): TestInstance[] {
  return root.container.queryAll(instance => instance.type === type, { includeSelf: true });
}

function isDescendantOf(instance: TestInstance | null, ancestor: TestInstance): boolean {
  for (let current = instance; current; current = current.parent) {
    if (current === ancestor) return true;
  }
  return false;
}

/** O estilo do rodapé vem em array (estilo base + inset); aqui achata-se para comparar valores. */
function footerStyle(root: Root): Record<string, unknown> {
  const kav = byType(root, 'KeyboardAvoidingView')[0]!;
  const footer = kav.children.filter((child): child is TestInstance => typeof child !== 'string')[1]!;
  const style = footer.props.style as Record<string, unknown> | Record<string, unknown>[];
  return Object.assign({}, ...(Array.isArray(style) ? style : [style]));
}

describe('Screen: rodapé fixo acima do teclado (UX-001)', () => {
  afterEach(async () => {
    testState.os = 'android';
    for (const root of roots.splice(0)) {
      await act(async () => {
        root.unmount();
      });
    }
  });

  it('sem avoidKeyboard nem footer continua igual: conteúdo direto no ScrollView e sem reação ao teclado', async () => {
    const root = await render(<Screen><Text>conteudo</Text></Screen>);

    const kav = byType(root, 'KeyboardAvoidingView')[0]!;
    expect(kav.props.behavior).toBeUndefined();
    expect(kav.props.style).toEqual({ flex: 1 });
    const scroll = byType(root, 'ScrollView')[0]!;
    expect(kav.children).toEqual([scroll]);
    expect(byType(root, 'ScrollView')).toHaveLength(1);
    expect(scroll.props.keyboardShouldPersistTaps).toBe('handled');
    expect(scroll.props.keyboardDismissMode).toBe('none');
    expect(scroll.props.contentContainerStyle).toEqual({ flexGrow: 1 });
    // Nenhum rodapé extra: o KeyboardAvoidingView tem só o ScrollView, e a única View é o conteúdo dentro dele.
    const kavChildren = kav.children.filter((child): child is TestInstance => typeof child !== 'string');
    expect(kavChildren).toEqual([scroll]);
    const views = byType(root, 'View');
    expect(views).toHaveLength(1);
    expect(views[0]!.props.style).toEqual({ flexGrow: 1, padding: 20, gap: 16 });
    expect(isDescendantOf(views[0]!, scroll)).toBe(true);
    expect(views[0]!.children).toHaveLength(1);
    expect((views[0]!.children[0] as TestInstance).type).toBe('Text');
  });

  it('com avoidKeyboard o KeyboardAvoidingView encolhe no Android e o footer fica fora do ScrollView, logo abaixo dele', async () => {
    const root = await render(
      <Screen avoidKeyboard keyboardShouldPersistTaps="always" footer={<View testID="salvar" />}>
        <View testID="formulario" />
      </Screen>,
    );

    const kav = byType(root, 'KeyboardAvoidingView')[0]!;
    expect(kav.props.behavior).toBe('height');
    expect(kav.props.style).toEqual({ flex: 1 });
    const scroll = byType(root, 'ScrollView')[0]!;
    expect(scroll.props.keyboardShouldPersistTaps).toBe('always');
    // O ScrollView tem flexGrow/flexShrink (baseVertical do RN 0.88): cede a altura ao rodapé e rola o resto.
    expect(scroll.props.style).toBeUndefined();

    const children = kav.children.filter((child): child is TestInstance => typeof child !== 'string');
    expect(children).toHaveLength(2);
    expect(children[0]).toBe(scroll);
    const footer = children[1]!;
    expect(footer.type).toBe('View');
    // No Android o rodapé tem piso próprio de 48 dp mesmo sem inset (modo gestual): 12 + 48.
    // É o item 16 — em gestual o sistema não entrega inset de baixo nenhum.
    expect(footerStyle(root)).toEqual({ paddingHorizontal: 20, paddingTop: 12, paddingBottom: 60 });

    // O botão vive só no rodapé, irmão do ScrollView: não é alcançado pelo conteúdo que rola.
    const salvar = byType(root, 'View').find(view => view.props.testID === 'salvar')!;
    expect(isDescendantOf(salvar, footer)).toBe(true);
    expect(isDescendantOf(salvar, scroll)).toBe(false);
    expect(scroll.queryAll(instance => instance.props.testID === 'salvar', { includeSelf: true })).toHaveLength(0);
    // E o formulário segue dentro da área que rola.
    const formulario = byType(root, 'View').find(view => view.props.testID === 'formulario')!;
    expect(isDescendantOf(formulario, scroll)).toBe(true);
    expect(isDescendantOf(formulario, footer)).toBe(false);
  });

  it('no iOS com avoidKeyboard o comportamento é padding (o rodapé sobe junto)', async () => {
    testState.os = 'ios';
    const root = await render(<Screen avoidKeyboard footer={<View testID="salvar" />}><View /></Screen>);

    expect(byType(root, 'KeyboardAvoidingView')[0]!.props.behavior).toBe('padding');
  });

  it('mantém refreshControl e keyboardDismissMode repassados ao ScrollView', async () => {
    const refresh = <View testID="refresh" />;
    const root = await render(
      <Screen avoidKeyboard keyboardDismissMode="on-drag" refreshControl={refresh}>
        <View />
      </Screen>,
    );

    const scroll = byType(root, 'ScrollView')[0]!;
    expect(scroll.props.refreshControl).toBe(refresh);
    expect(scroll.props.keyboardDismissMode).toBe('on-drag');
  });
});

// O pacote real dá os inset em dp, não em píxeis: os 126 px do M30 (densidade 2,625) são 48 dp.
describe('Screen: rodapé soma o inset de baixo (item 16)', () => {
  afterEach(async () => {
    keyboardDouble.reset();
    for (const root of roots.splice(0)) {
      await act(async () => {
        root.unmount();
      });
    }
  });

  it('em modo de 3 botões (inset de baixo 48 dp = 126 px no M30) o rodapé ganha os 48 dp por cima dos 12 fixos', async () => {
    const root = await render(
      <Screen avoidKeyboard footer={<View testID="salvar" />}><View /></Screen>,
      { ...ZERO_INSETS, bottom: 48 },
    );

    expect(footerStyle(root)).toEqual({ paddingHorizontal: 20, paddingTop: 12, paddingBottom: 60 });
  });

  it('em modo gestual o sistema entrega inset 0 dp e mesmo assim o rodapé sobe: piso de 48 dp', async () => {
    const root = await render(
      <Screen avoidKeyboard footer={<View testID="salvar" />}><View /></Screen>,
      ZERO_INSETS,
    );

    expect(footerStyle(root)).toEqual({ paddingHorizontal: 20, paddingTop: 12, paddingBottom: 60 });
  });

  it('em modo gestual com inset pequeno (2 dp) manda o piso de 48 dp, nao o inset', async () => {
    const root = await render(
      <Screen avoidKeyboard footer={<View testID="salvar" />}><View /></Screen>,
      { ...ZERO_INSETS, bottom: 2 },
    );

    expect(footerStyle(root)).toEqual({ paddingHorizontal: 20, paddingTop: 12, paddingBottom: 60 });
  });

  it('com o teclado aberto o piso desliga: quem manda e o teclado, sem folga a dobrar', async () => {
    const root = await render(
      <Screen avoidKeyboard footer={<View testID="salvar" />}><View /></Screen>,
      ZERO_INSETS,
    );
    expect(footerStyle(root).paddingBottom).toBe(60);

    await act(async () => {
      keyboardDouble.emit('keyboardDidShow');
    });
    expect(footerStyle(root)).toEqual({ paddingHorizontal: 20, paddingTop: 12, paddingBottom: 12 });

    await act(async () => {
      keyboardDouble.emit('keyboardDidHide');
    });
    expect(footerStyle(root)).toEqual({ paddingHorizontal: 20, paddingTop: 12, paddingBottom: 60 });
  });

  it('com o teclado aberto mas inset cheio de 3 botoes, o inset continua a contar', async () => {
    const root = await render(
      <Screen avoidKeyboard footer={<View testID="salvar" />}><View /></Screen>,
      { ...ZERO_INSETS, bottom: 48 },
    );

    await act(async () => {
      keyboardDouble.emit('keyboardDidShow');
    });
    // Sem piso (teclado aberto), mas o inset que o sistema dá não se deita fora.
    expect(footerStyle(root)).toEqual({ paddingHorizontal: 20, paddingTop: 12, paddingBottom: 60 });
  });

  it('tela sem rodapé não ganha espaço no fundo, mesmo com inset de baixo 48 dp', async () => {
    const root = await render(<Screen><Text>conteudo</Text></Screen>, { ...ZERO_INSETS, bottom: 48 });

    // Só a View de conteúdo dentro do ScrollView: nenhum rodapé, nenhum padding extra.
    const views = byType(root, 'View');
    expect(views).toHaveLength(1);
    expect(views[0]!.props.style).toEqual({ flexGrow: 1, padding: 20, gap: 16 });
    const kav = byType(root, 'KeyboardAvoidingView')[0]!;
    expect(kav.children.filter((child): child is TestInstance => typeof child !== 'string')).toHaveLength(1);
  });

  it('no iOS o piso do Android não se aplica: com inset 0 o rodapé fica nos 12 dp', async () => {
    testState.os = 'ios';
    const root = await render(<Screen avoidKeyboard footer={<View testID="salvar" />}><View /></Screen>, ZERO_INSETS);

    expect(footerStyle(root)).toEqual({ paddingHorizontal: 20, paddingTop: 12, paddingBottom: 12 });
  });
});
