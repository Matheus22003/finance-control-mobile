import { describe, expect, it } from 'vitest';

import { redirectSystemPath } from '@/app/+native-intent';
import { isShareIntoPath, redirectSharePath } from './share-link';

describe('URL do compartilhamento do expo-sharing vira a rota de importação', () => {
  it('reconhece a URL que o listener nativo entrega ao app (scheme://expo-sharing)', () => {
    expect(isShareIntoPath('financecontrolmobile://expo-sharing')).toBe(true);
    expect(isShareIntoPath('financecontrolmobile://expo-sharing/')).toBe(true);
    expect(isShareIntoPath('financecontrolmobile://expo-sharing?x=1#y')).toBe(true);
    expect(isShareIntoPath('financecontrolmobile:///expo-sharing')).toBe(true);
    expect(isShareIntoPath('financecontrolmobile://EXPO-SHARING')).toBe(true);
  });

  it('não confunde com rotas, deep links do app nem URLs http(s)', () => {
    for (const value of [
      '/', '/login', '/import-pdf', '/finances', '/expo-sharing', 'expo-sharing',
      'financecontrolmobile://', 'financecontrolmobile:///import-pdf',
      'financecontrolmobile://expo-sharing-outro', 'financecontrolmobile://expo-sharing/extra',
      'financecontrolmobile://deep/expo-sharing', 'https://expo-sharing', 'http://expo-sharing',
      '', '   ', 'outra-coisa',
    ]) {
      expect(isShareIntoPath(value), value).toBe(false);
    }
  });

  it('+native-intent redireciona a abertura pelo compartilhamento para /import-pdf nos dois modos', () => {
    expect(redirectSystemPath({ path: 'financecontrolmobile://expo-sharing', initial: true })).toBe('/import-pdf');
    expect(redirectSystemPath({ path: 'financecontrolmobile://expo-sharing', initial: false })).toBe('/import-pdf');
  });

  it('mantém intactos os outros caminhos (inclusive os que já existiam)', () => {
    for (const path of ['/', '/login', '/import-pdf', '/finances', 'financecontrolmobile://deep/finances', 'https://exemplo.invalid/x']) {
      expect(redirectSharePath(path), path).toBe(path);
      expect(redirectSystemPath({ path, initial: true }), path).toBe(path);
    }
  });
});
