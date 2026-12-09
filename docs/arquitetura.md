# Seu Alves — Plano Arquitetural do Sistema Unificado de Delivery

> Versão 0.7 · 09/12/2026 · Documento de desenho (ainda sem código de aplicação)

Este documento une os quatro pilares (WhatsApp/atendimento, cardápio + PDV + KDS, marketplaces como 99Food e iFood, e financeiro) em um único sistema próprio, já considerando as respostas do questionário inicial. Onde algo ainda depende de uma informação sua, está marcado com **⚠ A confirmar**.

---

## 0. Resumo das decisões

| Tema | Decisão | Por quê |
|---|---|---|
| Linguagem | **TypeScript em tudo** (backend, workers, telas) | Você desenvolve sozinho com IA: uma linguagem só, um tipo de erro, código compartilhado entre API e telas. É a linguagem em que as IAs geram código mais confiável. |
| Formato do backend | **Monólito modular** + 1 processo de workers | Microsserviços dariam trabalho de operação sem ganho no seu volume. Os módulos ficam separados por pastas e contratos, então dá para extrair um serviço no futuro se precisar. |
| Banco | **PostgreSQL** | Transações fortes (estoque PEPS e financeiro não podem ficar "meio gravados"), JSON para guardar payloads do iFood, gratuito. |
| Filas | **Redis + BullMQ** | Processa os eventos dos marketplaces (webhook da 99Food, polling do iFood a cada 30 s), faz retentativas automáticas e evita processar o mesmo evento duas vezes. |
| Marketplaces | **Adaptadores por canal, 99Food primeiro**, iFood depois (seção 1.6) | A 99Food é o marketplace prioritário da loja. Todo marketplace entra pelo mesmo contrato, então cozinha, estoque e financeiro não sabem de qual app veio o pedido. |
| WhatsApp | **Chatwoot + WhatsApp Cloud API (oficial)**, **sem Evolution API** | O Chatwoot já conecta direto na API Oficial da Meta. O Evolution API só faz sentido para números não oficiais (Baileys). Uma peça a menos para manter. |
| Typebot / n8n | **Opcionais, fora do MVP** | O fluxo inicial (boas-vindas, link do cardápio, status do pedido) é simples e fica melhor no nosso código. n8n pode entrar depois para automações periféricas, nunca no caminho crítico do pedido. |
| Firefly III / ERPNext | **Não rodar; usar como referência de modelagem** | São sistemas grandes e genéricos. O seu financeiro precisa nascer ligado ao pedido, ao estoque PEPS e às taxas por canal, o que é mais simples de construir no núcleo. |
| Banco, maquininha, impressora, fiscal | **Adaptadores genéricos** (seção 1.9) | Nada fica amarrado a um fornecedor; vários modelos convivem e cada loja escolhe os seus. |
| NFC-e | **Fora do MVP** (empresa é MEI), módulo previsto para ligar depois | MEI é dispensado em vendas ao consumidor final (seção 5). |
| Visual | **Identidade do Seu Alves em todas as telas**, design system único, dashboards com gráficos (seção 2.6) | Tudo com a mesma cara do cardápio, limpo e fácil de ler no celular, tablet ou TV. |
| Hospedagem | **1 VPS (8 GB RAM) com Coolify**, backups automáticos externos | Roda 24/7 sem você online, custo estimado de R$ 100 a R$ 200/mês com tudo. Detalhes na seção 2.5. |
| Offline | **PWA no balcão/KDS + "Hub da Loja"** (mini PC na loja) | Se a internet cair, balcão, impressão e KDS continuam e sincronizam depois. |
| Multi-loja | Toda tabela tem `store_id` desde o dia 1 | Abrir a segunda loja vira cadastro, não reescrita. |

---

## 1. Arquitetura recomendada

### 1.1 O que é pronto (self-hosted) e o que é nosso

| Componente | Tipo | Papel |
|---|---|---|
| **Chatwoot** | Pronto (Docker) | Caixa de entrada multi-atendente do WhatsApp, histórico, etiquetas, transbordo humano. Embute a nossa tela de "lançar pedido" via *Dashboard App* (iframe dentro da conversa). |
| **WhatsApp Cloud API** | Serviço da Meta | Número oficial. Conectado ao Chatwoot. |
| **Core Delivery (API)** | **Nosso** | Catálogo, clientes unificados, pedidos de todos os canais, máquina de estados, KDS em tempo real, impressão, entregas, estoque, financeiro. |
| **Workers** | **Nosso** | Eventos dos marketplaces (webhook 99Food, polling iFood 30 s), acknowledgment, sincronização de status, envio de mensagens, conciliação bancária, importação de NF, cálculo de CMV. |
| **Web App (Admin + PDV + KDS)** | **Nosso** (PWA) | Telas internas. Funciona offline no balcão e na cozinha. |
| **Cardápio Digital** | **Nosso** | Evolução do `index.html` atual: carrinho, checkout, Pix online, pedido entra direto no sistema (sem depender do `wa.me`). |
| **Hub da Loja (agente local)** | **Nosso** | Programa leve num mini PC na loja: ponte de impressão térmica (ESC/POS), retransmissor local do KDS e fila offline. |
| **Emissor fiscal** (Focus NFe, Nuvem Fiscal, NFE.io ou PlugNotas) | API terceirizada | NFC-e (se obrigatória) e download de XML de NF de compra pela chave. Não vale construir integração direta com a SEFAZ. |
| **API Pix / Open Finance** (Efí, Inter, Sicoob… / Pluggy) | API terceirizada | Pix com QR dinâmico por pedido + leitura de extrato para conciliação. |
| Typebot, n8n | Pronto (opcional, fase futura) | Fluxos de marketing, automações paralelas. |

### 1.2 Como os módulos conversam

Três formas de comunicação, cada uma com um uso claro:

1. **REST síncrono** (HTTP/JSON): telas → Core; Core → APIs externas (99Food, iFood, Chatwoot, Pix, emissor fiscal).
2. **Webhooks de entrada**: 99Food, Chatwoot, provedor Pix, emissor fiscal e (opcionalmente) iFood chamam `POST /webhooks/<origem>`. Regra de ouro: **gravar o payload cru na tabela `inbound_events`, responder 200 em milissegundos e processar depois na fila.** Assim nada se perde se algo falhar no processamento, e eventos repetidos são ignorados pela chave de idempotência.
3. **Filas + eventos internos** (BullMQ): quando o Core grava um pedido, grava na mesma transação um registro em `outbox_events` (padrão *Transactional Outbox*). Um despachante publica esses eventos na fila e cada consumidor reage: KDS (WebSocket), impressão, financeiro, mensagem ao cliente, baixa de estoque. Se um consumidor falhar, ele tenta de novo sem afetar os outros.

Tempo real para as telas: **WebSocket** (Socket.IO) do Core para PDV/KDS, e do Hub da Loja para o KDS quando estiver offline.

### 1.3 Diagrama da arquitetura

```mermaid
flowchart LR
  subgraph Clientes
    C1[Cliente WhatsApp]
    C2[Cliente Cardápio Web]
    C3[Cliente 99Food / iFood]
    C4[Cliente Balcão]
  end

  subgraph Externos
    META[WhatsApp Cloud API]
    N99[99Food Open Platform]
    IFOOD[iFood Merchant API]
    PIX[API Pix / Banco]
    OF[Open Finance - extrato]
    FISCAL[Emissor NFC-e / DF-e]
  end

  subgraph Nuvem["Nuvem (VPS + Coolify)"]
    CW[Chatwoot]
    API[Core Delivery API<br/>NestJS]
    WK[Workers<br/>BullMQ]
    PG[(PostgreSQL)]
    RD[(Redis)]
    WEB[Web App<br/>Admin / PDV / KDS]
    CARD[Cardápio Digital]
  end

  subgraph Loja["Loja (rede local)"]
    HUB[Hub da Loja<br/>agente local]
    PRN[Impressoras térmicas]
    KDS[TV / tablet KDS]
    PDV[PDV balcão - PWA]
  end

  C1 <--> META <--> CW
  CW -- webhook --> API
  API -- mensagens --> CW
  CW -. Dashboard App .-> WEB
  C2 --> CARD --> API
  C3 --> N99
  C3 --> IFOOD
  N99 -- webhook pedidos --> API
  API -- confirmar/pronto/cardápio --> N99
  WK -- polling 30s + ack --> IFOOD
  API -- confirmar/despachar --> IFOOD
  API <--> PIX
  PIX -- webhook pagamento --> API
  WK --> OF
  API <--> FISCAL
  API <--> PG
  WK <--> PG
  API <--> RD
  WK <--> RD
  API <-- WebSocket --> HUB
  HUB --> PRN
  HUB <--> KDS
  PDV <--> HUB
  PDV <--> API
  C4 --> PDV
```

### 1.4 Módulos do Core (monólito modular)

```
catalog        cardápio, adicionais, preços por canal, mapeamento de itens do iFood
customers      cliente unificado (telefone, iFood, e-mail), endereços, deduplicação
orders         pedido único multicanal, máquina de estados, histórico
kitchen        tickets por praça, KDS, fila de impressão
delivery       zonas e taxas, motoboys, entregas, acerto do motoboy
channels/      canais próprios: whatsapp(chatwoot), cardapio, balcao
marketplaces/  contrato único + adaptadores: food99, ifood, opendelivery (Keeta e outros)
inventory      insumos, fichas técnicas, NF de compra, lotes PEPS, perdas, inventário
finance        contas, regras de taxas, lançamentos, recebíveis, conciliação, DRE
fiscal         NFC-e (se aplicável), certificados
identity       organizações, lojas, usuários, permissões
integration    inbound_events, outbox, credenciais, cursores de sincronização
```

Cada canal é um **adaptador** que traduz o formato externo para o pedido interno. Os marketplaces seguem o contrato da seção 1.6: adicionar Keeta, Rappi ou outro no futuro é escrever um adaptador novo, sem mexer em cozinha ou financeiro.

### 1.5 Máquina de estados do pedido (única para todos os canais)

```mermaid
stateDiagram-v2
  [*] --> CRIADO
  CRIADO --> CONFIRMADO: loja aceita (auto ou manual)
  CRIADO --> CANCELADO
  CONFIRMADO --> EM_PREPARO: cozinha inicia
  EM_PREPARO --> PRONTO
  PRONTO --> SAIU_PARA_ENTREGA: delivery
  PRONTO --> RETIRADO: balcão / retirada
  SAIU_PARA_ENTREGA --> ENTREGUE
  ENTREGUE --> CONCLUIDO
  RETIRADO --> CONCLUIDO
  CONFIRMADO --> CANCELADO
  EM_PREPARO --> CANCELADO
  CONCLUIDO --> [*]
  CANCELADO --> [*]
```

Cada adaptador de marketplace traduz os status do app para essa máquina (tabela `marketplace_status_map`, ver 1.6.1). Exemplo do iFood (códigos de evento do `/events:polling`): `PLC` → CRIADO, `CFM` → CONFIRMADO, `RTP` → PRONTO, `DSP` → SAIU_PARA_ENTREGA, `CON` → CONCLUIDO, `CAN` → CANCELADO (e `CAR`/pedidos de cancelamento tratados como alerta para a loja). A 99Food tem os mesmos momentos (novo, confirmado, pronto, saiu, entregue, cancelado); os nomes exatos vêm da documentação restrita do portal e entram no mapa quando liberarem o acesso. Quando a mudança nasce no nosso sistema (ex.: cozinha marca PRONTO), o adaptador chama a ação correspondente no app de origem.

### 1.6 Marketplaces por adaptadores (99Food primeiro)

A loja vende primeiro pela **99Food**; o iFood vem depois. Por isso o sistema não tem "integração iFood" e sim um **módulo de marketplaces** com um contrato único, e cada app é um adaptador. A ordem de construção é 99Food, depois iFood, depois Open Delivery genérico (que abre Keeta e outros).

#### 1.6.1 O contrato de todo marketplace

Todo adaptador (`apps/worker/src/marketplaces/<canal>/`) implementa a mesma interface. O que um app não oferecer fica marcado em `capabilities` e a tela esconde o botão.

| Função | O que faz |
|---|---|
| `receiveEvents()` | Recebe eventos por **webhook** (`POST /webhooks/marketplace/<canal>`) ou por **polling** (job a cada 30 s). Os dois caminhos gravam em `inbound_events` com a chave de idempotência do app. |
| `verifySignature()` | Confere a assinatura do webhook (cada app tem a sua regra). Evento sem assinatura válida é descartado. |
| `acknowledge()` | Avisa o app que o evento foi recebido, quando o app exige. |
| `fetchOrder()` / `toInternalOrder()` | Busca o pedido completo e traduz para `orders`/`order_items`, usando `external_catalog_links` para achar o produto interno (o "código PDV" cadastrado no app). |
| `confirm()`, `reject()`, `markReady()`, `dispatch()`, `cancel()` | Ações da loja que voltam para o app quando o status muda no KDS ou no PDV. |
| `pushCatalog()`, `setAvailability()` | Envia cardápio, preços e itens esgotados (botão "esgotar em todos os canais"). |
| `setStoreOpen()` / `pause()` | Abre, fecha ou pausa a loja no app (ritmo da cozinha). |
| `fetchSettlements()` | Importa repasses e taxas para a conciliação, quando o app tem API financeira. Sem API, o repasse é casado pelo extrato do banco e pelas taxas cadastradas em `fee_rules`. |

Cada loja liga um marketplace numa linha de `marketplace_connections` (seção 4.7), com o id da loja no app, as credenciais criptografadas, o aceite automático e o status da conexão. Na tela de integrações o dono vê, por canal: conectado ou não, último evento recebido e pedidos do dia.

#### 1.6.2 99Food (prioridade)

Situação pesquisada em 09/12/2026:

- **Existe API oficial.** A 99Food (marca da DiDi no Brasil) tem a **99Food Open Platform** em developer-food.99app.com, com APIs e webhooks de autorização, pedidos, loja e cardápio, ambiente de testes (sandbox) e arquivo yaml dos endpoints. O cadastro de desenvolvedor pede razão social, CNPJ, contato, celular, e-mail e tipo de serviço (Food). A documentação detalhada só abre depois do cadastro aprovado e é confidencial: **não copiar trechos dela para este repositório, que é público**.
- **Seis etapas até produção:** certificação e criação do aplicativo, aplicativo de teste, depuração, teste e aceitação (homologação pela 99), serviço de autorização (a loja autoriza o app no portal da 99) e operação monitorada.
- **Como as integrações existentes funcionam** (pelos guias públicos de integradores): o app recebe `app_id` e `app_secret`; a loja é identificada pelo **ID da Loja** da 99 (Visão Geral → Lojas → Configurações da loja); os pedidos chegam por **webhook** assinado com o `app_secret`; cada produto e adicional precisa do **Código PDV** preenchido no cardápio da 99 (Cardápio → Cardápio da loja → editar item), senão o pedido chega sem o vínculo com o nosso produto. Se o cardápio for enviado pelo sistema, o cardápio que já existe na 99 é substituído na primeira sincronização.
- **Open Delivery:** desde novembro de 2025 a 99Food também opera no padrão **Open Delivery** da Abrasel (eventos por polling, detalhe do pedido e acknowledgment, o mesmo desenho do iFood). Isso dá um segundo caminho caso a API própria demore, e o mesmo adaptador Open Delivery serve depois para a Keeta.
- **Integradores homologados** (lista do portal em 09/12/2026): 88, Agilizone, Bee Food, Cardápio Web, Colibri, EasyAssist, Gula Menu, Husky, LAD Food, Lucro Fácil, Machine, Mistercheff, NFCe Fácil, Nola, Sagres, Sischef (Parseint), T4L Tecnologia, Takeat, Trusted Solutions e Vedas Sistema. Saipos também anuncia integração. Exemplo de custo: o módulo de marketplaces da Cardápio Web custa R$ 29,99/mês. A própria 99 lançou em outubro de 2026 o **Zesto**, um sistema de gestão que já recebe os pedidos da 99Food.
- **Ponto em aberto:** não há confirmação pública de que a 99 aprova o cadastro de **uma loja que integra o próprio sistema** (o portal fala em fornecedores de maquininha, software houses e redes de estabelecimentos). A resposta vem do formulário de cadastro.

**Como fica no sistema:**

- Adaptador `food99`: webhook `POST /webhooks/marketplace/food99` → confere a assinatura → grava em `inbound_events` → responde 200 → worker busca o pedido, traduz e cria no Core → aceite automático ou pelo PDV → ações de status voltam para a 99.
- Como a 99 entrega por webhook, **não depende de polling para manter a loja aberta**. Mesmo assim um job de reconciliação a cada 5 min consulta os pedidos do dia na API (se ela oferecer consulta) para pegar algum webhook perdido.
- Variáveis: `FOOD99_APP_ID`, `FOOD99_APP_SECRET` no `.env` do servidor; `FOOD99_SHOP_ID` vai para `marketplace_connections` da loja.
- **Plano B, se a 99 não aprovar loja única:** (1) entrar pelo Open Delivery com o adaptador `opendelivery`; ou (2) contratar um integrador homologado que repasse os pedidos por API ou Open Delivery para o nosso sistema, com um adaptador `hub`. Nos dois casos cozinha, estoque e financeiro não mudam.
- **Entregadores da 99** (99 Entrega) são outra integração, já desenhada na seção 1.6.5.

#### 1.6.3 iFood (segundo marketplace)

- **Credenciamento:** cadastro no Portal do Desenvolvedor iFood, criação do app e **homologação** (o iFood testa o fluxo antes de liberar produção). Passo a passo no Apêndice A.
- **Autenticação:** OAuth2. Para uso próprio (aplicativo *centralizado*), `client_credentials` gera um token de acesso com validade limitada. O worker guarda o token no Redis e renova antes de expirar.
- **Polling a cada 30 s:** job repetitivo do BullMQ (`every: 30000`) chama `GET /events:polling`. Importante: **o polling contínuo é o que mantém a loja "aberta" no iFood**; se o worker parar, a loja pode fechar sozinha. Por isso:
  - o job tem trava distribuída (só uma instância roda por loja);
  - monitoramento com alerta (ex.: Uptime Kuma ou Healthchecks.io) se passar de 2 minutos sem polling bem-sucedido.
- **Fluxo por evento:** grava em `inbound_events` (chave = id do evento) → `POST /events/acknowledgment` com os ids recebidos → para `PLC`, busca `GET /orders/{id}` com os detalhes → adaptador cria o pedido interno → outbox dispara KDS/impressão/financeiro.
- **Confirmação:** pode ser automática (configurável por loja) ou manual pelo PDV.
- **Webhook:** o iFood também oferece entrega de eventos via webhook. Podemos usar webhook como principal e manter o polling como garantia; o desenho com `inbound_events` aceita os dois sem duplicar.
- **Financeiro iFood:** a API financeira do iFood fornece repasses e detalhamento de comissões/taxas. O worker importa isso diariamente e **ajusta o valor estimado** de cada pedido para o valor real (seção 4.6).
- O cliente iFood que já existe em `apps/worker/src/` (`ifood-client.ts`, `ifood-poller.ts`) passa a morar em `marketplaces/ifood/` atrás do contrato 1.6.1.

#### 1.6.4 99Food × iFood

| | 99Food | iFood |
|---|---|---|
| Portal | developer-food.99app.com (99Food Open Platform) | developer.ifood.com.br |
| Quem pode se cadastrar | Empresa com CNPJ pelo formulário do portal; aprovação pela 99. Loja única integrando o próprio sistema: **a confirmar** | Conta de desenvolvedor com CNPJ; app *centralizado* para as próprias lojas é um caminho previsto |
| Credenciais | `app_id` + `app_secret` por app; ID da Loja por loja | `client_id` + `client_secret`, token OAuth2 |
| Recebimento de pedidos | Webhook assinado (e Open Delivery por polling) | Polling a cada 30 s (webhook opcional) |
| Risco de a loja fechar sozinha | Não depende de polling | Sim, se o polling parar |
| Vínculo do cardápio | Código PDV em cada item no portal da 99, ou envio do cardápio pela API | Código externo no Portal do Parceiro, ou API de catálogo |
| Homologação | Teste e aceitação pela 99 | Homologação pelo iFood |
| Financeiro por API | **A confirmar** na documentação | Sim (API financeira) |
| Documentação | Restrita e confidencial após cadastro | Pública |
| Alternativa sem API própria | Integrador homologado ou Open Delivery | Integrador homologado |

#### 1.6.5 Entregadores terceirizados: iFood Entrega e 99 Entrega

Cada pedido de entrega pode sair com o **motoboy próprio**, o **iFood Entrega** (módulo Shipping, "entrega sob demanda", vale também para pedidos que não vieram do iFood) ou a **99 Entrega**. Os três falam o mesmo idioma dentro do sistema: um status único de entrega (`SOLICITADA → ENTREGADOR_ATRIBUIDO → NA_LOJA → COLETADA → CHEGANDO → ENTREGUE`, mais `CANCELADA` e `FALHOU`), na tabela `deliveries`.

- **Sugestão de quem leva** (`suggestProvider`): motoboy próprio livre vem primeiro; sem ninguém livre, a cotação mais barata que chega na loja dentro do limite (padrão 15 min); se nenhuma chega a tempo, a mais rápida. A loja confirma com um toque.
- **Cotar, solicitar, cancelar e acompanhar:** adaptadores em `apps/worker/src/delivery/` (`ifood-shipping.ts`, `n99-entrega.ts`). Toda solicitação leva chave de idempotência (`entrega-<id do pedido>`), então repetir por queda de internet não chama dois entregadores.
- **Avisos automáticos:** `POST /webhooks/ifood` (assinatura HMAC no cabeçalho `X-IFood-Signature`) e `POST /webhooks/n99?token=…`. A API só grava e responde 200; o worker processa a cada 3 s. Eventos fora de ordem ou repetidos não fazem a entrega voltar para trás.
- **Regra do cliente:** "saiu para entrega" e "chegou na loja" ficam internos. O cliente recebe **um** aviso, quando o entregador entra no raio da loja (padrão 800 m, campo `notify_radius_m`) ou quando o provedor informa que está chegando.
- **Chegada na loja:** o horário em que o entregador chegou (`arrived_store_at`) aparece para o dono, igual ao dos motoboys próprios.
- **Falha:** se ninguém aceitar, o evento `delivery.failed` alerta a loja para escolher outro entregador; a nova tentativa vira outra linha em `deliveries` do mesmo pedido.

**Para ligar (depende do Krizek):**
1. iFood: no Portal do Desenvolvedor, ativar o módulo **Shipping** no mesmo app da Merchant API. As chaves `IFOOD_*` servem para os dois.
2. 99 Entrega: pedir a conta de desenvolvedor. Ela libera Client ID/Secret de teste e a documentação. Para produção a 99 exige passar em 5 testes (cotar, criar, cancelar, consultar e aviso automático), que o adaptador já cobre. Os caminhos da API vêm de `N99_PATH_*`, para ajustar sem mexer no código se a documentação usar outros nomes.
3. Chaves só no `.env` do servidor (ou na futura tela de integrações, criptografadas). Nunca no GitHub: o repositório é público.

### 1.7 WhatsApp: Chatwoot + API Oficial (e por que tirar o Evolution API)

- O Chatwoot tem caixa de entrada nativa para **WhatsApp Cloud API**. O número oficial fica conectado direto nele.
- O Evolution API resolve sobretudo a conexão via Baileys (não oficial, QR code). Com a API Oficial, ele vira uma camada a mais sem benefício. **Recomendação: não usar.** Única exceção: se um dia você quiser um segundo número não oficial para algo secundário.
- **Fluxo:**
  1. Cliente manda mensagem → Meta → Chatwoot.
  2. Chatwoot dispara webhook `message_created` → Core.
  3. Se a conversa está "no bot" (fora do horário de pico humano, primeira mensagem etc.), o Core responde via API do Chatwoot com boas-vindas e **link personalizado do cardápio** (já identificando o cliente pelo telefone).
  4. Atendente humano pode assumir a qualquer momento; dentro da conversa, o *Dashboard App* abre o PDV com o cliente já preenchido para lançar o pedido.
  5. Mudanças de status do pedido geram mensagens automáticas enviadas **pelo Chatwoot**, para o histórico ficar num lugar só. O cliente recebe só três: **recebido**, **está chegando** e **entregue** (ou **pronto para retirar**). A saída para entrega é controle interno e não gera mensagem (ver 1.11).
- **Custos da Meta:** mensagens respondendo ao cliente dentro da janela de 24 h são gratuitas; mensagens iniciadas pela loja usam *templates* aprovados e são cobradas por mensagem (utilidade é barata, marketing é mais caro). Status de pedido logo após o cliente pedir normalmente cai na janela gratuita.

### 1.8 Modo offline da loja

Objetivo: **se a internet cair, o balcão vende, a cozinha vê e a impressora imprime.** Marketplaces e cardápio online param naturalmente (dependem de internet), mas nada do que já entrou se perde.

- **Hub da Loja:** mini PC barato (ou um notebook antigo) ligado na rede da loja, rodando o agente local em Node.js com SQLite.
  - Conecta nas impressoras térmicas (USB ou rede, comandos ESC/POS) e imprime os tickets.
  - Mantém WebSocket com a nuvem quando online; quando offline, ele mesmo distribui os pedidos para o KDS da rede local.
  - Guarda uma cópia do cardápio e da fila de pedidos do dia.
- **PDV e KDS em PWA:** abrem mesmo sem internet (cache do navegador). O PDV cria pedidos com **ID gerado no próprio aparelho (UUID v7)** e número de senha local, salvos no Hub.
- **Sincronização:** quando a internet volta, o Hub envia a fila de pedidos offline para a nuvem. Como o ID foi gerado na origem, reenviar é seguro (idempotente). Pedidos são "só acrescenta", então praticamente não há conflitos.
- Pagamentos offline: dinheiro e maquininha funcionam (a maquininha tem chip próprio). Pix dinâmico depende de internet; no offline, usa Pix estático da loja e marca "a conciliar".

A impressora não precisa ser escolhida agora: o Hub usa drivers intercambiáveis (seção 1.9).

### 1.9 Camada de adaptadores: banco, maquininha, impressora e fiscal

**Decisão:** o sistema **não fica amarrado** a nenhum banco, maquininha, impressora ou emissor fiscal. O núcleo só conhece **contratos genéricos** (interfaces); cada fornecedor é um **adaptador** (driver) que implementa esse contrato. Trocar de banco ou adicionar uma impressora nova é cadastrar/configurar um adaptador, sem mexer em pedidos, cozinha ou financeiro. É o mesmo princípio usado nos canais de venda (seção 1.4).

```mermaid
flowchart LR
  CORE[Núcleo<br/>pedidos, financeiro, cozinha] --> I1[[PixProvider]]
  CORE --> I2[[BankStatementProvider]]
  CORE --> I3[[AcquirerProvider]]
  CORE --> I4[[PrinterDriver]]
  CORE --> I5[[FiscalProvider]]
  I1 --> A1[Efí] & A2[Inter] & A3[Sicoob / Itaú / outros]
  I2 --> B1[API do banco] & B2[Agregador Open Finance] & B3[Importar OFX/CSV]
  I3 --> C1[Stone / Cielo / Rede / Mercado Pago / PagBank...] & C2[Manual: total do dia]
  I4 --> D1[ESC/POS rede TCP 9100] & D2[ESC/POS USB / serial] & D3[Bluetooth] & D4[Impressão do navegador]
  I5 --> E1[Focus NFe / Nuvem Fiscal / NFE.io] & E2[Nenhum - MEI]
```

| Contrato | O que o núcleo pede | Adaptadores previstos | Sempre existe um modo "genérico" |
|---|---|---|---|
| **PixProvider** | criar cobrança com `txid`, consultar, estornar, receber webhook de pagamento | APIs Pix dos bancos (padrão do Banco Central, muito parecido entre bancos: Efí, Inter, Sicoob, Itaú, Santander, BB…) | **Pix estático** (chave + valor) com conciliação pelo extrato |
| **BankStatementProvider** | listar lançamentos de uma conta num período | API do próprio banco; agregador Open Finance (ex.: Pluggy, Belvo) | **Importação de arquivo OFX/CSV** do internet banking |
| **AcquirerProvider** (maquininha) | listar vendas e liquidações (bruto, taxa, líquido, data prevista) | APIs/arquivos de conciliação das adquirentes | **Taxas cadastradas** em `fee_rules` + casamento do crédito do dia no extrato |
| **PrinterDriver** | imprimir um documento (cozinha, via do cliente, entrega) | ESC/POS por rede (porta 9100), USB, serial, Bluetooth | **Impressão pelo navegador** (qualquer impressora instalada no computador) |
| **FiscalProvider** | emitir/cancelar NFC-e, baixar NF-e de compra pela chave | APIs de emissores (Focus NFe, Nuvem Fiscal, NFE.io, PlugNotas) | **Desligado** (situação atual, MEI) + upload manual de XML |

**Impressoras:** quase todas as térmicas de 58 mm e 80 mm do mercado (Epson, Elgin, Bematech, Daruma, Tanca, Knup, genéricas chinesas) falam **ESC/POS**. O sistema gera o ticket num formato próprio (texto, negrito, tamanho, QR code, corte de papel) e o driver traduz para os comandos da impressora. Por loja, você cadastra quantas impressoras quiser, com:
- conexão (IP de rede, USB, serial ou Bluetooth) e largura do papel (58 ou 80 mm, 32 ou 48 colunas);
- página de código/acentuação (perfis prontos por fabricante, com opção de teste);
- **roteamento:** quais praças/tipos de ticket vão para cada impressora (ex.: chapa imprime só lanches; balcão imprime a via do cliente; uma impressora pode receber tudo).

**Configuração por loja:** cada loja escolhe seus adaptadores em `integration_credentials` + uma tabela `store_devices` (impressoras, KDS). Assim a loja 1 pode usar o banco X e a maquininha Y, e a loja 2 outros, sem código novo. Recomendação prática: comece pelos modos genéricos (OFX, taxas cadastradas, ESC/POS por rede) e ligue as APIs específicas conforme os fornecedores forem definidos.

---

### 1.10 Tempos por etapa e gargalos (SLA)

Objetivo: saber **onde o pedido está demorando** e se cada etapa está dentro da média, tanto no delivery quanto no balcão.

**Etapas medidas e quem marca cada uma:**

| Etapa | Começa | Termina | Quem marca o fim |
|---|---|---|---|
| Aceite da cozinha | pedido chega (`created_at`) | `accepted_at` | cozinha toca **Aceitar** no KDS (no balcão pode ser automático) |
| Preparo | `accepted_at` | `ready_at` | cozinha toca **Pronto** no KDS |
| Espera do motoboy (delivery) | `ready_at` | `picked_up_at` | motoboy toca **Peguei** no app ou lê o **QR code do ticket** |
| Rota até o cliente (delivery) | `picked_up_at` | `delivered_at` | motoboy toca **Entreguei** (com horário e localização) |
| Entrega ao cliente (balcão/retirada) | `ready_at` | `delivered_at` | balcão chama a senha e toca **Entregue** |

- **App do motoboy:** login por telefone, lista dos pedidos prontos, botões *Peguei* e *Entreguei* e a rota no mapa. O QR code impresso no ticket abre o pedido direto, para o motoboy não esquecer de marcar.
- **Rastreio em tempo real (estilo iFood):** enquanto o motoboy está com um pedido, o app envia a posição a cada 5 a 10 segundos. O dono vê todos no mapa (painel e celular), com rota, distância e previsão de chegada.
  - **O que o cliente vê:** a saída para entrega **não** aparece para o cliente, para não gerar ansiedade nem mensagens de "cadê meu pedido". Ele vê "Preparando seu pedido" com a janela de chegada até o motoboy entrar no **raio de aviso** (ajustável pelo dono, padrão 800 m). Nesse momento recebe "Seu pedido está chegando!" no WhatsApp e passa a ver o mapa. O cálculo usa a posição do motoboy contra o endereço do pedido, no servidor.
  - **Por que app instalado e não só PWA:** o navegador do celular para de mandar localização quando a tela apaga ou o motoboy troca de app (no iPhone isso é garantido). Para rastrear de verdade, o app do motoboy é feito em **React Native (Expo)**, aproveitando o mesmo TypeScript do resto do sistema, com localização em segundo plano. Primeiro Android (a maioria dos motoboys); a PWA continua como reserva, funcionando com a tela ligada.
  - **Publicação:** Android pela Play Store (taxa única de US$ 25) ou instalação direta do arquivo; iPhone pela App Store (US$ 99 por ano), só se houver motoboy com iPhone.
  - **Mapa e rota:** MapLibre com mapas do OpenStreetMap (sem custo por acesso) e cálculo de rota por OSRM/OpenRouteService; Google Maps fica como opção paga.
  - **Como trafega:** a posição chega pela API, a última fica no Redis e vai por WebSocket para o painel e para a página do cliente; o histórico fica em `courier_locations`.
  - **Privacidade (LGPD):** só rastreia entre *Peguei* e *Entreguei* (ou a volta para a loja), com aviso e aceite no primeiro uso; fora do turno, nada é coletado. Histórico de posições guardado por 30 dias.
  - **iFood Entrega:** quando o entregador é do iFood, mostramos o status que a API do iFood envia; a posição dele fica no app do iFood.
- **iFood Entrega:** os horários de coleta e entrega vêm dos eventos do próprio iFood, sem toque do motoboy.
- **Pedido do iFood com aceite automático:** o tempo de aceite passa a medir até a cozinha visualizar o pedido no KDS.
- Cada mudança fica em `order_status_history` (quem, quando, de qual aparelho), e os horários principais ficam em colunas do pedido para os relatórios serem rápidos.

**Metas:** tabela `service_targets` com a meta em minutos por loja, tipo de pedido (delivery, balcão, retirada), etapa e, opcionalmente, faixa de horário (ex.: preparo de 15 min normal e 18 min no pico de sexta). Cada etapa fica **verde** (dentro da meta), **laranja** (até 20% acima) ou **vermelha** (mais que isso).

**O que o painel mostra (tela "Tempos e gargalos"):**
- média de cada etapa contra a meta e o percentual de pedidos dentro dela;
- barra "para onde vai o tempo" (quanto do tempo total cada etapa consome);
- tempo total por horário, empilhado por etapa, com a linha da meta, para ver em que hora o gargalo aparece;
- pedidos mais demorados com a etapa culpada destacada;
- uma frase automática apontando o maior gargalo (ex.: "espera do motoboy entre 20h e 22h");
- tempos por motoboy e por cozinheiro/turno, para acompanhamento;
- alerta em tempo real no KDS e no painel quando um pedido passa da meta numa etapa.

### 1.11 Recursos de operação e crescimento

Recursos que entram no núcleo, desenhados junto com o protótipo:

| Recurso | Como funciona | Peças técnicas |
|---|---|---|
| **Acompanhamento do pedido pelo cliente** | Ao confirmar, o cliente recebe no WhatsApp um link com a linha do tempo do pedido (recebido, aceito, em preparo, saiu com o motoboy, entregue), previsão de chegada e, na rua, a posição do motoboy. Reduz as mensagens de "cadê meu pedido?". | página pública por `tracking_token` (sem login), atualizada por WebSocket; posição vinda do app do motoboy |
| **Fechamento de caixa** | Abertura com troco inicial, sangrias e suprimentos com PIN de gerente, e no fim do turno a conferência do dinheiro contado contra o esperado, mais a maquininha e o Pix. A diferença fica registrada e vai para o financeiro. | `cash_sessions`, `cash_movements`, ligação com `financial_entries` |
| **Esgotar em todos os canais** | Um botão no cadastro pausa o item no iFood, no cardápio próprio e no PDV ao mesmo tempo. O item também esgota sozinho quando um insumo obrigatório da ficha técnica zera, e volta quando entra uma nota de compra. | `product_availability`, evento `availability.changed`, adaptador iFood (API de catálogo) |
| **Lista de compras automática** | Para cada insumo: estoque atual, mínimo e consumo médio dos últimos dias, projetado até a próxima compra. O sistema sugere a quantidade e monta o pedido por fornecedor para enviar pelo WhatsApp. | `purchase_suggestions`, `purchase_orders`, envio por template no WhatsApp |
| **Ritmo da cozinha** | O tempo prometido ao cliente se ajusta ao tamanho da fila. Acima de um limite configurável de pedidos em preparo, o iFood é pausado automaticamente por alguns minutos e reaberto depois. | cálculo a partir da fila e das médias da seção 1.10; API de interrupções da loja no iFood |
| **Fidelidade e campanhas** | Cashback nos pedidos dos canais próprios, cupons e campanhas automáticas no WhatsApp ("sumido há 30 dias", aniversário), com medição de quantos voltaram e quanto faturaram. Objetivo: tirar pedidos do iFood e levar para o cardápio próprio, sem comissão. | `loyalty_ledger`, `coupons`, `campaigns`, `campaign_sends` (templates de marketing da Meta, com consentimento) |
| **Avaliação depois da entrega** | Mensagem no WhatsApp com nota de 1 a 5. Nota baixa vira alerta para o dono responder pessoalmente. | `reviews` ligado a pedido, canal, motoboy e tempos |
| **Equipe e convites** | O dono cadastra o funcionário com nome, celular e função; a pessoa recebe um convite no WhatsApp e cria o próprio PIN. Desativar mantém o histórico. | `users`, `store_users`, `user_invites` |

---

### 1.12 Ponto e RH dos funcionários

Cada funcionário tem a sua área (no celular dele ou no aparelho da loja) com **Meu ponto** e **Minha escala**. Horas trabalhadas, banco de horas, atrasos e métricas **não aparecem para o funcionário**: só o dono vê. Esse acesso não pode ser liberado para gerente ou outro cargo.

**Registros do dia.** Todo funcionário registra **entrada** e **saída**, inclusive os motoboys (a entrada do motoboy é a **chegada na loja**, e o dono vê a que horas cada motoboy chegou contra a escala). Quem abre e fecha a loja (caixa ou gerente, conforme o cargo) registra também **abertura da loja** e **fechamento da loja**. Assim o dono sabe a que horas cada um chegou, a que horas a loja abriu, a que horas fechou e quando cada um foi embora.

**Só bate dentro da loja.** O registro só é aceito quando o aparelho prova que está na loja:

| Verificação | Como funciona | Padrão |
|---|---|---|
| Distância (GPS) | o celular precisa estar dentro do raio da loja (ajustável, padrão 80 m) | ligado |
| Wi‑Fi da loja | o celular precisa estar conectado à rede da loja (o Hub da Loja confirma o aparelho na rede local) | ligado |
| Aparelho autorizado | cada pessoa cadastra o próprio celular uma vez; o tablet do balcão também serve | ligado |
| Selfie | foto no momento do registro, para ninguém bater pelo colega | opcional |

Fora da loja, o botão fica bloqueado e a **tentativa é registrada** para o gestor (quem, quando, a que distância). O GPS sozinho pode ser falsificado; por isso o padrão combina GPS com a rede da loja.

**Garantias.** Ninguém apaga um registro. Correções são pedidas pelo funcionário e aprovadas ou recusadas pelo gestor, e ficam anotadas (quem pediu, quem aprovou, quando). Cada registro gera um comprovante enviado no WhatsApp do funcionário (o app mostra só que o registro foi feito; totais de horas ficam com o dono). No fim do mês o sistema gera o espelho de ponto em PDF.

**Visão do dono** (painel e celular, só o dono): quem está no turno, atrasos contra a escala, horário de abertura e fechamento da loja por dia, horas e horas extras da semana, tentativas bloqueadas e correções pendentes. Pedidos de correção aparecem em "Precisa de você".

> Registro de ponto eletrônico tem regras próprias na legislação trabalhista. O sistema guarda os dados de forma íntegra e gera o espelho; como usar isso (e qualquer obrigação legal) é decisão do gestor com o contador.

Tabelas: `time_clock_entries` (id, store_id, user_id, tipo: entrada, abertura_loja, fechamento_loja, saída; registrado_em, lat, lng, distância_m, wifi_ok, device_id, selfie_url, status: aceito ou bloqueado), `time_clock_adjustments` (entry_id ou dia, pedido_por, motivo, novo_horário, decidido_por, decisão, decidido_em), `work_schedules` (user_id, dia, início, fim), `store_geofence` (store_id, lat, lng, raio_m, wifi_ssid/bssid).

### 1.13 Gestão do cardápio e do site pelo dono

Tudo o que hoje se faz no painel da OlaClick passa a ser feito no nosso sistema, pelo celular ou pelo computador, sem depender de programador:

- **Produtos:** criar, editar nome, descrição, preço (e preço diferente no iFood), categoria e em quais canais aparece; ligar/desligar (esgotado) em todos os canais de uma vez.
- **Fotos:** adicionar ou trocar a foto direto da galeria ou da câmera do celular. O servidor gera versões leves em WebP (150, 400 e 800 px) e o cardápio usa a do tamanho certo.
- **Categorias:** criar, renomear, ordenar (setas, sem arrastar) e esconder.
- **Site:** trocar banner e logo, frase de boas-vindas, faixa de aviso no topo e cor de destaque; botão "Publicar alterações".
- **Horários e bairros:** horário por dia da semana, "hoje fechado" para imprevistos, bairros com taxa e tempo de entrega.

**Onde ficam as imagens:** num armazenamento de arquivos compatível com S3 (ex.: Cloudflare R2, que não cobra pela saída de dados), servido por CDN. As imagens atuais (logo, banner e fotos dos produtos) são **resgatadas da OlaClick** para `assets/img/` no repositório e depois importadas para esse armazenamento; o site deixa de depender da OlaClick antes do cancelamento.

Tabelas: `product_images` (id, product_id, chave_original, variações 150/400/800, criado_por, criado_em), `site_settings` (store_id, banner_image_id, logo_image_id, frase, aviso_ativo, aviso_texto, cor_destaque, publicado_em), `store_hours` (store_id, dia_semana, abre, fecha), `store_closures` (store_id, data, motivo). Toda alteração entra no `audit_log`.

## 2. Stack tecnológica

### 2.1 Backend

| Item | Escolha | Observação |
|---|---|---|
| Runtime | Node.js 22 LTS + TypeScript | |
| Framework | **NestJS** | Estrutura de módulos bem definida, ótimo para manter organizado com IA gerando código; injeção de dependência facilita testes. |
| ORM / migrations | **Prisma** | Esquema legível, migrations versionadas. Para consultas pesadas de estoque/financeiro, SQL direto via `$queryRaw` dentro de transações. |
| Validação / contratos | **Zod** em pacote compartilhado | Os mesmos esquemas validam API e formulários. |
| Filas | **BullMQ + Redis** | Jobs repetitivos (polling 30 s), retentativa com backoff, painel Bull Board. |
| Tempo real | Socket.IO | KDS, PDV, alertas de pedido novo. |
| Autenticação | JWT + papéis (dono, gerente, caixa, cozinha, atendente, motoboy) | Detalhes na seção 2.7. |

### 2.2 Frontend

| App | Escolha |
|---|---|
| Admin + PDV + KDS | **React + Vite + TypeScript**, PWA (funciona offline), TanStack Query, Tailwind + shadcn/ui com o tema da marca, Recharts para gráficos |
| Cardápio digital | React + Vite (mesmo stack), reaproveitando o visual do `index.html` atual |
| Hub da Loja | Node.js + SQLite (`better-sqlite3`) + biblioteca ESC/POS |

### 2.3 Organização do código (monorepo)

```
apps/
  api/          Core Delivery (NestJS)
  worker/       Workers BullMQ (mesmo código de domínio, processo separado)
  web/          Admin, PDV, KDS (PWA)
  cardapio/     Cardápio digital público
  hub/          Agente local da loja
  motoboy/      App do motoboy (React Native/Expo): Peguei / Entreguei, GPS ao vivo, rota, acerto
packages/
  shared/       Tipos, esquemas Zod, enums de status, utilitários de dinheiro
  ui/           Design system: cores, fontes, componentes e gráficos da marca
  db/           Esquema Prisma e migrations
infra/
  docker-compose.yml   ambiente local completo
  coolify/             configuração de deploy
```

Ferramentas: pnpm workspaces, Turborepo, Vitest, Playwright, ESLint/Prettier, GitHub Actions para testes.

### 2.4 Regras técnicas que valem para tudo

- **Dinheiro sempre em centavos (inteiro)**, nunca `float`.
- **Quantidades de estoque** em `numeric(14,4)` na unidade base do insumo (g, ml, un).
- Toda tabela de negócio tem `store_id`, `created_at`, `updated_at`.
- Todo evento externo tem chave de idempotência.
- Credenciais (99Food, iFood, Meta, banco, certificado A1) criptografadas no banco; nunca no Git.
- Datas em UTC no banco, exibidas em `America/Sao_Paulo`.
- LGPD: dados de cliente com finalidade clara, opção de exclusão/anonimização.

### 2.5 Infraestrutura: o que é "nuvem gerenciada" e opções econômicas

**Em termos simples:**

- **Servidor próprio:** um computador na loja ou na sua casa rodando o sistema. Se cair a luz ou a internet, o sistema cai. Não recomendado como servidor principal.
- **VPS (servidor virtual alugado):** você aluga um "computador" num datacenter que fica ligado 24/7. Você (ou uma ferramenta) instala e atualiza o que roda nele. Barato e flexível.
- **Nuvem gerenciada / PaaS:** você só envia o código e o provedor cuida do servidor, atualizações, escala e às vezes backup. Mais cômodo, porém costuma custar mais conforme o uso cresce.

O **Coolify** é um meio-termo: um painel gratuito que você instala na VPS e que dá a experiência de nuvem gerenciada (deploy pelo GitHub com um clique, HTTPS automático, backups agendados do banco, reinício automático de serviços). Nenhuma das opções exige você online.

**Opções (valores estimados, conferir no momento da contratação; câmbio e promoções mudam):**

| Opção | Como fica | Custo estimado/mês | Prós | Contras |
|---|---|---|---|---|
| **A. VPS 8 GB + Coolify** (Hostinger KVM 2 em São Paulo, Hetzner, Contabo, Vultr SP) — **recomendada** | Tudo num servidor: Core, workers, Postgres, Redis, Chatwoot | R$ 60 a R$ 150 | Mais barato, previsível, Chatwoot cabe junto | Você cuida de atualizações do sistema (Coolify ajuda bastante) |
| B. PaaS (Railway ou Render) + Postgres gerenciado | Cada serviço vira um "app" no painel | US$ 40 a US$ 90 (R$ 220 a R$ 500) | Zero manutenção de servidor | Chatwoot pesa no consumo; custo cresce com uso |
| C. Híbrido: Supabase (Postgres) + Railway (apps) + VPS pequena (Chatwoot) | Banco gerenciado com backup automático | ~R$ 250 a R$ 400 | Banco muito seguro | Mais peças, mais contas para gerenciar |

Observação: o plano gratuito do Supabase pausa projetos parados e não serve para algo 24/7 crítico; seria preciso o plano pago.

**Recomendação:** Opção A, com:
- VPS de 4 vCPU / 8 GB RAM (o Chatwoot sozinho usa 2 a 3 GB);
- backup diário do Postgres para um storage externo (Cloudflare R2 ou Backblaze B2, centavos por mês);
- Cloudflare gratuito na frente (DNS, HTTPS, proteção);
- monitor externo gratuito (UptimeRobot ou Healthchecks.io) avisando no seu WhatsApp/Telegram se os eventos dos marketplaces (webhook da 99Food, polling do iFood) ou a API pararem.

Total estimado com tudo, inclusive domínio e backups: **R$ 100 a R$ 200/mês**, fora custos de Meta, emissor fiscal e taxas bancárias.

**Dimensionamento (pergunta 1):** o volume de pedidos **não muda o desenho**, só o tamanho do servidor. Este plano assume loja pequena/média, até ~300 pedidos/dia (picos de ~60 pedidos/hora em sexta e sábado). Uma única VPS de 8 GB aguenta folgadamente esse volume, e também as primeiras lojas novas.

### 2.6 Identidade visual, telas e dashboards

**Decisão:** todas as telas (cardápio, painel do dono, PDV, KDS, financeiro) seguem **a identidade do Seu Alves** que já existe no cardápio atual, com um **design system único** (`packages/ui`) compartilhado por todos os apps. Muda a cor ou a fonte num lugar só e tudo acompanha.

#### Identidade (tirada do cardápio atual)

| Token | Cor | Uso |
|---|---|---|
| `base` | `#0F0F0F` | fundo principal (tema escuro) |
| `surface` / `surface2` | `#18181B` / `#202024` | cartões, painéis, tabelas |
| `gold` (soft / deep) | `#F59E0B` (`#FBBF24` / `#D97706`) | cor de destaque: botões principais, número mais importante, série principal dos gráficos |
| `wine` (deep) | `#7A1F1F` (`#5A1616`) | bordô da marca: cabeçalhos, selos, detalhes |
| `cream` (deep) | `#F5E9D7` (`#E7D2B3`) | bege da marca: textos de destaque sobre escuro, tema claro do financeiro |

- **Fontes:** *Plus Jakarta Sans* (títulos e números grandes) + *Inter* (textos e tabelas). Números financeiros com algarismos tabulares, para alinhar colunas.
- **Logo:** hoje está hospedado no servidor da OlaClick. Ele será copiado para o nosso próprio armazenamento já na Fase 0, para não sumir quando a OlaClick for cancelada.
- **Temas:** escuro como padrão (PDV e KDS ficam mais legíveis na cozinha e cansam menos a vista); tema claro opcional para o financeiro e relatórios impressos.
- **Cores com significado fixo, separadas da marca:** verde = ok/pago, laranja = atenção, vermelho = atrasado/erro. O dourado da marca **não** é usado como alerta, para não confundir.
- **Cores fixas por canal** em todos os gráficos: Balcão (creme), Cardápio próprio (dourado), WhatsApp (verde), 99Food (amarelo claro, distinto do dourado), iFood (vermelho). Bate o olho e já sabe de qual canal é.

#### Princípios de tela (limpo e visual)

1. **Uma tela, uma pergunta:** "como está o dia?", "quanto lucrei?", "o que está acabando?". Nada de telas com tudo ao mesmo tempo.
2. **No máximo 4 ou 5 indicadores no topo**, com número grande, comparação ("+12% vs. sexta passada") e minigráfico.
3. **Gráfico antes de tabela;** a tabela fica um clique abaixo para quem quiser detalhe.
4. **Celular primeiro para o dono:** o painel funciona no celular para acompanhar de qualquer lugar. PDV e KDS são pensados para tablet/TV com botões grandes.
5. **Tempo real:** pedidos, faturamento do dia e alertas atualizam sozinhos (WebSocket), sem recarregar.
6. **Filtros sempre no mesmo lugar:** período, canal e loja (já pronto para multi-loja).

#### Biblioteca de gráficos

**Recharts** (React, simples, combina com Tailwind) com componentes de dashboard no estilo **Tremor** (cartões de KPI, barras, donut, sparklines), todos com as cores da marca. Para o mapa de calor de entregas: **MapLibre** (mapas gratuitos, sem custo de Google Maps).

#### Telas e gráficos previstos

| Tela | O que mostra | Gráficos |
|---|---|---|
| **Painel do dia** (tela inicial) | faturamento, pedidos, ticket médio, lucro estimado, tempo médio de preparo; pedidos em andamento; alertas | KPIs com sparkline, barras de pedidos por hora (pico), donut de faturamento por canal, minikanban de status |
| **Financeiro / DRE** | quanto entrou, quanto saiu e para onde foi | **cascata** (receita bruta → taxas → CMV → entrega → lucro), linha faturamento × lucro por dia, margem por canal, taxas pagas por canal, fila "a conciliar" |
| **Produtos** | o que vende e o que dá lucro | ranking curva ABC, **matriz margem × volume** (bolhas: estrelas, carros-chefe com margem baixa, itens a rever), CMV % por produto |
| **Estoque** | o que está acabando e quanto custa | barras de nível até o mínimo, lotes perto do vencimento, evolução do custo de cada insumo (ex.: preço do pão subindo), valor parado em estoque |
| **Desperdício** | o que estragou e quanto custou | perdas por motivo e por insumo, valor perdido no mês × meta, tendência semanal |
| **Entregas** | de onde vêm os pedidos e quanto custa entregar | **mapa de calor por bairro**, tempo médio de entrega, custo por entrega, acerto de cada motoboy |
| **Clientes** | quem compra e quem sumiu | novos × recorrentes, frequência, top clientes, lista de "sumidos há 30 dias" para campanha no WhatsApp |
| **MEI** | quanto falta para o teto anual | medidor (gauge) com projeção de quando o teto será atingido |
| **KDS (cozinha)** | fila de preparo | cartões grandes legíveis a 2 m, cor muda com o tempo de espera (verde → laranja → vermelho), ícone do canal |
| **PDV (balcão)** | venda rápida | grade de produtos com foto, botões grandes, adicionais em um toque, total sempre visível |

#### Esboço do Painel do dia

```
┌───────────────────────────────────────────────────────────────────┐
│  SEU ALVES        Hoje ▾   Todos os canais ▾   Loja Vila Kosmos ▾ │
├──────────────┬──────────────┬──────────────┬──────────────────────┤
│ Faturamento  │ Pedidos      │ Ticket médio │ Lucro estimado       │
│ R$ 3.480     │ 92           │ R$ 37,80     │ R$ 1.120  (32%)      │
│ ▲ 12% ╱╲╱▔   │ ▲ 8%  ╱╲_╱▔  │ ▲ 3%  ▔╲╱▔   │ ▲ 9%  _╱╲╱▔          │
├──────────────┴──────────────┴────┬─────────┴──────────────────────┤
│ Pedidos por hora                 │ Faturamento por canal          │
│        ▆                         │        ◔  iFood       41%      │
│     ▃ ▇ █ ▅                      │           Cardápio    27%      │
│  ▁ ▄ █ █ █ █ ▃ ▁                 │           WhatsApp    19%      │
│ 18  19  20  21  22  23           │           Balcão      13%      │
├──────────────────────────────────┼────────────────────────────────┤
│ Em andamento                     │ Alertas                        │
│ Novos 3 · Preparo 7 · Prontos 2  │ ⚠ Pão brioche: 18 un (mín 40)  │
│ Saiu p/ entrega 5                │ ⚠ 2 recebíveis a conciliar     │
└──────────────────────────────────┴────────────────────────────────┘
```
(números ilustrativos)

### 2.7 Login e permissões por funcionário

Cada pessoa tem o **próprio acesso**. Isso permite saber quem aceitou, preparou, vendeu, deu desconto ou cancelou, e mostrar a cada um só as telas da sua função.

**Duas formas de entrar:**

| Quem | Onde | Como entra |
|---|---|---|
| Equipe da loja (caixa, cozinha, atendente) | tablet do KDS, computador do PDV (aparelhos compartilhados) | toca no próprio nome e digita um **PIN de 4 números**; "Trocar usuário" na troca de turno; bloqueio automático após inatividade no PDV |
| Dono e gerentes | qualquer lugar (celular, computador) | **e-mail ou celular + senha**, com código de confirmação no WhatsApp ao entrar de um aparelho novo |
| Motoboy | app do motoboy no celular dele | celular + código recebido no WhatsApp (sem senha para decorar) |

Os aparelhos da loja (PDV, KDS) são **cadastrados** uma vez pelo dono (`store_devices`). Só nesses aparelhos o login por PIN funciona, então um PIN vazado não dá acesso de fora da loja.

**Permissões por papel (padrão, ajustáveis):**

| Tela | Dono | Gerente | Caixa | Atendente | Cozinha | Motoboy |
|---|:-:|:-:|:-:|:-:|:-:|:-:|
| Painel do dia, Tempos | ✓ | ✓ | | | | |
| PDV, Pedidos | ✓ | ✓ | ✓ | ✓ | | |
| Cozinha (KDS) | ✓ | ✓ | ✓ | | ✓ | |
| Financeiro, Integrações | ✓ | | | | | |
| Produtos, Estoque, Entregas | ✓ | ✓ | | | | |
| Clientes | ✓ | ✓ | | ✓ | | |
| App do motoboy | | | | | | ✓ |

Ações sensíveis pedem o PIN de um gerente na hora, mesmo para quem está logado: cancelar pedido, dar desconto acima de um limite, estornar pagamento e ajustar estoque. Tudo isso fica no `audit_log`.

Tabelas envolvidas: `users` (com `pin_hash` além de `senha_hash`), `store_users` (papel por loja), `role_permissions` (permissões ajustáveis por papel), `user_sessions` (aparelho, início e fim do turno), `audit_log`.

---

## 3. Fluxo de dados (pedido → cozinha → financeiro)

### 3.1 Visão geral por canal

```mermaid
flowchart TD
  subgraph Entrada
    W[WhatsApp<br/>atendente lança no PDV<br/>via Chatwoot]
    CD[Cardápio próprio<br/>checkout web]
    N9[99Food<br/>webhook]
    IF[iFood<br/>polling 30s / webhook]
    BC[Balcão<br/>PDV online ou offline]
  end

  W --> AD[Adaptador do canal]
  CD --> AD
  N9 --> IE[(inbound_events<br/>idempotência)]
  IF --> IE
  IE --> AD
  BC --> AD

  AD --> CUS[Resolver cliente unificado<br/>telefone / id no marketplace]
  CUS --> ORD[(orders + order_items<br/>preço e taxas congelados)]
  ORD --> OB[(outbox_events)]

  OB --> Q{{Fila BullMQ}}
  Q --> K[KDS em tempo real<br/>tickets por praça]
  Q --> P[Impressão<br/>Hub da Loja ESC/POS]
  Q --> MSG[Mensagem ao cliente<br/>via Chatwoot]
  Q --> FIN[Financeiro<br/>receita, taxas, recebíveis]
  Q --> EST[Estoque<br/>baixa PEPS ao concluir]

  K --> ST[Status: preparo → pronto → saiu → entregue]
  ST --> SYNC[Sincroniza status<br/>marketplace / cliente]
  ST --> ENT[Entrega: motoboy próprio,<br/>99 Entrega ou iFood Entrega]
  ENT --> FIN
  EST --> CMV[CMV real por item]
  CMV --> FIN
  FIN --> CON[Conciliação<br/>Pix / Open Finance / repasses 99Food e iFood]
  CON --> DRE[DRE por canal<br/>lucro líquido real]
```

### 3.2 Sequência detalhada: pedido de marketplace

A 99Food segue a mesma sequência, trocando o polling pelo webhook: a 99 chama `POST /webhooks/marketplace/food99`, a API confere a assinatura, grava em `inbound_events` e responde 200; do passo "buscar o pedido" em diante é igual. Abaixo, o exemplo do iFood, que tem mais passos.


```mermaid
sequenceDiagram
  autonumber
  participant IF as iFood API
  participant WK as Worker iFood
  participant DB as PostgreSQL
  participant API as Core
  participant Q as Fila (BullMQ)
  participant HUB as Hub da Loja
  participant KDS as KDS / Impressora
  participant FIN as Financeiro
  participant EST as Estoque

  loop a cada 30 s
    WK->>IF: GET /events:polling (token OAuth2)
    IF-->>WK: [eventos]
    WK->>DB: grava inbound_events (ignora repetidos)
    WK->>IF: POST /events/acknowledgment
  end
  WK->>IF: GET /orders/{id} (evento PLC)
  IF-->>WK: detalhes (itens, cliente, pagamento, descontos)
  WK->>API: adaptador iFood → criar pedido
  API->>DB: transação: cliente, pedido, itens, pagamento, outbox
  API->>IF: POST /orders/{id}/confirm (auto ou via PDV)
  Q-->>HUB: order.confirmed
  HUB->>KDS: mostra no KDS + imprime ticket
  Q-->>FIN: lança receita bruta, comissão estimada, taxa pagto online, cupom (quem pagou)
  KDS->>API: PRONTO
  API->>IF: POST /orders/{id}/readyToPickup ou /dispatch
  API->>DB: status CONCLUIDO (evento CON)
  Q-->>EST: explode ficha técnica → consome lotes PEPS
  EST->>DB: inventory_movements + custo real (CMV)
  EST-->>FIN: lança CMV do pedido
  Note over FIN: D+N: repasse iFood importado da API financeira<br/>→ recebível conciliado, comissão real ajustada
```

### 3.3 Sequência detalhada: pedido do WhatsApp / cardápio próprio

```mermaid
sequenceDiagram
  autonumber
  participant CL as Cliente
  participant META as WhatsApp Cloud API
  participant CW as Chatwoot
  participant API as Core
  participant PIX as API Pix (banco)
  participant Q as Fila
  participant HUB as Hub / KDS
  participant FIN as Financeiro

  CL->>META: "Oi, quero pedir"
  META->>CW: mensagem
  CW->>API: webhook message_created
  API->>CW: resposta automática + link do cardápio (cliente identificado)
  CW->>META: envia
  META->>CL: link
  CL->>API: checkout no cardápio (itens, endereço, Pix)
  API->>API: valida zona de entrega e calcula taxa
  API->>PIX: cria cobrança Pix dinâmica (txid = pedido)
  PIX-->>CL: QR Code / copia e cola
  CL->>PIX: paga
  PIX->>API: webhook pagamento confirmado
  API->>API: pedido CONFIRMADO + recebível já conciliado
  Q-->>HUB: KDS + impressão
  Q-->>CW: "Pedido confirmado! Previsão 40 min"
  Q-->>FIN: receita bruta canal Cardápio, tarifa Pix, taxa de entrega
  Note over CW,API: Alternativa: atendente assume a conversa e lança o pedido<br/>pelo Dashboard App (PDV embutido no Chatwoot) → canal WhatsApp Direto
```

### 3.4 Lançamento financeiro de um pedido (exemplo numérico ilustrativo)

Pedido iFood de R$ 80,00 (itens R$ 72 + entrega R$ 8), cupom de R$ 10 bancado pela loja, pago online, entregue por motoboy próprio:

| Lançamento | Valor | Origem |
|---|---|---|
| Receita bruta de produtos | + R$ 72,00 | pedido |
| Receita de taxa de entrega | + R$ 8,00 | pedido |
| Desconto (cupom bancado pela loja) | − R$ 10,00 | pedido (`discount_funded_by = loja`) |
| Comissão iFood (ex.: 12% sobre base do plano) | − R$ 8,40 | `fee_rules` (estimado) → ajustado pelo repasse |
| Taxa de pagamento online iFood | − R$ 2,24 | `fee_rules` → ajustado |
| Custo do motoboy (por entrega) | − R$ 7,00 | `deliveries` |
| CMV (PEPS, lotes consumidos) | − R$ 24,30 | `inventory_movements` |
| **Lucro de contribuição do pedido** | **= R$ 28,06** | |

Percentuais e bases de cálculo do iFood variam por plano e contrato; ficam configuráveis em `fee_rules` e são corrigidos pelo valor real do repasse.

---

## 4. Modelagem inicial do banco de dados

Convenções: chaves primárias `uuid` (v7, ordenável), dinheiro em centavos `bigint` (sufixo `_cents`), quantidades `numeric(14,4)`, `store_id` em toda tabela de negócio.

### 4.1 Organização e acesso

| Tabela | Campos principais |
|---|---|
| `organizations` | id, nome, cnpj, regime_tributario |
| `stores` | id, organization_id, nome, endereço, lat/lng, fuso, horários, config (auto-aceite, tempo de preparo) |
| `users` | id, nome, e-mail, telefone, senha_hash, pin_hash (login rápido na loja), ativo |
| `store_users` | user_id, store_id, papel (dono, gerente, caixa, cozinha, atendente, motoboy) |
| `role_permissions` | store_id, papel, permissão (tela ou ação, ex.: `pedido.cancelar`, `desconto.acima_limite`) |
| `user_sessions` | id, user_id, store_device_id, início, fim, motivo do fim (saiu, troca de usuário, inatividade) |

### 4.2 Catálogo

| Tabela | Campos principais |
|---|---|
| `categories` | id, store_id, nome, ordem, ativo |
| `products` | id, store_id, category_id, nome, descrição, foto, preço_base_cents, praça_kds, ativo |
| `option_groups` | id, store_id, nome ("Adicionais", "Ponto da carne"), min, max |
| `options` | id, option_group_id, nome, preço_cents, ativo |
| `product_option_groups` | product_id, option_group_id, ordem |
| `channel_prices` | product_id ou option_id, canal, preço_cents (ex.: preço maior na 99Food ou no iFood) |
| `external_catalog_links` | store_id, canal, entidade (produto/opção), id_interno, id_externo (o "código PDV" cadastrado no app) |
| `delivery_zones` | id, store_id, nome/bairro, tipo (bairro, raio, polígono), geometria, taxa_cents, tempo_estimado |

### 4.3 Clientes unificados

| Tabela | Campos principais |
|---|---|
| `customers` | id, organization_id, nome, telefone_e164, cpf (opcional), aceita_marketing, primeiro_pedido_em, total_pedidos |
| `customer_identities` | customer_id, tipo (whatsapp, food99, ifood, email, chatwoot_contact), valor_externo — único por tipo |
| `customer_addresses` | id, customer_id, logradouro, número, complemento, bairro, cidade, referência, lat/lng |

O telefone é a chave principal de unificação. Clientes de marketplace muitas vezes chegam com telefone mascarado; nesse caso ficam ligados pelo id do app (99Food ou iFood) e podem ser mesclados depois.

### 4.4 Pedidos, cozinha e entregas

| Tabela | Campos principais |
|---|---|
| `orders` | id, store_id, número_curto (senha do dia), canal (`FOOD99`, `IFOOD`, `CARDAPIO`, `WHATSAPP`, `BALCAO`, `OLACLICK`…; marketplaces novos entram como novo valor, sem coluna nova), id_externo, número_externo, tipo (entrega, retirada, mesa, balcão), status, customer_id, endereço (snapshot), subtotal_cents, taxa_entrega_cents, desconto_loja_cents, desconto_marketplace_cents, total_cents, troco_para_cents, observações, chatwoot_conversation_id, origem_offline (bool), timestamps de cada etapa (`accepted_at`, `ready_at`, `picked_up_at`, `delivered_at`, `concluded_at`), payload_externo (jsonb) |
| `order_items` | id, order_id, product_id, nome (snapshot), quantidade, preço_unit_cents, total_cents, observação, cmv_cents (preenchido na baixa) |
| `order_item_options` | id, order_item_id, option_id, nome (snapshot), quantidade, preço_cents |
| `order_status_history` | order_id, de, para, origem (cozinha, marketplace, sistema), user_id, em |
| `order_payments` | id, order_id, método (pix, crédito, débito, dinheiro, vale-refeição, online_marketplace), valor_cents, pago_online (bool), adquirente, bandeira, nsu/txid, status |
| `kitchen_tickets` | id, order_id, praça (chapa, fritadeira, montagem, bebidas), status, impresso_em |
| `print_jobs` | id, store_id, impressora, tipo (cozinha, via cliente, entrega), conteúdo, status, tentativas |
| `couriers` | id, store_id, nome, telefone, modelo_pagamento (fixo, diária, por_entrega, misto), valor_cents |
| `deliveries` | id, order_id, provedor (proprio, terceirizado, ifood_entrega, n99_entrega), courier_id, custo_cents, saiu_em, entregue_em, distância_km |
| `courier_locations` | id, delivery_id, courier_id, lat, lng, precisão_m, velocidade, bateria, registrado_em (guardado por 30 dias; a última posição também fica no Redis) |
| `courier_settlements` | id, courier_id, período, entregas, valor_total_cents, pago_em, financial_entry_id |

### 4.5 Estoque, fichas técnicas e PEPS

| Tabela | Campos principais |
|---|---|
| `ingredients` (insumos) | id, store_id, nome, unidade_base (g, ml, un), estoque_minimo, custo_atual_cents (último lote, só referência) |
| `recipes` (ficha técnica) | id, product_id **ou** option_id, ingredient_id, quantidade (na unidade base), fator_correção (perda no preparo) |
| `suppliers` | id, organization_id, cnpj, razão_social |
| `supplier_item_links` | supplier_id, código_produto_fornecedor, ingredient_id, fator_conversão (ex.: "CX 12 UN" → 12 un; "PCT 2 KG" → 2000 g) |
| `purchase_invoices` | id, store_id, supplier_id, chave_acesso (44 dígitos, única), número, emissão, valor_total_cents, frete_cents, xml (texto), status (importada, conferida, lançada) |
| `purchase_invoice_items` | id, invoice_id, código_fornecedor, descrição, quantidade, unidade, valor_unit_cents, valor_total_cents, ingredient_id, quantidade_base |
| `inventory_lots` | id, store_id, ingredient_id, purchase_invoice_item_id, recebido_em, validade, qtd_inicial, **qtd_restante**, custo_unit_cents (por unidade base, com rateio de frete/descontos) |
| `inventory_movements` | id, store_id, ingredient_id, lot_id, tipo (`ENTRADA`, `VENDA`, `PERDA`, `AJUSTE`, `ESTORNO`), quantidade (+/−), custo_unit_cents, custo_total_cents, referência (order_item_id, waste_id, invoice_id), em |
| `waste_records` (desperdício) | id, store_id, ingredient_id ou product_id, quantidade, motivo (vencido, estragou, queimou, erro de pedido, outro), foto, user_id, em |
| `stock_counts` | id, store_id, data, itens contados → gera `AJUSTE` |

**Como o PEPS funciona (o "considerar até o estoque acabar para iniciar o outro"):**

1. **Entrada pela NF:** você envia o XML ou cola a chave de acesso. Com a chave, o sistema baixa o XML pelo serviço de distribuição de NF-e da SEFAZ (precisa do certificado digital A1 da empresa, via API do emissor fiscal). Cada item da nota vira um **lote** com seu custo unitário real. Na primeira vez, você liga o item do fornecedor ao insumo ("PÃO BRIOCHE PCT 6" → insumo Pão brioche, 6 un); nas próximas notas o sistema já reconhece.
2. **Saída por venda:** ao concluir o pedido, a ficha técnica de cada item e adicional é "explodida" em insumos. Para cada insumo, o sistema consome o **lote mais antigo com saldo**; se ele acabar no meio, pega o resto do próximo. Cada pedaço vira um movimento com o custo daquele lote. A soma é o **CMV real** daquele item.
3. **Perdas:** a aba de desperdício registra o que estragou. Ela também consome os lotes por PEPS, então o prejuízo entra no financeiro com o custo correto, separado do CMV de vendas.
4. **Inventário:** contagens periódicas ajustam diferenças (gera `AJUSTE`), o que mostra quanto "some" sem explicação.
5. **Concorrência:** a baixa de lotes roda dentro de transação com trava de linha (`SELECT … FOR UPDATE`) para dois pedidos simultâneos nunca consumirem o mesmo saldo.

O "preço de custo atual" exibido no cadastro (para precificar) é o do último lote; o **CMV contábil sempre segue o PEPS**.

### 4.6 Financeiro

| Tabela | Campos principais |
|---|---|
| `financial_accounts` | id, store_id, nome, tipo (caixa, banco, carteira_marketplace, adquirente_a_receber), banco, agência/conta, saldo_inicial |
| `finance_categories` | id, organization_id, nome, grupo DRE (receita_bruta, deducoes, cmv, perdas, despesa_variavel, despesa_fixa, financeiro), pai |
| `fee_rules` | id, store_id, canal ou adquirente, tipo (comissão, taxa_pagamento_online, mdr_credito, mdr_debito, tarifa_pix, antecipação), percentual, valor_fixo_cents, base (subtotal, total), vigência_início/fim |
| `financial_entries` (lançamentos) | id, store_id, account_id, category_id, canal, valor_cents (+/−), data_competência, data_caixa, status (previsto, realizado), origem (pedido, compra, perda, motoboy, despesa, ajuste_repasse), referência_id, descrição |
| `receivables` (recebíveis) | id, store_id, origem (food99, ifood, adquirente, pix, dinheiro), order_id ou repasse_id, valor_bruto_cents, taxas_cents, valor_líquido_esperado_cents, data_prevista, status (aberto, conciliado, divergente) |
| `marketplace_settlements` | id, store_id, canal, período, valor_repassado_cents, detalhamento (jsonb), importado_em |
| `bank_transactions` | id, account_id, id_externo (end-to-end Pix, id Open Finance), data, valor_cents, descrição, contraparte |
| `reconciliations` | id, bank_transaction_id, receivable_id ou financial_entry_id, valor_cents, tipo (automática, manual), user_id |
| `expenses` (despesas/contas a pagar) | id, store_id, fornecedor, categoria, valor_cents, vencimento, pago_em, recorrência, purchase_invoice_id |

**Como a conciliação fica automática:**
- **Pix do cardápio:** cada pedido gera uma cobrança dinâmica com `txid` único; o webhook do banco confirma, e o recebível é conciliado na hora.
- **Repasses dos marketplaces:** quando o app tem API financeira (iFood tem; 99Food a confirmar), ela informa o que vai ser pago e quando; sem API, o valor esperado sai de `fee_rules`. O crédito no banco (via extrato Open Finance) é casado com o repasse por valor e data, e a diferença entre o estimado e o real vira um lançamento de ajuste por pedido.
- **Maquininha:** se a adquirente tiver API/arquivo de conciliação (Stone, Cielo, Mercado Pago, PagBank têm opções), importamos as vendas e liquidações; senão, casamos o crédito do extrato com o total esperado do dia.
- **Extrato do banco:** via API do próprio banco (Inter, Efí, Sicoob, Itaú…) ou por um agregador Open Finance (ex.: Pluggy). O que não casar sozinho aparece numa fila "a conciliar" para você resolver com um clique.

Banco e maquininha **não precisam ser definidos agora**: tudo passa pela camada de adaptadores (seção 1.9), e o modo genérico (extrato OFX + taxas cadastradas) funciona com qualquer um.

**DRE por canal (gerada a partir dos lançamentos):**

```
Receita bruta (por canal: 99Food | iFood | Cardápio | WhatsApp | Balcão)
(−) Deduções: descontos bancados pela loja, impostos sobre venda (Simples)
(=) Receita líquida
(−) CMV (PEPS)
(−) Perdas / desperdício
(=) Lucro bruto
(−) Despesas variáveis: comissões de marketplace, taxas de pagamento, motoboy/entrega
(=) Margem de contribuição  ← lucro real de cada canal
(−) Despesas fixas: aluguel, salários, energia, sistemas
(=) Resultado operacional
```

### 4.7 Integrações e infraestrutura de eventos

| Tabela | Campos principais |
|---|---|
| `integration_credentials` | id, store_id, provedor (food99, ifood, opendelivery, meta, chatwoot, banco, fiscal), dados_criptografados, expira_em |
| `marketplace_connections` | id, store_id, canal (food99, ifood, opendelivery…), id_loja_externo, credential_id, modo (webhook, polling), aceite_automático, status (pendente, ativo, pausado, erro), último_evento_em, capabilities (jsonb) |
| `marketplace_status_map` | canal, status_externo, status_interno (máquina da seção 1.5), ação_de_volta |
| `inbound_events` | id, provedor, chave_idempotência (única), payload (jsonb), recebido_em, processado_em, erro, tentativas |
| `outbox_events` | id, tipo (order.created, order.status_changed…), agregado_id, payload, criado_em, publicado_em |
| `store_devices` | id, store_id, tipo (impressora, kds, pdv), nome, driver (escpos_rede, escpos_usb, serial, bluetooth, navegador), conexão (IP/porta, caminho), largura_papel, perfil_codepage, roteamento (praças e tipos de ticket), ativo |
| `service_targets` | id, store_id, tipo_pedido (delivery, balcão, retirada), etapa (aceite, preparo, espera_motoboy, rota, entrega_balcao), meta_minutos, faixa_horario (opcional), dias_semana (opcional) |
| `cash_sessions` / `cash_movements` | sessão de caixa (aparelho, quem abriu e fechou, troco inicial, esperado × contado, diferença) e seus movimentos (venda, sangria, suprimento, pagamento) |
| `product_availability` | store_id, produto ou opção, canal (ou todos), disponível, motivo (manual, insumo zerado, horário), até quando |
| `purchase_suggestions` / `purchase_orders` | sugestão de compra por insumo e o pedido enviado ao fornecedor |
| `loyalty_ledger`, `coupons`, `campaigns`, `campaign_sends` | cashback (créditos e usos), cupons, campanhas automáticas e envios |
| `reviews` | order_id, nota, comentário, canal, respondido_por |
| `user_invites` | celular, função, token, expira_em, aceito_em |
| `sync_cursors` | provedor, store_id, cursor, atualizado_em |
| `fiscal_documents` | id, order_id, tipo (NFC-e), chave, status, xml, danfe_url, protocolo |
| `audit_log` | quem, o quê, quando, antes/depois (para cancelamentos, descontos, ajustes de estoque) |

### 4.8 Diagrama de entidades (núcleo)

```mermaid
erDiagram
  ORGANIZATIONS ||--o{ STORES : possui
  STORES ||--o{ PRODUCTS : vende
  PRODUCTS ||--o{ PRODUCT_OPTION_GROUPS : tem
  OPTION_GROUPS ||--o{ OPTIONS : contem
  PRODUCTS ||--o{ RECIPES : "ficha técnica"
  OPTIONS ||--o{ RECIPES : "ficha técnica"
  INGREDIENTS ||--o{ RECIPES : usado_em
  ORGANIZATIONS ||--o{ CUSTOMERS : atende
  CUSTOMERS ||--o{ CUSTOMER_IDENTITIES : "telefone / 99Food / iFood / Chatwoot"
  CUSTOMERS ||--o{ ORDERS : faz
  STORES ||--o{ ORDERS : recebe
  STORES ||--o{ MARKETPLACE_CONNECTIONS : conecta
  ORDERS ||--o{ ORDER_ITEMS : contem
  ORDER_ITEMS ||--o{ ORDER_ITEM_OPTIONS : tem
  ORDERS ||--o{ ORDER_PAYMENTS : pago_por
  ORDERS ||--o| DELIVERIES : entregue_por
  COURIERS ||--o{ DELIVERIES : faz
  ORDERS ||--o{ KITCHEN_TICKETS : gera
  PURCHASE_INVOICES ||--o{ PURCHASE_INVOICE_ITEMS : contem
  PURCHASE_INVOICE_ITEMS ||--o| INVENTORY_LOTS : cria
  INGREDIENTS ||--o{ INVENTORY_LOTS : estocado_em
  INVENTORY_LOTS ||--o{ INVENTORY_MOVEMENTS : consumido_por
  ORDER_ITEMS ||--o{ INVENTORY_MOVEMENTS : baixa
  WASTE_RECORDS ||--o{ INVENTORY_MOVEMENTS : baixa
  ORDERS ||--o{ FINANCIAL_ENTRIES : gera
  ORDERS ||--o{ RECEIVABLES : gera
  FINANCIAL_ACCOUNTS ||--o{ FINANCIAL_ENTRIES : movimenta
  FINANCIAL_ACCOUNTS ||--o{ BANK_TRANSACTIONS : extrato
  BANK_TRANSACTIONS ||--o{ RECONCILIATIONS : casa
  RECEIVABLES ||--o{ RECONCILIATIONS : casa
```

---

## 5. NFC-e: é obrigatória para delivery?

A obrigação **não depende do canal** (balcão, delivery, iFood ou WhatsApp são todos venda ao consumidor final). Depende do **enquadramento da empresa**:

- **MEI:** está dispensado de emitir nota em vendas para pessoa física (consumidor final). Só emite quando o cliente é empresa (CNPJ) ou quando pedido. Nesse caso, o sistema não precisa de NFC-e no MVP.
- **ME/EPP no Simples Nacional ou outros regimes, contribuinte de ICMS no RJ:** a SEFAZ-RJ exige documento fiscal em toda venda ao consumidor final, e a NFC-e é o documento usado no varejo, inclusive delivery. O iFood **não** emite a nota pela loja: a obrigação continua sendo do restaurante, também nos pedidos do iFood.

Se for necessária, a integração é feita por uma API de emissor (Focus NFe, Nuvem Fiscal, NFE.io, PlugNotas), com certificado digital A1 e o CSC (código de segurança) obtido na SEFAZ-RJ. A partir de 2026, as notas também ganham os campos da Reforma Tributária (CBS/IBS), que os emissores já tratam.

**Situação do Seu Alves: a empresa é MEI.** Portanto a NFC-e **não entra no MVP**. O módulo fiscal fica desenhado e desligado (`FiscalProvider = nenhum`), pronto para ligar sem retrabalho. Pontos de atenção do MEI que afetam o sistema (conferir valores atuais com o contador):

- **Venda para empresa (CNPJ):** o MEI precisa emitir nota (NFS-e/NF-e pelo emissor do governo). O sistema marca esses pedidos para lembrar a emissão.
- **Limite de faturamento anual do MEI:** o sistema mostra no painel o faturamento acumulado do ano contra o limite, com avisos em 60%, 80% e 100%. O aviso é **apenas informativo** ("converse com seu contador"): o sistema não recomenda nenhuma decisão tributária, que fica com o gestor e o contador. Se um dia a empresa precisar emitir NFC-e, o módulo fiscal já está previsto e é só ligar.
- **Multi-loja:** o MEI não pode ter filial e tem limite de 1 funcionário registrado. Abrir a segunda loja provavelmente exigirá migrar para ME (Simples Nacional), e com isso emitir NFC-e. Por isso o banco já nasce multi-loja e com o módulo fiscal previsto.

Mesmo sem NFC-e, o mesmo certificado A1 é útil para **baixar automaticamente as NF-e de compra emitidas contra o seu CNPJ**, o que alimenta o estoque sem digitar nada.

---

## 6. Roadmap (MVP em fases, migrando da OlaClick sem parar a operação)

A ideia é rodar o sistema novo **em paralelo** à OlaClick, assumindo um canal de cada vez. A OlaClick só é desligada quando cada função já existir e estiver testada no sistema novo.

### Fase 0 — Fundação (1 a 2 semanas)
- Solicitar **já** o cadastro na **99Food Open Platform** (Apêndice B), que é o marketplace prioritário. O cadastro no **iFood Developer** (Apêndice A) pode ser pedido junto, sem pressa.
- Solicitar o número na **WhatsApp Cloud API** (verificação da empresa no Meta Business).
- Certificado digital e-CNPJ A1: **opcional enquanto a empresa for MEI**. Sem ele, as notas de compra entram pelo XML; com ele, o sistema baixa as notas sozinho pela chave. Passa a ser necessário só se houver NFC-e no futuro.
- Contratar VPS, instalar Coolify, domínio, Cloudflare, backups.
- Criar o monorepo, CI, esquema inicial do banco (organização, loja, usuários, catálogo).
- Design system da marca (`packages/ui`) e protótipo visual das telas principais para aprovação antes de construir.
- Copiar o logo e as fotos dos produtos da OlaClick para o nosso armazenamento.

### Fase 1 — Núcleo de pedidos, PDV, KDS e impressão (3 a 4 semanas)
- Cadastro do cardápio (importar os produtos do `index.html` atual), adicionais, zonas de entrega por bairro.
- PDV de balcão (online) e KDS em tempo real com Aceitar/Pronto; impressão térmica via Hub da Loja.
- App do motoboy (Peguei/Entreguei, QR no ticket) e tela de tempos e gargalos com metas por etapa.
- Pedido único multicanal com máquina de estados; motoboys e entregas.
- Fechamento de caixa, cadastro da equipe com convites e botão de esgotar em todos os canais.
- Financeiro básico automático: receita bruta por canal e meios de pagamento, fechamento de caixa do dia.
- **Marco:** balcão roda no sistema novo; OlaClick continua para o delivery.

### Fase 2 — Cardápio próprio + WhatsApp (3 semanas)
- Novo cardápio digital ligado ao Core (pedido entra direto no KDS) com Pix dinâmico.
- Chatwoot + WhatsApp Cloud API, resposta automática com link do cardápio, mensagens de status.
- Dashboard App no Chatwoot para o atendente lançar pedidos.
- Página de acompanhamento do pedido para o cliente e avaliação depois da entrega.
- **Marco:** pedidos de WhatsApp e cardápio saem da OlaClick para o sistema novo.

### Fase 3 — Marketplaces: 99Food primeiro (2 a 3 semanas + homologação, iFood +1 a 2 semanas)
- Contrato único de marketplace (seção 1.6.1), `marketplace_connections` e tela de integrações.
- Adaptador **99Food**: webhook assinado, pedido → Core, confirmar/pronto/cancelar, Código PDV ↔ catálogo interno, esgotar item, abrir/pausar loja. Testes no sandbox e aceitação pela 99.
- Se a 99 não liberar acesso para loja única: adaptador Open Delivery ou integrador homologado (plano B da seção 1.6.2).
- Depois, adaptador **iFood**: OAuth2, polling 30 s, acknowledgment, monitoramento do polling e homologação.
- **Marco:** todos os canais caem na mesma fila da cozinha.

### Fase 4 — Estoque, ficha técnica e PEPS (3 semanas)
- Cadastro de insumos e fichas técnicas (começando pelos itens mais vendidos).
- Importação de NF de compra por XML e por chave de acesso; vínculo fornecedor ↔ insumo; lotes.
- Baixa PEPS automática ao concluir pedidos, aba de desperdício, inventário.
- Esgotar automaticamente quando o insumo zera e lista de compras sugerida.
- **Marco:** CMV real por pedido e por produto.

### Fase 5 — Financeiro completo e conciliação (3 semanas)
- Regras de taxas (99Food, iFood, maquininha, Pix), recebíveis, contas a pagar.
- Conciliação automática: webhook Pix, extrato via API do banco/Open Finance, repasses dos marketplaces (API financeira quando houver).
- DRE por canal, margem por produto, acerto de motoboys.
- Aviso informativo do limite do MEI no painel (o que fazer é decisão do gestor com o contador).
- **Marco:** a planilha manual é aposentada.

### Fase 6 — Modo offline completo (2 semanas)
- PDV e KDS offline com fila no Hub, sincronização idempotente, testes de queda de internet.
- (Pode ser antecipada para logo depois da Fase 1 se as quedas de internet forem frequentes.)

### Fase 7 — Migração da OlaClick e desligamento
- Você abre a OlaClick e estudamos juntos o que ela exporta (clientes, histórico de pedidos, cardápio).
- Importação da base de clientes (unificando por telefone) e do histórico relevante, com `canal = OLACLICK` para relatórios.
- Período de convivência curto, depois cancelamento da OlaClick.

### Fase 8 — Escala e multi-loja
- Segunda loja (provável migração de MEI para ME e ativação da NFC-e): cadastro de nova `store`, conexão própria na 99Food e no iFood, estoque e caixa separados, relatórios consolidados.
- Fidelidade (cashback, cupons, campanhas automáticas) e ritmo da cozinha com pausa automática nos marketplaces (podem ser antecipados assim que as Fases 2 e 3 estiverem rodando).
- Opcionais: Typebot para fluxos mais elaborados, n8n para automações (avaliações, campanhas), programa de fidelidade, novos marketplaces (Keeta e outros via adaptador Open Delivery).

As durações são estimativas para uma pessoa desenvolvendo com apoio de IA, em ritmo parcial; servem para ordem e proporção, não como prazo fechado.

---

## 7. Pendências para a próxima rodada

Resolvido nesta rodada: empresa é **MEI** (NFC-e fora do MVP); banco, maquininha e impressora ficam **genéricos** via adaptadores.

1. Solicitar o acesso à 99Food Open Platform (Apêndice B). Depois, o iFood Developer (Apêndice A).
2. Média de pedidos/dia e pico (só para confirmar o tamanho do servidor).
3. Acesso à OlaClick para estudar os dados (Fase 7).
4. Aprovação deste desenho para começar a Fase 0 (esqueleto do monorepo e esquema do banco).

---

## Apêndice A. Como solicitar o acesso ao iFood Developer

O processo é feito no **Portal do Desenvolvedor iFood** (developer.ifood.com.br). Os nomes de telas mudam com o tempo; a sequência abaixo é a usual, e a documentação do portal é a referência final.

1. **Criar a conta de desenvolvedor.** Cadastre-se no portal com um e-mail da empresa e os dados do CNPJ. Use o mesmo dono da loja no iFood, para facilitar a autorização depois.
2. **Criar a organização e o aplicativo.** No portal, crie um app. Escolha o tipo **centralizado**: é o indicado para quem integra **as próprias lojas** (o tipo *distribuído* é para empresas de software que vendem para muitos restaurantes). Dê um nome (ex.: "Seu Alves Gestão").
3. **Escolher os módulos (escopos) da API.** Marque: *Merchant* (dados e status da loja), *Order* e *Events* (pedidos e polling), *Catalog* (cardápio), *Financial* (repasses e taxas, para a conciliação). *Logistics/Shipping* e *Review* podem ser adicionados depois.
4. **Pegar as credenciais de teste.** O portal gera `client_id` e `client_secret` e disponibiliza uma **loja de teste**, onde é possível fazer pedidos fictícios. Guarde as credenciais num lugar seguro (nunca no GitHub); elas entram no sistema pela tela de integrações.
5. **Desenvolver e testar** (Fase 3 do roadmap): autenticação, polling a cada 30 s, acknowledgment, confirmar, cancelar, pronto/despachado, e o tratamento de erros.
6. **Solicitar a homologação.** Pelo portal, você pede a avaliação do app. A equipe do iFood verifica os requisitos obrigatórios (por exemplo: polling contínuo, acknowledgment de todos os eventos, confirmação e cancelamento corretos, exibição das informações obrigatórias do pedido). Pode haver uma sessão de testes acompanhada. Se algo não passar, corrigimos e reenviamos.
7. **Liberar a produção e vincular a loja real.** Aprovado, o app recebe acesso de produção. A loja Seu Alves é vinculada ao app (autorização do dono pelo Portal do Parceiro / Gestor de Pedidos, conforme o portal indicar). A partir daí os pedidos reais começam a chegar no sistema.

**O que você pode fazer já, mesmo antes de existir código:** passos 1 a 4. Assim a conta e as credenciais de teste estão prontas quando chegarmos à Fase 3, e qualquer pendência de cadastro com o iFood já fica resolvida. Enquanto o sistema novo não estiver homologado, a loja continua recebendo pedidos normalmente pelo Gestor de Pedidos do iFood.

---

## Apêndice B. Como solicitar o acesso à 99Food Open Platform

1. **Preencher o cadastro de desenvolvedor** em developer-food.99app.com (botão *Cadastrar-se* ou o formulário "Preencha seus dados" na página inicial): razão social e CNPJ da empresa que vai operar o sistema, nome do contato, celular, e-mail, tipo de serviço **Food** e área de atendimento (Rio de Janeiro). Em "Marca preferida para integração" e "Outras informações", explique em poucas palavras: *restaurante que já vende na 99Food e desenvolveu o próprio sistema de gestão de pedidos; quer integrar a própria loja pela API (pedidos, cardápio e status)*.
2. **Aguardar o contato da 99.** É aqui que se descobre se a 99 aceita uma loja integrando o próprio sistema. Se pedirem algum documento ou reunião, eles avisam pelo e-mail ou celular informados.
3. **Com o acesso liberado:** entrar no portal, criar o aplicativo de teste e guardar `app_id` e `app_secret` (nunca no GitHub). A documentação completa e o sandbox ficam disponíveis nessa etapa.
4. **Na conta de loja da 99Food** (a mesma em que o Seu Alves recebe pedidos hoje): anotar o **ID da Loja** em Visão Geral → Lojas → Configurações da loja.
5. **Desenvolvimento e testes** (Fase 3): webhook, pedidos, status, cardápio. Depois, pedir a **aceitação** da 99.
6. **Autorizar a loja real** no portal da 99 (tela de autorização) e preencher o **Código PDV** dos itens, se o cardápio continuar sendo mantido no portal da 99.

**Se a 99 recusar loja única:** seguimos pelo Open Delivery ou por um integrador homologado (seção 1.6.2), sem mudar o resto do sistema. Enquanto nada estiver ligado, a loja continua recebendo os pedidos normalmente pelo app da 99 para lojas.
