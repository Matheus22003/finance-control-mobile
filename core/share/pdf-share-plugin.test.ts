// Prova, sem aparelho, que o plugin plugins/with-pdf-share.js registra o Finance Control como
// destino de compartilhamento de PDF no Android e só para PDF.
//
// Roda os mods de manifesto e strings que o Expo executaria no prebuild sobre um manifesto no
// mesmo formato do AndroidManifest.xml gerado (application > activity .MainActivity) e confere o
// resultado com a regra de correspondência de intent-filter do Android:
// - um filtro só casa com um intent implícito se tiver a ação, o tipo MIME compatível e a
//   categoria DEFAULT (é o que queryIntentActivities exige);
// - filtro sem <data> casa com qualquer tipo MIME (por isso um filtro SEND sem mimeType é ruim).
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const plugin = require('../../plugins/with-pdf-share.js') as {
  (config: Record<string, unknown>): Record<string, unknown>;
  GENERATED_TAG: string;
  PDF_MIME: string;
  SHARE_INTO_SCHEME_RESOURCE: string;
  pdfShareIntentFilter: () => Record<string, unknown>;
};

// O config-plugins guarda os atributos com o prefixo curto "android:" (não a URI do namespace).
const ANDROID = 'android';
const ACTION_SEND = 'android.intent.action.SEND';
const ACTION_SEND_MULTIPLE = 'android.intent.action.SEND_MULTIPLE';
const CATEGORY_DEFAULT = 'android.intent.category.DEFAULT';

type XmlFilter = {
  $?: Record<string, string>;
  action?: Array<{ $: Record<string, string> }>;
  category?: Array<{ $: Record<string, string> }>;
  data?: Array<{ $: Record<string, string> }>;
};

type ManifestActivity = {
  $: Record<string, string>;
  'intent-filter'?: XmlFilter[];
};

function androidName(node: { $: Record<string, string> }) {
  return node.$[`${ANDROID}:name`];
}

/** Manifesto no formato JSON do @expo/config-plugins, espelhando o gerado pelo prebuild. */
function baseManifest(): { manifest: { application: Array<{ activity: ManifestActivity[] }> } } {
  return {
    manifest: {
      application: [{
        activity: [{
          $: { [`${ANDROID}:name`]: '.MainActivity', [`${ANDROID}:exported`]: 'true' },
          'intent-filter': [
            {
              action: [{ $: { [`${ANDROID}:name`]: 'android.intent.action.MAIN' } }],
              category: [{ $: { [`${ANDROID}:name`]: 'android.intent.category.LAUNCHER' } }],
            },
            {
              action: [{ $: { [`${ANDROID}:name`]: 'android.intent.action.VIEW' } }],
              category: [
                { $: { [`${ANDROID}:name`]: CATEGORY_DEFAULT } },
                { $: { [`${ANDROID}:name`]: 'android.intent.category.BROWSABLE' } },
              ],
              data: [{ $: { [`${ANDROID}:scheme`]: 'financecontrolmobile' } }],
            },
          ],
        }],
      }],
    },
  };
}

type ModConfig = Record<string, unknown> & { modResults?: unknown };

function configFor(modResults: unknown, overrides: Record<string, unknown> = {}) {
  return {
    name: 'Finance Control',
    slug: 'finance-control-mobile',
    scheme: 'financecontrolmobile',
    android: { package: 'com.matheus22003.financecontrol' },
    mods: {},
    modResults,
    ...overrides,
  };
}

async function runMod(config: Record<string, unknown>, mod: 'manifest' | 'strings') {
  const mods = config.mods as Record<string, Record<string, (arg: ModConfig) => Promise<ModConfig>>>;
  expect(typeof mods?.android?.[mod]).toBe('function');
  const result = await mods.android[mod]({
    ...config,
    modRequest: { nextMod: (current: ModConfig) => current, platform: 'android', modName: mod, projectRoot: repoRoot },
  });
  return result.modResults;
}

// ---- Regra de correspondência do Android (o suficiente para ACTION_SEND implícito) ----

function mimeMatches(filterType: string, intentType: string) {
  const [filterMain, filterSub] = filterType.split('/');
  const [intentMain, intentSub] = intentType.split('/');
  if (filterMain === '*' && filterSub === '*') return true;
  if (filterMain !== intentMain) return false;
  return filterSub === '*' || filterSub === intentSub;
}

function filterMatches(filter: XmlFilter, action: string, mimeType: string) {
  const actions = (filter.action ?? []).map(androidName);
  if (!actions.includes(action)) return false;
  const categories = (filter.category ?? []).map(androidName);
  if (!categories.includes(CATEGORY_DEFAULT)) return false;
  const data = filter.data ?? [];
  if (data.length === 0) return true; // sem <data>, casa com qualquer tipo
  return data.some(entry => {
    const type = entry.$[`${ANDROID}:mimeType`];
    return typeof type === 'string' && mimeMatches(type, mimeType);
  });
}

/** Simula `adb shell cmd package query-activities -a <action> -t <mime>` para este app. */
function resolvesActivity(manifest: ReturnType<typeof baseManifest>, action: string, mimeType: string) {
  const activity = manifest.manifest.application[0].activity[0];
  return (activity['intent-filter'] ?? []).some(filter => filterMatches(filter, action, mimeType));
}

async function applyPlugin(config: Record<string, unknown> = configFor(baseManifest())) {
  const out = plugin(config);
  const manifest = await runMod(out, 'manifest');
  return { config: out, manifest: manifest as ReturnType<typeof baseManifest> };
}

describe('configuração do app para compartilhar PDF no Android', () => {
  it('app.json liga o plugin próprio e deixa o expo-sharing sem configuração android (sem filtros extras)', () => {
    const appJson = JSON.parse(readFileSync(`${repoRoot}app.json`, 'utf8')) as { expo: { scheme: string; plugins: unknown[] } };
    expect(appJson.expo.scheme).toBe('financecontrolmobile');
    expect(appJson.expo.plugins).toContain('./plugins/with-pdf-share');
    // "expo-sharing" como texto simples não adiciona mods (o plugin oficial sem props fica inativo);
    // com { android: { enabled: true } } ele declararia um SEND_MULTIPLE vazio, que não queremos.
    expect(appJson.expo.plugins).toContain('expo-sharing');
    const sharingConfig = appJson.expo.plugins.find(entry => Array.isArray(entry) && entry[0] === 'expo-sharing') as [string, { android?: { enabled?: boolean } }] | undefined;
    expect(sharingConfig?.[1]?.android?.enabled ?? false).toBe(false);
  });

  it('registra na MainActivity um filtro ACTION_SEND + DEFAULT + application/pdf', async () => {
    const { manifest } = await applyPlugin();
    const activity = manifest.manifest.application[0].activity[0];
    const filters = activity['intent-filter'] ?? [];
    const sendFilters = filters.filter(filter => (filter.action ?? []).some(a => androidName(a) === ACTION_SEND));
    expect(sendFilters).toHaveLength(1);
    const [send] = sendFilters;
    expect((send.action ?? []).map(androidName)).toEqual([ACTION_SEND]);
    expect((send.category ?? []).map(androidName)).toEqual([CATEGORY_DEFAULT]);
    expect((send.data ?? []).map(d => d.$[`${ANDROID}:mimeType`])).toEqual(['application/pdf']);
    expect(plugin.PDF_MIME).toBe('application/pdf');
  });

  it('P1(a): o app responde a ACTION_SEND de application/pdf', async () => {
    const { manifest } = await applyPlugin();
    expect(resolvesActivity(manifest, ACTION_SEND, 'application/pdf')).toBe(true);
  });

  it('P1(b): o app NÃO responde a imagem, texto ou outros tipos, e não declara SEND_MULTIPLE', async () => {
    const { manifest } = await applyPlugin();
    for (const other of ['image/png', 'image/jpeg', 'text/plain', 'application/zip', 'application/octet-stream', 'text/html']) {
      expect(resolvesActivity(manifest, ACTION_SEND, other)).toBe(false);
    }
    expect(resolvesActivity(manifest, ACTION_SEND_MULTIPLE, 'application/pdf')).toBe(false);
    const activity = manifest.manifest.application[0].activity[0];
    const filters = activity['intent-filter'] ?? [];
    expect(filters.some(filter => (filter.action ?? []).some(a => androidName(a) === ACTION_SEND_MULTIPLE))).toBe(false);
  });

  it('não deixa nenhum filtro SEND com */* ou curinga na atividade', async () => {
    const { manifest } = await applyPlugin();
    const activity = manifest.manifest.application[0].activity[0];
    for (const filter of activity['intent-filter'] ?? []) {
      if (!(filter.action ?? []).some(a => androidName(a) === ACTION_SEND)) continue;
      for (const entry of filter.data ?? []) {
        expect(entry.$[`${ANDROID}:mimeType`]).not.toMatch(/\*/);
      }
    }
  });

  it('preserva os filtros que já existiam (MAIN/LAUNCHER e o deep link do app)', () => {
    return applyPlugin().then(({ manifest }) => {
      const activity = manifest.manifest.application[0].activity[0];
      const filters = activity['intent-filter'] ?? [];
      expect(filters).toHaveLength(3);
      expect(filters.some(filter => (filter.action ?? []).some(a => androidName(a) === 'android.intent.action.MAIN'))).toBe(true);
      const view = filters.find(filter => (filter.action ?? []).some(a => androidName(a) === 'android.intent.action.VIEW'));
      expect(view?.data?.map(d => d.$[`${ANDROID}:scheme`])).toEqual(['financecontrolmobile']);
      expect(view?.category?.map(androidName)).toEqual([CATEGORY_DEFAULT, 'android.intent.category.BROWSABLE']);
    });
  });

  it('é idempotente: o plugin roda uma vez só e aplicar o mod de novo não duplica o filtro', async () => {
    const first = await applyPlugin();
    // createRunOncePlugin: segunda chamada na mesma configuração devolve tudo como está.
    expect(plugin(first.config)).toBe(first.config);
    expect(first.config.mods).toBeDefined();
    // Mesmo que o mod de manifesto rode duas vezes sobre o mesmo resultado, o filtro é um só.
    const twice = await runMod({ ...first.config, modResults: first.manifest }, 'manifest') as ReturnType<typeof baseManifest>;
    const activity = twice.manifest.application[0].activity[0];
    expect(activity['intent-filter'] ?? []).toHaveLength(3);
    expect((activity['intent-filter'] ?? []).filter(filter => (filter.action ?? []).some(a => androidName(a) === ACTION_SEND))).toHaveLength(1);
  });

  it('falha de forma explícita se o app não tem MainActivity', async () => {
    const empty = { manifest: { application: [{ activity: [] as ManifestActivity[] }] } };
    const out = plugin(configFor(empty));
    await expect(runMod(out, 'manifest')).rejects.toThrow(/MainActivity/);
  });

  it('grava share_into_scheme com o scheme do app, não traduzível, preservando as strings existentes', async () => {
    const strings = {
      resources: {
        string: [
          { $: { name: 'app_name' }, _: 'Finance Control' },
          { $: { name: 'expo_system_ui_user_interface_style' }, _: 'automatic' },
        ],
      },
    };
    const out = plugin(configFor(strings));
    const result = await runMod(out, 'strings') as { resources: { string: Array<{ $: Record<string, string>; _: string }> } };
    const items = result.resources.string;
    expect(items.map(item => item.$.name)).toEqual(['app_name', 'expo_system_ui_user_interface_style', 'share_into_scheme']);
    expect(items[2]).toEqual({ $: { name: 'share_into_scheme', translatable: 'false' }, _: 'financecontrolmobile' });
    expect(plugin.SHARE_INTO_SCHEME_RESOURCE).toBe('share_into_scheme');
    // Rodar o mod de novo substitui o mesmo item, sem duplicar.
    const again = await runMod({ ...out, modResults: result }, 'strings') as typeof result;
    expect(again.resources.string.filter(item => item.$.name === 'share_into_scheme')).toHaveLength(1);
  });

  it('usa android.package como último recurso quando não há scheme', async () => {
    const out = plugin(configFor({ resources: {} }, { scheme: undefined }));
    const result = await runMod(out, 'strings') as { resources: { string: Array<{ $: Record<string, string>; _: string }> } };
    expect(result.resources.string.find(item => item.$.name === 'share_into_scheme')?._).toBe('com.matheus22003.financecontrol');
  });
});
