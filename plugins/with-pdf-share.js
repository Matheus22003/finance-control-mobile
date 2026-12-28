// Plugin de configuração do Expo para o compartilhamento de PDF no Android.
//
// O que ele faz no prebuild:
// 1. Acrescenta à MainActivity um único intent-filter ACTION_SEND + category.DEFAULT +
//    mimeType application/pdf. Não usa "*/*", não declara SEND_MULTIPLE (a importação aceita um
//    PDF por vez; múltiplos ficam registrados como dívida) e não mexe nos filtros existentes.
// 2. Grava a string `share_into_scheme` com o scheme do app. O expo-sharing já traz o listener
//    nativo que lê essa string: ao abrir pelo compartilhamento ele guarda o Intent recebido e
//    troca a ação da abertura para uma URL do próprio app (scheme://expo-sharing), que o
//    expo-router entrega à rota de importação. No app já aberto, o listener emite o evento
//    'url' do Linking com essa mesma URL.
//
// O plugin é idempotente: rodar duas vezes na mesma configuração não duplica o filtro.
const { AndroidConfig, createRunOncePlugin, withAndroidManifest, withStringsXml } = require('expo/config-plugins');

const GENERATED_TAG = 'finance-control-pdf-share';
const PDF_MIME = 'application/pdf';
const SHARE_INTO_SCHEME_RESOURCE = 'share_into_scheme';

function pdfShareIntentFilter() {
  return {
    $: { [GENERATED_TAG]: 'true' },
    action: [{ $: { 'android:name': 'android.intent.action.SEND' } }],
    category: [{ $: { 'android:name': 'android.intent.category.DEFAULT' } }],
    data: [{ $: { 'android:mimeType': PDF_MIME } }],
  };
}

function withPdfShareManifest(config) {
  return withAndroidManifest(config, modConfig => {
    const activity = AndroidConfig.Manifest.getMainActivityOrThrow(modConfig.modResults);
    const existing = Array.isArray(activity['intent-filter']) ? activity['intent-filter'] : [];
    const kept = existing.filter(filter => filter?.$?.[GENERATED_TAG] !== 'true');
    activity['intent-filter'] = [...kept, pdfShareIntentFilter()];
    return modConfig;
  });
}

function withPdfShareStrings(config) {
  const scheme = config.scheme ?? config.android?.package;
  if (typeof scheme !== 'string' || !scheme) {
    throw new Error('with-pdf-share: app.json precisa de "scheme" ou "android.package".');
  }
  return withStringsXml(config, modConfig => {
    const item = AndroidConfig.Resources.buildResourceItem({
      name: SHARE_INTO_SCHEME_RESOURCE,
      value: scheme,
      translatable: false,
    });
    modConfig.modResults = AndroidConfig.Strings.setStringItem([item], modConfig.modResults);
    return modConfig;
  });
}

function withPdfShare(config) {
  return withPdfShareStrings(withPdfShareManifest(config));
}

module.exports = createRunOncePlugin(withPdfShare, 'with-pdf-share', '1.0.0');
module.exports.GENERATED_TAG = GENERATED_TAG;
module.exports.PDF_MIME = PDF_MIME;
module.exports.SHARE_INTO_SCHEME_RESOURCE = SHARE_INTO_SCHEME_RESOURCE;
module.exports.pdfShareIntentFilter = pdfShareIntentFilter;
