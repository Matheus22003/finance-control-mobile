# Finance Control Mobile

[English](README.md) | **Português (Brasil)**

[![Mobile CI](https://github.com/Matheus22003/finance-control-mobile/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Matheus22003/finance-control-mobile/actions/workflows/ci.yml)

Aplicativo React Native e Expo para organizar finanças pessoais e despesas compartilhadas. Acompanhe receitas, planeje gastos, siga metas e registre quem deve a quem em uma interface nativa pensada para toque.

Este repositório é o cliente mobile do Finance Control. As operações de negócio usam somente o **Backend for Frontend (BFF)** público por HTTPS em `/api/v1`. Android é o alvo inicial de distribuição, com o APK interno `1.0.1` (`versionCode 6`) validado fisicamente em 18/12/2026 a custo zero; os identificadores e o código de plataforma iOS estão configurados, enquanto builds iOS assinadas, entrega APNs e publicação em loja seguem pendentes ou adiadas.

## Fluxos implementados

Os fluxos abaixo estão implementados no cliente e usam contratos reais do BFF:

- **Conta:** cadastro, reenvio de e-mail de confirmação, login, restauração de sessão e logout. A entrega de e-mail depende do backend e do provedor.
- **Finanças pessoais:** dashboard, criação/edição/exclusão de receitas e despesas e conversão receita ↔ despesa em uma única operação do BFF.
- **Planejamento:** orçamento mensal, metas e aportes, recorrências e projeção de fluxo de caixa.
- **Relatórios:** seleção de período, visão geral e exportação CSV pelo compartilhamento nativo quando disponível.
- **Despesas compartilhadas:** amigos, convites, grupos, cotas personalizadas e gestão de membros com controles de dono.
- **Dívidas:** registro de pagamentos, confirmação/rejeição, sugestões de liquidação simplificada e registro de transferências. São registros de obrigações e pagamentos, não transferências bancárias iniciadas pelo app.

Fontes: [clientes da API](core/api), [telas e rotas](app), [autenticação](core/auth) e [revalidação de telas](core/refresh/refresh-context.tsx). A implementação dos fluxos, por si só, não comprova validação em todas as plataformas ou publicações futuras; o escopo de validação atual em dispositivo está detalhado abaixo.

## Capturas de tela

Capturas reais feitas em um Galaxy M30 físico com a interface mobile em português usando dados fictícios de demonstração, sem informações pessoais ou de produção.

<p>
  <img src="docs/screenshots/login.png" alt="Tela de login com formulário de credenciais vazio" width="210" />
  <img src="docs/screenshots/dashboard.png" alt="Tela inicial mostrando saldo disponível e ações rápidas" width="210" />
  <img src="docs/screenshots/finance.png" alt="Tela de planejamento com resumo de despesas e lançamentos do mês" width="210" />
  <img src="docs/screenshots/debts.png" alt="Tela de dívidas com valores a pagar, a receber e dívidas em aberto" width="210" />
</p>

## Arquitetura

```mermaid
flowchart LR
    Mobile[React Native / Expo Mobile] -->|HTTPS /api/v1| BFF[BFF público]
    Web[Angular Web] -->|HTTPS /api/v1| BFF
    BFF --> Finance[Finance Service]
    BFF --> Debt[Debt Service]
```

O BFF define a fronteira da API pública e coordena os serviços de domínio. O mobile não chama Finance Service, Debt Service ou bancos diretamente. Na topologia produtiva atual a custo zero (verificada em 18/12/2026), o BFF e os serviços de domínio rodam no ZimaOS com três bancos PostgreSQL 17 locais, o Neon permanece intacto apenas como reserva e o cliente Angular Web está publicado na Vercel.

Os dados das telas são mantidos atualizados por revalidação REST e avisos de push, em vez de uma conexão SignalR persistente. O cliente mobile deliberadamente não mantém um cliente SignalR (ao contrário do Angular Web) para evitar conexões Long Polling abertas em segundo plano nos aparelhos. Em vez disso, [core/refresh/refresh-context.tsx](core/refresh/refresh-context.tsx) recarrega automaticamente o estado oficial do BFF nas telas autenticadas ao receber foco, ao retornar de segundo plano (`AppState`, com coalescência de `300 ms`) e quando uma notificação Expo Push chega ou é aberta. Notificações push servem apenas como aviso para reler o estado oficial do BFF, não como registro financeiro nem prova de conclusão de uma operação.

## Stack e decisões de design

As versões abaixo correspondem a [package.json](package.json) e [package-lock.json](package-lock.json). Instale pelo lockfile para reproduzir o conjunto de dependências.

| Área                   | Escolha                                                                         |
| ---------------------- | ------------------------------------------------------------------------------- |
| Runtime                | Expo SDK `58` (`~58.1.0`), React Native `0.88.1`, React `19.3.0`                |
| Navegação              | Expo Router `~58.0.33`, rotas por arquivos                                      |
| Linguagem e testes     | TypeScript `~6.0.3` com checagem estrita, Vitest `4.1.12`                       |
| Persistência de sessão | `expo-secure-store` e UUID aleatório de instalação                              |
| Integrações nativas    | Expo Notifications, FileSystem e Sharing                                        |
| Apresentação           | Paleta/raios compartilhados, fontes Inter e barra de abas própria em JavaScript |

- **Cliente nativo, UI independente:** React Native oferece um cliente para toque ao lado do Angular Web. Os contratos de domínio são compartilhados pelo BFF; cada cliente mantém seu código de interface.
- **Expo e Router:** integrações nativas e navegação por arquivos reduzem a configuração de plataforma no código da aplicação. Módulos nativos, credenciais e builds ainda exigem configuração específica de cada plataforma.
- **Uma API de negócio:** o BFF centraliza autenticação e coordenação dos serviços. O cliente depende da disponibilidade do BFF e da rede; não há promessa de edição financeira offline nem de fila persistente de sincronização.
- **Sessão em armazenamento seguro:** somente a credencial de refresh persiste. O access token fica em memória, trocando uma chamada adicional de refresh por evitar sua persistência prolongada.
- **Revalidação automática sem SignalR:** `RefreshProvider` e `useScreenRefresh` (PR #31) releem automaticamente o estado oficial do BFF no foco da tela, no retorno de segundo plano e em avisos de push. Omitir um cliente SignalR mantém o runtime mobile mais simples e evita o custo de Long Polling em segundo plano.
- **Push como aviso:** a configuração opcional de notificações não bloqueia a abertura autenticada. As telas consultam o estado atual, sem tratar o conteúdo da notificação como fonte oficial.

A [decisão original de arquitetura](docs/architecture/mobile-architecture.md) explica a direção inicial e contém marcos históricos escritos no futuro; a implementação atual está descrita acima. O [brief de design](docs/design/stitch-prompt.md) é uma referência visual, com ideias que não constituem um inventário de funcionalidades entregues.

## Sessão e notificações

- Login, refresh e logout usam `POST /api/v1/auth/mobile/login`, `/refresh` e `/logout`, respectivamente, sob o mesmo prefixo `/api/v1/auth/mobile`.
- O access token fica em memória. O refresh token e um ID aleatório de instalação são guardados com `expo-secure-store`, usando armazenamento protegido pela plataforma. Tokens não são persistidos em armazenamento do navegador nem em AsyncStorage.
- As respostas de refresh substituem a credencial armazenada, e renovações simultâneas no mesmo processo são deduplicadas. O logout tenta remover o dispositivo push e revogar a sessão remota, depois limpa a credencial local mesmo se a rede falhar. A limpeza local não comprova revogação remota enquanto estiver offline.
- Em dispositivo físico, após a autenticação, o app verifica a permissão de notificações e a solicita quando permitido. A obtenção do token e o registro podem falhar sem impedir o uso normal do app.
- O registro usa `POST /api/v1/notifications/mobile-devices`; a remoção usa `DELETE /api/v1/notifications/mobile-devices/{installationId}/{platform}`.
- Abrir uma notificação mapeia rotas canônicas do BFF (incluindo a normalização de `/dashboard`, `/finance`, `/social` e `/people` para rotas do Expo Router) e dispara um aviso de revalidação no BFF via [core/notifications/push-registration.tsx](core/notifications/push-registration.tsx) e [core/refresh/refresh-context.tsx](core/refresh/refresh-context.tsx). Identificadores de respostas já tratadas são deduplicados em memória e limpos com `clearLastNotificationResponseAsync` para que logout/login ou novo registro no mesmo processo não repitam rotas antigas de notificação. A entrega push completa exige build nativa configurada, permissão, credenciais do provedor, backend e dispositivo físico.

Fontes: [provedor de sessão](core/auth/auth-context.tsx), [persistência segura](core/auth/secure-session.ts), [revalidação de telas](core/refresh/refresh-context.tsx), [inicialização push](core/notifications/push.ts), [registro push](core/notifications/push-registration.tsx), [API de dispositivos](core/api/mobile-device-api.ts).

## Executar localmente

### Pré-requisitos

- Git, Node.js e npm. O [workflow de CI](.github/workflows/ci.yml) usa Node `26.4.0`; use essa versão para acompanhar a CI.
- BFF em execução com os contratos de autenticação mobile e de negócio. Veja [Infra](https://github.com/Matheus22003/finance-control-infra) para o ambiente integrado de backend.
- Dispositivo/emulador Android com cliente compatível. As ferramentas Android SDK são necessárias para fluxos de emulador/nativos. O simulador iOS exige macOS e Xcode.
- Cliente compatível com o SDK Expo e os módulos nativos instalados. Expo Go não substitui a validação de push remoto nem do aplicativo distribuível.

```bash
git clone https://github.com/Matheus22003/finance-control-mobile.git
cd finance-control-mobile
npm ci --include=dev --no-audit --no-fund
npm run typecheck
npm test
```

Escolha a URL base do BFF antes de iniciar o servidor de desenvolvimento. Substitua o exemplo abaixo pela origem do seu BFF acessível, sem acrescentar `/api/v1`:

```bash
EXPO_PUBLIC_API_URL=https://your-bff.example npm run android
```

Equivalente em PowerShell:

```powershell
$env:EXPO_PUBLIC_API_URL = 'https://your-bff.example'
npm run android
```

`npm run android` executa `expo start --android`: inicia o Metro, servidor JavaScript de desenvolvimento, e tenta abrir o cliente. Não compila nem instala um APK. `npm start` inicia o Expo sem selecionar plataforma; `npm run ios` aponta para um cliente/simulador iOS disponível.

A origem padrão está em [core/api/config.ts](core/api/config.ts). Use seu próprio ambiente no desenvolvimento. A configuração exige HTTPS fora de desenvolvimento em loopback e rejeita credenciais, parâmetros de consulta e fragmentos na URL base. Em dispositivo físico, `localhost` é o próprio aparelho, não o computador de desenvolvimento; use uma origem HTTPS acessível ou uma conexão local configurada explicitamente.

Valores `EXPO_PUBLIC_*` são incluídos no bundle do app. Não coloque segredos nem credenciais de backend/provedores neles. Um cliente de desenvolvimento autenticado opera sobre dados reais do BFF; use um ambiente de teste isolado para mutações.

## Testes e integração contínua

Execute as mesmas etapas de validação da CI:

```bash
npm run typecheck
npm test
npx expo export --platform android --output-dir dist
```

- **Tipos:** `tsc --noEmit`, incluindo os arquivos de teste.
- **Testes unitários:** Vitest em `core/**/*.test.ts` e `core/**/*.test.tsx`, cobrindo comportamento de API/sessão, parsing, validação, relatórios, revalidação automática de telas, registro push e rotas de notificação. Respostas simuladas não comprovam integração real.
- **Export Android:** o Metro gera o bundle JavaScript/assets em `dist`. Não produz APK/AAB nem instala a aplicação.

A [Mobile CI](.github/workflows/ci.yml) executa essas etapas em pushes e pull requests destinados a `main` e `develop`, além de permitir execução manual. O workflow não contém build EAS, envio para loja ou deploy. O badge descreve a branch selecionada, não o estado de uma build instalada específica.

## Builds, plataformas e distribuição

[app.json](app.json) declara a versão `1.0.1`, pacote Android e identificador iOS `com.matheus22003.financecontrol` e projeto EAS `@dijounas/finance-control-mobile`.

| Artefato ou ambiente                       | Escopo validado ou estabelecido                                                                                                                                                                                                   | Escopo pendente ou adiado                                                                                                  |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Export Android na CI                       | JavaScript e assets podem ser empacotados em `dist`                                                                                                                                                                               | Compilação nativa, instalação e interação em dispositivo (validados separadamente no APK Android interno)                  |
| Cliente de desenvolvimento                 | Carrega um bundle JavaScript compatível do Metro no desenvolvimento local                                                                                                                                                         | Abertura standalone sem Metro e comportamento de empacotamento release                                                     |
| Perfil EAS `preview` (APK Android interno) | APK Android interno `1.0.1` (`versionCode 6`, compilado da `main` / PR #31) a custo zero validado fisicamente em 18/12/2026: fluxos autenticados, atualização automática de telas, limpeza com baseline limpa e rotação forçada de token expirado no mesmo processo | Revalidação em releases futuras, matriz mais ampla de aparelhos Android e distribuição pública em loja                     |
| Perfil EAS `production`                    | Configuração para distribuição em loja; formato Android é AAB (`app-bundle`)                                                                                                                                                      | Assinatura de produção em loja, requisitos da Google Play, revisão e publicação (adiadas)                                  |
| Configuração iOS                           | Identificador de pacote e código de plataforma iOS existem                                                                                                                                                                        | Build iOS assinada, validação em dispositivo/simulador e entrega APNs (pendentes)                                          |
| Implementação push (Expo Push)             | Permissão, registro de dispositivo, navegação e proteção contra replay implementados; entrega real Android via BFF e Expo Push validada fisicamente em 18/12/2026 no APK `1.0.1` (`versionCode 6`) para `/finance` e `/debts` sem replay após sair e entrar no mesmo processo (P2) e após rotação de token | Entrega física iOS/APNs e revalidação após futuras mudanças no backend ou no provedor push                                 |

Os perfis estão em [eas.json](eas.json), com versão do app gerida remotamente e incremento automático dos números de build. A EAS CLI deve cumprir o requisito configurado `>= 27.7.2`; builds em nuvem exigem conta e assinatura apropriadas. Confira cotas e custos do serviço antes de iniciar uma build em nuvem.

A distribuição permanece privada a custo zero; a publicação na Google Play está adiada e não se afirma aqui um download mobile público nem uma release em loja. Export de bundle, build de APK, validação em dispositivo físico e entrega push completa continuam sendo verificações separadas: a evidência física atual cobre o APK Android interno `1.0.1` (`versionCode 6`), enquanto iOS/APNs e distribuição em loja seguem pendentes ou adiados.

## Repositórios Finance Control

| Repositório                                                                        | Responsabilidade                                 |
| ---------------------------------------------------------------------------------- | ------------------------------------------------ |
| [Mobile](https://github.com/Matheus22003/finance-control-mobile)                   | Este cliente nativo                              |
| [Frontend](https://github.com/Matheus22003/finance-control-frontend)               | Cliente Angular Web                              |
| [BFF](https://github.com/Matheus22003/finance-control-bff)                         | API pública, autenticação e coordenação          |
| [Finance Service](https://github.com/Matheus22003/finance-control-finance-service) | Domínio de finanças pessoais                     |
| [Debt Service](https://github.com/Matheus22003/finance-control-debt-service)       | Domínio de despesas compartilhadas e dívidas     |
| [Infra](https://github.com/Matheus22003/finance-control-infra)                     | Ambiente integrado e procedimentos de deploy     |
| [Docs](https://github.com/Matheus22003/finance-control-docs)                       | Arquitetura, contratos e documentação do projeto |

## Licença

Veja [LICENSE](LICENSE) para a licença MIT e as atribuições existentes.
