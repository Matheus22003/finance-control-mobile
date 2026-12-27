# Item 14 — registo das mutações (Mobile)

O critério `CRITERIOS-ITEM14-ABRIR-SEM-REDE-20261227.md` (§3) e os pareceres da QA Release pedem que
cada propriedade tenha um teste que falhe se ela se perder. Para isso não ficar só em relato, o
registo vive aqui, versionado, com o executor que o reproduz:

- `scripts/mutacoes-item14.json` — as mutações: para cada uma, o ficheiro, o trecho exato que se
  estraga (troca textual) e o que se espera (detetada; ou equivalente, com a razão).
- `scripts/mutacoes-item14.mjs` — o executor em Node, sem dependências: guarda os bytes originais,
  aplica a troca (só vale se casar exatamente 1 vez), corre a suíte inteira (vitest, relatório JSON),
  restaura os bytes originais e diz por mutação se morreu (≥1 teste falhou) ou sobreviveu.

## Como reproduzir

Na raiz do repositório, com as dependências instaladas (`npm ci`):

```
node scripts/mutacoes-item14.mjs --check          # só confere que cada padrão casa 1 vez
node scripts/mutacoes-item14.mjs                  # todas as mutações, suíte inteira em cada uma
node scripts/mutacoes-item14.mjs B1c2 W1 M2b      # só algumas
node scripts/mutacoes-item14.mjs --out=resultado.json
```

O script restaura os ficheiros antes de terminar; a árvore fica limpa. Custo zero, sem rede.

## O que cobre

- **§3 do critério (M1–M10)**, nas versões em que a QA Release as repetiu: M1 (padrão ligado),
  M1b (arranque sem opção — equivalente), M2a/M2b (opção sem sessão), M3 (desligar não apaga),
  M4 (signOut não limpa), M5 (opção desligada abre), M6/M6b/M6c (selo), M7 (401 tratado como rede),
  M8/M8b (cache por conta), M9/M9b (fila: perde o item / inverte a ordem), M10 (renovação aceite).
- **B1 — ligar guarda dados antes de valer** (parecer do head `85ba74a3`): B1a (não relê),
  B1b (abre sessão local sem dados), B1c (não persiste antes de resolver).
- **B1 — a cópia parcial não basta** (parecer do head `0c1c2f9b`): B1c2 (aceitação volta a exigir só
  `saved === 0` em vez da chave do Início), B1d (abertura deixa de exigir o resumo),
  B1e (predicado da chave), W1 (aquecimento devolve 1 se qualquer leitura entrou).
- **Honestidade das mensagens na sessão local:** HONESTIDADE-Inicio (o Início culpa o servidor sem o
  resumo guardado), HONESTIDADE-Financas (mês sem cópia), HONESTIDADE-Relatorios (período sem
  relatório guardado).
- **B2 — escritas fora da fila desligadas com aviso honesto** (11 mutações: cada guarda removida e
  Dívidas a esconder os dados guardados).
- **B3 — saída em Configurações e `+not-found`** (B3a, B3b, B3c).

## Resultado no head da correção da cópia parcial (o commit seguinte ao `0c1c2f9b` no PR #62), medido com este executor: suíte de 59 ficheiros / 563 testes

| # | O que se estraga | Resultado |
|---|---|---|
| M1 | Padrão passa a ligado: openOfflineEnabled nasce true em vez de false | detetada — 5 teste(s) |
| M1b | Arranque local deixa de exigir a opção: sem registo (ou desligado) abre sessão local na mesma | equivalente (0 falhas: o parser recusa `enabled !== true`, logo `option.enabled` nunca é falso em `accept`) |
| M2a | Ecrã de configurações deixa de ter o guard de sessão (abre sem login) | detetada — 1 teste(s) |
| M2b | setOpenOffline aceita ligar na sessão local (defesa de O2 no provedor removida) | detetada — 3 teste(s) |
| M3 | Desligar a opção não apaga os dados locais (só tira o registo e o estado) | detetada — 1 teste(s) |
| M4 | signOut não limpa os dados locais nem a opção (só tira o refresh token e a sessão) | detetada — 1 teste(s) |
| M5 | Opção desligada (sem registo) deixa de pedir login: abre sessão local mesmo assim | detetada — 2 teste(s) |
| M6 | Selo de desatualizado nunca é desenhado (o componente devolve null) | detetada — 3 teste(s) |
| M6b | Selo diz «Offline» em vez de «Desatualizado desde …» (perde a hora dos dados) | detetada — 3 teste(s) |
| M6c | Sessão local apresenta-se como fresca: o estado publicado diz stale=false (selo nunca sai) | detetada — 4 teste(s) |
| M7 | 401 tratado como falha de rede: isSessionRejected deixa de reconhecer o 401 | detetada — 2 teste(s) |
| M8 | Cache de leitura deixa de ser por conta: um só ficheiro e o dono gravado no ficheiro é ignorado | detetada — 21 teste(s) |
| M8b | Relatório guardado deixa de ser por conta: o dono gravado no ficheiro é ignorado | detetada — 1 teste(s) |
| M9 | OfflineReadError dado como falha terminal: o item sai da fila em vez de esperar (perde o item) | detetada — 2 teste(s) |
| M9b | A drenagem inverte a ordem da fila (escolhe a última operação pendente em vez da primeira) — M9 na versão que a QA Release mediu | detetada — 4 teste(s) |
| M10 | Renovação aceite não limpa a sessão local (o selo fica depois de sincronizar) | detetada — 3 teste(s) |
| B1a | Ligar a opção volta a gravar retrato vazio sem reler (o defeito original do B1): diz que ligou sem dados | detetada — 7 teste(s) |
| B1b | Sessão local abre com retrato vazio (sem dados guardados) em vez de pedir login | detetada — 3 teste(s) |
| B1c | Ligar não persiste o retrato antes de resolver: a promessa vale sem os dados estarem em disco | detetada — 1 teste(s) |
| B1c2 | Aceitação volta a exigir só o número de leituras (saved === 0) em vez da chave do Início: 11/12 sem o resumo passa a ligar | detetada — 1 teste(s) |
| B1d | Abertura da sessão local deixa de exigir o resumo guardado (retrato sem o Início abre na mesma) | detetada — 1 teste(s) |
| B1e | O predicado da chave de entrada deixa de olhar para o resumo (devolve sempre verdadeiro) | detetada — 3 teste(s) |
| W1 | O aquecimento devolve 1 se qualquer leitura entrou (em vez do número real): a aceitação deixaria de distinguir 1 de 12 | detetada — 2 teste(s) |
| HONESTIDADE-Inicio | O Início passa a culpar o servidor quando o resumo não está guardado na sessão local (a mutação que sobreviveu ao head 0c1c2f9b) | detetada — 1 teste(s) |
| HONESTIDADE-Financas | Finanças passa a culpar o servidor no mês sem cópia guardada (sessão local) | detetada — 1 teste(s) |
| HONESTIDADE-Financas-orcamento | Finanças passa a culpar o servidor no resumo do orçamento de um mês sem cópia guardada na sessão local | detetada — 1 teste(s) |
| HONESTIDADE-Relatorios | Relatórios passa a culpar o servidor (mensagem genérica) no período sem relatório guardado na sessão local | detetada — 1 teste(s) |
| B2-fin-budget | Finanças: guarda do orçamento removida (salvar orçamento volta a tentar o servidor na sessão local) | detetada — 1 teste(s) |
| B2-fin-goal | Finanças: guarda da meta removida (criar meta volta a tentar o servidor na sessão local) | detetada — 1 teste(s) |
| B2-fin-recurring | Finanças: guarda da recorrência removida (criar recorrência volta a tentar o servidor na sessão local) | detetada — 1 teste(s) |
| B2-fin-disabled | Finanças: botão «Salvar orçamento» deixa de ficar desligado na sessão local | detetada — 1 teste(s) |
| B2-debts-pay | Dívidas: guarda de confirmar/recusar pagamento removida (volta a culpar o servidor na sessão local) | detetada — 1 teste(s) |
| B2-debts-hidden | Dívidas: na sessão local os dados guardados deixam de aparecer (volta o cartão único de sem conexão) | detetada — 1 teste(s) |
| B2-friends-invite | Amigos: guarda do convite removida (convidar volta a falhar sem aviso honesto na sessão local) | detetada — 1 teste(s) |
| B2-reports-export | Relatórios: guarda da exportação CSV removida (exportar volta a pedir ao servidor na sessão local) | detetada — 1 teste(s) |
| B2-debt-detail | Dívida (detalhe): guarda de registrar pagamento removida (volta a tentar o servidor na sessão local) | detetada — 1 teste(s) |
| B2-settlement | Liquidação: guarda de registrar transferência removida (volta a culpar o servidor na sessão local) | detetada — 1 teste(s) |
| B2-conversion | Editar lançamento: guarda da troca de tipo removida (trocar o tipo volta a falhar com culpa no servidor na sessão local) | detetada — 1 teste(s) |
| B3a | Configurações: «‹ Voltar» sem histórico deixa de ter saída (volta a chamar router.back() às cegas) | detetada — 1 teste(s) |
| B3b | Configurações: botão «Ir para o início» some da sessão local (fica só o ‹ Voltar) | detetada — 2 teste(s) |
| B3c | +not-found: o link de saída deixa de apontar para o início (/) | detetada — 1 teste(s) |

Total: 41 mutações — 40 detetadas, 1 equivalente (M1b), 0 sobreviveram. Corrida completa do
executor versionado (`node scripts/mutacoes-item14.mjs`) neste head, suíte de 563 testes em cada uma.

Notas:

- **M1b** é equivalente: `parseOpenOfflineOption` recusa qualquer registo com `enabled !== true`
  (`core/offline/open-offline-option.ts`; teste unitário em `core/offline/open-offline-option.test.ts`),
  por isso a opção lida em `accept` nunca tem `enabled` falso; tirar `&& option.enabled` não muda
  comportamento observável. O caso real (registo `enabled: false` no armazenamento) está testado:
  não abre sessão local.
- **M7 (restauro)** — a variante que tira a distinção do ramo de arranque é equivalente por defesa em
  profundidade (num 401 o `refresh()` já apagou opção e token); o que a fixa é a M7 da renovação.
- **B3b** fixa o rótulo do botão «Ir para o início»; a saída em si (navegar) é a B3a.
