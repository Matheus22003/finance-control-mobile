# Finance Control Mobile

[![Mobile CI](https://github.com/Matheus22003/finance-control-mobile/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Matheus22003/finance-control-mobile/actions/workflows/ci.yml)

[English](README.md) | **Português (Brasil)**

Aplicativo React Native e Expo para organizar finanças pessoais e despesas compartilhadas. Acompanhe receitas, planeje gastos, siga metas e registre quem deve a quem em uma interface nativa pensada para toque.

Este repositório é o cliente mobile do Finance Control. As operações de negócio usam somente o **Backend for Frontend (BFF)** público por HTTPS em `/api/v1`. Android é o alvo inicial de distribuição; os identificadores e o código de plataforma iOS estão configurados, enquanto builds e validação em dispositivo precisam de evidências próprias.

## Fluxos implementados

Os fluxos abaixo estão implementados no cliente e usam contratos reais do BFF:

- **Conta:** cadastro, reenvio de e-mail de confirmação, login, restauração de sessão e logout. A entrega de e-mail depende do backend e do provedor.
- **Finanças pessoais:** dashboard, criação/edição/exclusão de receitas e despesas e conversão receita ↔ despesa em uma única operação do BFF.
- **Planejamento:** orçamento mensal, metas e aportes, recorrências e projeção de fluxo de caixa.
- **Relatórios:** seleção de período, visão geral e exportação CSV pelo compartilhamento nativo quando disponível.
- **Despesas compartilhadas:** amigos, convites, grupos, cotas personalizadas e gestão de membros com controles de dono.
- **Dívidas:** registro de pagamentos, confirmação/rejeição, sugestões de liquidação simplificada e registro de transferências. São registros de obrigações e pagamentos, não transferências bancárias iniciadas pelo app.

Fontes: [clientes da API](core/api), [telas e rotas](app) e [autenticação](core/auth). A implementação dos fluxos, por si só, não comprova sua execução em todas as plataformas ou ambientes publicados.

## Arquitetura

```mermaid
flowchart LR
    Mobile[React Native / Expo Mobile] -->|HTTPS /api/v1| BFF[Public BFF]
    Web[Angular Web] -->|HTTPS /api/v1| BFF
    BFF --> Finance[Finance Service]
    BFF --> Debt[Debt Service]
```

O BFF define a fronteira da API pública e coordena os serviços de domínio. O mobile não chama Finance Service, Debt Service ou bancos diretamente. O diagrama descreve essa fronteira sem vinculá-la a um provedor de hospedagem de banco.

Push é um mecanismo de entrega separado: o SDK Expo obtém um token push do dispositivo e o app o registra no BFF. Uma notificação é um aviso para reler os dados oficiais do BFF, não um registro financeiro nem uma prova de conclusão de uma operação.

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
- **Push como aviso:** a configuração opcional de notificações não bloqueia a abertura autenticada. As telas consultam o estado atual, sem tratar o conteúdo da notificação como fonte oficial.

A [decisão original de arquitetura](docs/architecture/mobile-architecture.md) explica a direção inicial. Ela contém marcos históricos escritos no futuro; a implementação atual está descrita acima. O [brief de design](docs/design/stitch-prompt.md) é uma referência visual, com ideias que não constituem um inventário de funcionalidades entregues.

## Sessão e notificações

- Login, refresh e logout usam `POST /api/v1/auth/mobile/login`, `/refresh` e `/logout`, respectivamente, sob o mesmo prefixo `/api/v1/auth/mobile`.
- O access token fica em memória. O refresh token e um ID aleatório de instalação são guardados com `expo-secure-store`, usando armazenamento protegido pela plataforma. Tokens não são persistidos em armazenamento do navegador nem em AsyncStorage.
- As respostas de refresh substituem a credencial armazenada. O logout tenta remover o dispositivo push e revogar a sessão remota, depois limpa a credencial local mesmo se a rede falhar. A limpeza local não comprova revogação remota enquanto estiver offline.
- Em dispositivo físico, após a autenticação, o app verifica a permissão de notificações e a solicita quando permitido. A obtenção do token e o registro podem falhar sem impedir o uso normal do app.
- O registro usa `POST /api/v1/notifications/mobile-devices`; a remoção usa `DELETE /api/v1/notifications/mobile-devices/{installationId}/{platform}`.
- Uma notificação pode abrir uma rota interna e disparar uma releitura do BFF. A entrega push completa exige build nativa configurada, permissão, credenciais do provedor, backend e dispositivo físico.

Fontes: [provedor de sessão](core/auth/auth-context.tsx), [persistência segura](core/auth/secure-session.ts), [inicialização push](core/notifications/push.ts), [API de dispositivos](core/api/mobile-device-api.ts).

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
- **Testes unitários:** Vitest em `core/**/*.test.ts`, incluindo comportamento de API/sessão, parsing, validação, relatórios e rotas de notificação. Respostas simuladas não comprovam integração real.
- **Export Android:** o Metro gera o bundle JavaScript/assets em `dist`. Não produz APK/AAB nem instala a aplicação.

A [Mobile CI](.github/workflows/ci.yml) executa essas etapas em pushes e pull requests destinados a `main` e `develop`, além de permitir execução manual. O workflow não contém build EAS, envio para loja ou deploy. O badge descreve a branch selecionada, não o estado de uma build instalada específica.

## Builds, plataformas e distribuição

[app.json](app.json) declara a versão `1.0.1`, pacote Android e identificador iOS `com.matheus22003.financecontrol` e projeto EAS `@dijounas/finance-control-mobile`.

| Artefato ou ambiente       | O que comprova                                   | O que ainda precisa de validação                                  |
| -------------------------- | ------------------------------------------------ | ----------------------------------------------------------------- |
| Export Android na CI       | JavaScript e assets podem ser empacotados        | Compilação nativa, instalação e interação em dispositivo          |
| Cliente de desenvolvimento | Pode carregar um bundle compatível do Metro      | Abertura standalone sem Metro e comportamento de release          |
| Perfil EAS `preview`       | Configuração para distribuir APK Android interno | Build concluída, instalação e smoke autenticado desse artefato    |
| Perfil EAS `production`    | Configuração para loja; formato Android é AAB    | Assinatura, requisitos de loja, revisão e publicação              |
| Configuração iOS           | Identificador e código de plataforma existem     | Build iOS assinada, smoke em dispositivo/simulador e entrega APNs |
| Implementação push         | Código de permissão, registro e navegação existe | Entrega real pelo caminho completo provedor/BFF/dispositivo       |

Os perfis estão em [eas.json](eas.json), com versão do app gerida remotamente e incremento automático dos números de build. A EAS CLI deve cumprir o requisito configurado `>= 27.7.2`; builds em nuvem exigem conta e assinatura apropriadas. Confira cotas e custos do serviço antes de iniciar uma build em nuvem.

A distribuição é privada; a publicação na Google Play está adiada. Não se afirma aqui um download mobile público nem uma release em loja. Export de bundle, build de APK, smoke em dispositivo e entrega push completa são resultados separados. Registre artefato/versão e ambiente ao validá-los; iOS e Android exigem validações próprias.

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
