# Remover em sequência (reteste b26) — registo das mutações (Mobile)

O critério `CRITERIOS-REMOVER-EM-SEQUENCIA-20261227.md` (§4, ponto 2) pede que a correção venha
com testes que falham na base e passam com ela, e com mutação que prove a força do teste. Este
registo vive versionado, com o executor que o reproduz:

- `scripts/mutacoes-remover-sequencia.json` — as mutações: para cada uma, o ficheiro, o trecho
  exato que se estraga (troca textual) e o que se espera (detetada).
- `scripts/mutacoes-remover-sequencia.mjs` — o executor em Node, sem dependências: guarda os bytes
  originais, aplica a troca (só vale se casar exatamente 1 vez), corre a suíte inteira (vitest,
  relatório JSON), restaura os bytes originais e diz por mutação se morreu (≥1 teste falhou) ou
  sobreviveu.

## Como reproduzir

Na raiz do repositório, com as dependências instaladas (`npm ci`):

```
node scripts/mutacoes-remover-sequencia.mjs --check    # só confere que cada padrão casa 1 vez
node scripts/mutacoes-remover-sequencia.mjs            # todas as mutações, suíte inteira em cada uma
node scripts/mutacoes-remover-sequencia.mjs H1 H9      # só algumas
node scripts/mutacoes-remover-sequencia.mjs --out=resultado.json
```

O script restaura os ficheiros antes de terminar; a árvore fica limpa. Custo zero, sem rede.

## O que cobre

Tudo em `app/(tabs)/finances.tsx` (a guarda de herdeiro do "Remover"):

- **H1** — o toque absorvido volta a rearmar a janela (absorção sem limite enquanto o utilizador
  insiste): é o defeito do fusível antigo, agora com a guarda da herdeira.
- **H2** — absorção em silêncio (sem o aviso discreto no rodapé).
- **H3** — a guarda não cai no toque absorvido: o toque seguinte (a insistência) volta a ser
  absorvido em vez de remover.
- **H4** — a guarda deixa de olhar o relógio (nunca expira: qualquer toque na herdeira é absorvido
  uma vez, mesmo muito depois).
- **H5** — a guarda é armada na própria linha removida em vez da que sobe (a herdeira fica sem
  guarda e o toque fantasma passa).
- **H6** — não há guarda nenhuma: o toque fantasma na linha que subiu remove o vizinho.
- **H7** — a falha da remoção não desarma a guarda da herdeira.
- **H8** — a troca de mês não limpa a guarda.
- **H9** — volta a proteção por coordenada com janela de 700 ms e rearme silencioso (o fusível do
  `e800833`, o defeito que o Matheus sentiu como "trava depois de ~3").
- **H10** — a guarda passa a cobrir também a linha de baixo (uma linha que não subiu é absorvida
  à toa).

## Resultado no head da correção (branch `fix/mobile-remove-sequencia-20261227`, base `e800833`), medido com este executor: suíte de 59 ficheiros / 571 testes

| # | O que se estraga | Resultado |
|---|---|---|
| H1 | Toque absorvido rearma a janela (absorção sem limite enquanto o utilizador insiste, como no fusível antigo) | detetada — 6 teste(s) |
| H2 | Absorção em silêncio: some o aviso discreto (o toque é descartado sem a tela mostrar nada) | detetada — 9 teste(s) |
| H3 | A guarda da herdeira não cai no toque absorvido (o toque seguinte em vez de remover volta a ser absorvido) | detetada — 5 teste(s) |
| H4 | Guarda deixa de olhar o relógio: qualquer toque na herdeira é absorvido uma vez, mesmo muito depois (a guarda nunca expira) | detetada — 6 teste(s) |
| H5 | Guarda armada na própria linha removida em vez da que sobe: a herdeira fica sem guarda e o toque fantasma remove o vizinho | detetada — 9 teste(s) |
| H6 | Sem guarda nenhuma: o toque fantasma na linha que subiu deixa de ser absorvido (o vizinho sai por acidente) | detetada — 9 teste(s) |
| H7 | Falha não desarma a guarda: a herdeira de uma remoção que falhou fica absorvida à toa | detetada — 1 teste(s) |
| H8 | Troca de mês não limpa a guarda: a herdeira do mês anterior continua absorvida no mês novo | detetada — 1 teste(s) |
| H9 | Volta a protecção por coordenada sem identidade: o toque na linha que subiu é absorvido por janela de 700 ms com rearme silencioso (o defeito do fusível) | detetada — 15 teste(s) |
| H10 | Guarda também para a linha de baixo (duas herdeiras por remoção): uma linha que não subiu passa a ser absorvida à toa | detetada — 5 teste(s) |

Total: 10 mutações — 10 detetadas, 0 sobreviveram, 0 erros. Corrida completa a 2026-12-28, após o
último ajuste do código (o ref da lista visível); a árvore ficou restaurada (`git status` só com
as alterações versionadas desta branch).

## Testes que falham na base `e800833` e passam com a correção

O mesmo `core/api/finances-remove.test.tsx` desta branch foi corrido contra o código do ecrã da
base `e800833` (cópia temporária fora da branch, só com o ecrã da base e o teste novo): **14
testes falham na base e os 63 passam com a correção**. Os que provam o defeito e a correção, por
requisito do critério:

| Critério | Teste | Na base `e800833` |
|---|---|---|
| S1 (5 linhas distintas em sequência, ritmo deliberado 0,45 s) | `the sequence of five distinct rows at a deliberate pace (0.45 s apart) removes five different lines in a row, with no absorption, and the sixth line still offers Remover` | falha: só a 1.ª sai; o 2.º toque (450 ms) é absorvido e rearma, a sequência trava |
| S1/S6 (servidor lento, 5 toques antes do 1.º DELETE responder) | `a removal whose queue call never settles does not hold the neighbours: five touches in a row still remove five lines while the first send is in flight` | falha: só a 1.ª sai |
| S2 (absorvido uma vez, anunciado, insistência remove) | `the ghost-tap window: a touch on the row that rose is absorbed once and shown in a discreet notice…`, `absorption ends on insistence…`, `after the ghost-tap window the row that rose is removed by the very first touch, with no notice at all`, `a quick touch rhythm (0.2 s apart…) never stalls…`, `keeps the sequence going on the device clock while a slow server has not answered…` | falha: absorção em silêncio (sem aviso), rearme sem limite, e o toque seguinte (insistência) continua absorvido |
| S3/S4 (alturas diferentes; proteção por identidade) | `rows of different heights: after a tall row leaves, the other row that merely sits under the freed pixel is removed at once…` | falha: o toque na linha que não subiu é absorvido pela sobreposição geométrica |
| S3/S4 (a herdeira continua protegida no toque fantasma) | `rows of different heights: the row that rose is still protected in the ghost window even when a taller line sits above it` | falha: absorção em silêncio (sem aviso) |
| S8 (falha de um não trava os outros) | `when one removal in the sequence is refused by the server, the others still go at once and the failed one comes back with its badge and no Remover` | falha: a sequência para na 1.ª |
| S9 / duplicados | `taps 0.5 s apart at the same pixel, with the server answering in ~100 ms, remove one line per touch in order and never more than one per touch` | falha: só a 1.ª sai |

Os restantes testes que falharam na base são versões reescritas dos testes do fusível (o
comportamento antigo de absorção em silêncio com rearme deixou de ser o especificado).
