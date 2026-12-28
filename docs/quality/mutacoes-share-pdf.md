# Compartilhamento de PDF no Android — registo das mutações (Mobile)

Os critérios `CRITERIOS-PARTILHA-PDF-ANDROID-20261227.md` (P9) pedem que os testes provem força:
cada propriedade tem um teste que falha se ela se perder. O registo vive aqui, versionado, com o
executor que o reproduz:

- `scripts/mutacoes-share-pdf.json` — as mutações: para cada uma, o ficheiro, o trecho exato que se
  estraga (troca textual) e o que se espera.
- `scripts/mutacoes-share-pdf.mjs` — o executor em Node, sem dependências: guarda os bytes originais,
  aplica a troca (só vale se casar exatamente 1 vez), corre a suíte inteira (vitest, relatório JSON),
  restaura os bytes originais e diz por mutação se morreu (≥1 teste falhou) ou sobreviveu.

## Como reproduzir

Na raiz do repositório, com as dependências instaladas (`npm ci`):

```
node scripts/mutacoes-share-pdf.mjs --check          # só confere que cada padrão casa 1 vez
node scripts/mutacoes-share-pdf.mjs                  # todas as mutações, suíte inteira em cada uma
node scripts/mutacoes-share-pdf.mjs S1 S2            # só algumas
node scripts/mutacoes-share-pdf.mjs --out=resultado.json
```

O script restaura os ficheiros antes de terminar; a árvore fica limpa. Custo zero, sem rede, sem
aparelho, sem dados reais (só bytes PDF sintéticos e um URI fictício nos testes).

## O que cobre

- **As duas mutações obrigatórias de P9:** S1 (tirar a cópia para a cache na chegada) e S2 (tirar o
  mimeType do filtro).
- **O filtro de compartilhamento (P1):** S3 (categoria DEFAULT), S4 (alargar para `*/*`), S5
  (declarar SEND_MULTIPLE), S6 (deixar de gravar a string `share_into_scheme` que o listener nativo
  do expo-sharing lê).
- **O fluxo (P2–P7):** S7 (envio ignora o alternador Extrato/Fatura), S8 (envio automático na
  chegada sem esperar o toque), S9 (cartão «PDF recebido» escondido atrás do cartão vazio), S10
  (app aberto deixa de reagir ao evento de URL), S11 (payload nativo não é limpo e o mesmo
  compartilhamento é processado duas vezes), S12 (retrato do pendente não é gravado em disco), S13
  (login não retoma a importação), S14 (`+native-intent` não redireciona), S15 (concluir não apaga a
  cópia da cache), S16 (limite de tamanho não é aplicado na chegada), S17 (assinatura `%PDF-` não é
  conferida), S18 (sessão local contornada pelo compartilhamento), S19 (pendente salvo em disco não
  é relido ao abrir), S20 (descartar/voltar não apaga a cópia da cache).

## Resultado no head desta entrega (o commit seguinte na branch `feat/mobile-share-pdf-20261228`), medido com este executor: suíte de 65 ficheiros / 637 testes

| # | O que se estraga | Resultado |
|---|---|---|
| S1 | Obrigatória (1) — a cópia para a cache do app deixa de ser gravada na chegada (só o retrato fica) | detetada — 17 teste(s) |
| S2 | Obrigatória (2) — o filtro deixa de declarar o mimeType application/pdf (SEND sem `<data>` casaria com qualquer tipo) | detetada — 2 teste(s) |
| S3 | O filtro perde a categoria DEFAULT (o Android deixa de mostrar o app na folha de compartilhamento) | detetada — 2 teste(s) |
| S4 | O filtro é alargado para `*/*` (o app passaria a aparecer para imagem, texto, qualquer arquivo) | detetada — 3 teste(s) |
| S5 | O filtro passa a declarar também ACTION_SEND_MULTIPLE (dívida: a importação aceita um PDF por vez) | detetada — 2 teste(s) |
| S6 | O plugin deixa de gravar a string share_into_scheme (o listener nativo não redireciona para o app) | detetada — 2 teste(s) |
| S7 | P3 — o envio pelo compartilhamento decide pelo utilizador: manda sempre kind=STATEMENT ignorando o alternador | detetada — 1 teste(s) |
| S8 | P3/P2 — o PDF recebido é enviado sozinho assim que chega (sem esperar o toque em Importar PDF recebido) | detetada — 11 teste(s) |
| S9 | P3 — o cartão «PDF recebido» some atrás do cartão vazio (a tela volta a abrir vazia com Selecionar PDF) | detetada — 13 teste(s) |
| S10 | P4 — o app aberto deixa de reagir ao evento de URL do listener nativo (só a abertura fria funciona) | detetada — 6 teste(s) |
| S11 | P4 — o payload nativo não é limpo depois de lido (o mesmo compartilhamento é processado de novo e duplica) | detetada — 7 teste(s) |
| S12 | P5 — o retrato do pendente deixa de ser gravado em disco (o PDF não sobrevive ao fecho do app antes do login) | detetada — 18 teste(s) |
| S13 | P5 — o login volta a mandar para a home mesmo com PDF recebido à espera | detetada — 2 teste(s) |
| S14 | P4 — a URL do compartilhamento não é mais redirecionada para a importação (`+native-intent` devolve o caminho como veio) | detetada — 1 teste(s) |
| S15 | P6 — o arquivo recebido fica para sempre na cache (concluir a importação não apaga a cópia) | detetada — 5 teste(s) |
| S16 | P6 — o limite de tamanho deixa de ser aplicado na chegada (PDF grande demais é lido e copiado para a cache) | detetada — 5 teste(s) |
| S17 | P7 — qualquer arquivo é aceito como PDF (a assinatura `%PDF-` deixa de ser conferida) | detetada — 5 teste(s) |
| S18 | P7 — o guard de sessão local deixa de bloquear o envio do PDF recebido (compartilhamento contorna a sessão só-leitura) | detetada — 2 teste(s) |
| S19 | P5 — o pendente salvo em disco (do compartilhamento anterior) deixa de ser relido ao abrir o app | detetada — 1 teste(s) |
| S20 | P6 — descartar/voltar não apaga a cópia da cache (o extrato fica guardado no app) | detetada — 3 teste(s) |

Resumo do executor: 20 mutações | 20 detetadas (mortas) | 0 equivalentes | 0 sobreviveram | 0 erros.

## O que os testes não provam (fica para a QA independente)

- Que o Android real mostra o Finance Control na folha de compartilhamento e entrega o Intent: a
  prova é `adb shell cmd package query-activities` no APK construído para este front e o vídeo no
  M30 (P1(a), P10), com a QA Executor.
- Abertura fria/quente, login, morte do processo e expiração real do URI `content://` no aparelho:
  os testes usam um dublê em memória do `expo-file-system` com essas situações simuladas; o
  comportamento do provedor real de documentos (permissão temporária do Intent, `File.size` de
  `content://`) só se confirma no aparelho.
