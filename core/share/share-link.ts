// Reconhece a URL que o expo-sharing entrega ao app quando ele é aberto pelo compartilhamento.
//
// O listener nativo do expo-sharing guarda o Intent recebido e troca a ação da abertura por
// `scheme://expo-sharing` (scheme lido da string `share_into_scheme`, gravada pelo plugin
// plugins/with-pdf-share.js). O expo-router passa essa URL por `redirectSystemPath` em
// app/+native-intent.ts: aqui ela vira a rota de importação. Qualquer outro caminho segue igual.

const SHARE_INTO_HOST = 'expo-sharing';

export function isShareIntoPath(value: string): boolean {
  if (typeof value !== 'string') return false;
  const raw = value.trim();
  if (!raw) return false;
  const withoutSuffix = raw.split(/[?#]/, 1)[0].replace(/\/+$/, '');
  if (!withoutSuffix) return false;
  const schemeUrl = /^([a-z][a-z0-9+.-]*):\/\/(.*)$/i.exec(withoutSuffix);
  if (!schemeUrl) return false;
  const scheme = schemeUrl[1].toLowerCase();
  if (scheme === 'http' || scheme === 'https') return false;
  const rest = schemeUrl[2].toLowerCase();
  // scheme://expo-sharing ou scheme:///expo-sharing; nada depois disso.
  return rest === SHARE_INTO_HOST || rest === `/${SHARE_INTO_HOST}`;
}

export function redirectSharePath(path: string): string {
  return isShareIntoPath(path) ? '/import-pdf' : path;
}
