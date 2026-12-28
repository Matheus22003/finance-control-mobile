import { redirectSharePath } from '@/core/share/share-link';

// O expo-router chama redirectSystemPath na abertura fria (initial: true) e a cada evento 'url'
// com o app aberto (initial: false). A URL do compartilhamento vira a rota de importação de PDF.
export function redirectSystemPath(event: { path: string; initial: boolean }): string {
  return redirectSharePath(event.path);
}
