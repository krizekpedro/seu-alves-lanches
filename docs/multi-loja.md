# Produto para várias lojas (multi-tenant)

> Versão 0.1 · 11/12/2026 · Complementa o [plano de arquitetura](arquitetura.md). O Seu Alves Lanches passa a ser o **primeiro cliente** de um sistema único que será vendido para várias lojas.

## 0. Resumo das decisões

| Tema | Decisão |
|---|---|
| Um sistema só | Um código, um deploy, um banco. Toda loja usa a mesma versão; não existe "cópia do sistema" por cliente. |
| Quem é o cliente | **Organização = tenant = cliente pagante** (ex.: Seu Alves Lanches). Uma organização tem uma ou mais **lojas**. |
| Personalização | Cada cliente monta a própria marca em telas de configuração (logo, 4 cores, letras, cantos, nome, endereço). O sistema gera os outros tons e **garante que tudo fica legível**. |
| Brinde | O Krizek pode montar a marca pelo **modo agência** e entregar pronta. O brinde é uma marcação na assinatura (`setup_gift`): não cobra a taxa de montagem. |
| Isolamento | Coluna de tenant em tudo + **Row Level Security** do Postgres. Um erro de código não consegue mostrar dados de outra loja. |
| Endereço | `<loja>.<produto>.com.br` para todos; **domínio próprio** (ex.: `pedidos.seualves.com.br`) como opção de plano. |
| Cobrança | Assinatura mensal por adaptador de gateway (como banco/maquininha): Pix, boleto ou cartão, com teste grátis e avisos antes de qualquer bloqueio. |
| Credenciais | WhatsApp, 99Food, iFood e banco **de cada cliente**, cifradas, nunca mostradas de volta. |
| Nome | O produto precisa de nome próprio, separado do Seu Alves. Proposta na seção 9; nada foi renomeado. |

Protótipo: [`prototipo/marca.html`](../prototipo/marca.html) (tela "Minha marca", console da plataforma e modo agência).

---

## 1. Três níveis de acesso

```
Plataforma (Krizek e equipe)          → console: clientes, planos, cobrança, modo agência
 └─ Organização = cliente pagante     → marca, assinatura, credenciais, clientes finais
     └─ Loja (1..n)                   → cardápio, pedidos, KDS, caixa, estoque, equipe
         └─ Funcionário (papel na loja) → o que já existe: dono, gerente, caixa, cozinha…
```

- **Usuário é global**, o vínculo é por loja (`store_users`). Uma pessoa pode trabalhar em duas lojas de clientes diferentes com o mesmo login, e vê só a loja escolhida.
- **Papel na plataforma** (`users.platform_role`): `ADMIN` (Krizek), `AGENCIA` (monta marcas), `SUPORTE` (ajuda clientes). Funcionário de loja é sempre `NENHUM`.
- **Ninguém da plataforma entra numa loja "porque pode".** Todo acesso é uma linha em `agency_accesses`, com motivo e prazo, e cada ação fica no `audit_log` com `via_agency = true`. O dono vê a lista em "Acessos da equipe" e pode revogar.

## 2. Marca por cliente

### 2.1 O que o cliente escolhe

| Campo | Para quê | Onde aparece |
|---|---|---|
| Logo | Identidade | Cardápio, painel, ícone do app (PWA), WhatsApp, comanda (versão P&B gerada) |
| Cor principal | Botões, preços, destaques | Todas as telas |
| Cor de apoio | Selos, etiquetas, faixas | Todas as telas |
| Fundo | Claro ou escuro | Todas as telas |
| Realce | Títulos de seção, textos claros | Todas as telas |
| Letras (títulos e textos) | Lista fechada de fontes legíveis | Todas as telas |
| Cantos | Mais quadrado ou mais arredondado | Cartões e botões |
| Nome, frase curta, banner, redes | Cabeçalho do cardápio | Cardápio, comanda, mensagens |
| Endereço | `seu-alves.<produto>.com.br` ou domínio próprio | Link do cardápio, QR Code, mensagens |

O resto é **derivado** pelo motor de marca (`packages/shared/src/theme.ts`): superfícies, tons claros/escuros, cor do texto sobre o botão, cor dos gráficos. Isso evita o problema mais comum de sistemas "personalizáveis": o dono escolhe amarelo claro em fundo branco e ninguém consegue ler o preço. O motor confere o contraste (padrão WCAG), ajusta o tom quando precisa e **avisa o dono** em linguagem simples.

Ao enviar o logo, a tela sugere as cores tiradas da própria imagem. Há modelos prontos para começar (o primeiro é o do Seu Alves; outros: pizzaria clara, açaí, japonês). O Krizek pode criar novos modelos a partir de uma marca que ele montou.

### 2.2 Rascunho, publicação e versões

- O dono edita um **rascunho** e vê a prévia ao vivo (cardápio no celular, painel/KDS, comanda impressa, ícone e mensagem do WhatsApp).
- **Publicar** cria uma nova versão (`brand_themes.version`) e troca a marca de todas as telas de uma vez. Dá para voltar a qualquer versão.
- O cliente final nunca vê um rascunho pela metade.

### 2.3 Como as telas recebem a marca

Hoje as cores estão fixas em `apps/web/src/brand.css`. Muda para:

1. O servidor descobre o cliente pelo endereço (seção 4) e injeta no `<head>` o CSS gerado por `brandCss()` e o link das fontes (`brandFontsUrl()`).
2. Os componentes continuam usando as mesmas variáveis (`--color-gold`, `--color-wine`…), então **nenhuma tela precisa ser reescrita**; só deixa de existir valor fixo. (Os nomes `gold`/`wine` ficam por compatibilidade; num refactor futuro viram `primary`/`accent`.)
3. O manifesto do PWA (nome, ícone, cor do tema) é gerado por cliente, então o "app" instalado no celular tem o logo da loja.
4. O Hub da Loja (modo offline) guarda a última marca publicada junto com o cardápio.
5. A comanda usa o logo P&B e o nome; mensagens do WhatsApp usam o nome e o link da loja.

## 3. Onboarding sozinho (self-service) e modo agência

### 3.1 Cliente monta sozinho

Passo a passo depois do cadastro, com barra de progresso e "pronto para vender" no fim:

1. Dados da loja (nome, endereço, horários, tipo de entrega)
2. **Marca** (a tela do protótipo)
3. Cardápio (importar da OlaClick/planilha ou cadastrar; fotos)
4. Área de entrega (desenho no mapa, já previsto)
5. Pagamentos (Pix, maquininha, dinheiro) e equipe
6. Integrações (WhatsApp, 99Food, iFood, banco), todas opcionais no começo
7. Publicar o cardápio

Cada passo pode ser pulado e retomado (`organizations.onboarding_step`).

### 3.2 Modo agência (marca pronta de brinde)

1. No console, **Novo cliente** → escolhe o plano → marca "Nós montamos e entregamos pronta" e, se for o caso, **Personalização de brinde**.
2. O sistema cria a organização com um acesso `kind = montagem` para a equipe (prazo de 30 dias ou até a entrega).
3. O Krizek monta marca, cardápio, área de entrega etc. com uma faixa roxa no topo lembrando que está em modo agência.
4. **Entregar ao cliente**: o dono recebe o convite (WhatsApp/e-mail), cria a senha e passa a ser o único dono. O acesso de montagem acaba na hora.
5. Depois disso, suporte só com pedido aprovado pelo dono (`kind = suporte`, 24 h).

O Seu Alves já nasce assim no `seed`: marca publicada, `edited_by_agency = true`.

## 4. Endereço de cada loja

- **Subdomínio:** DNS curinga `*.<produto>.com.br` apontando para o servidor. O `slug` da organização é o subdomínio (validação em `isValidStoreSlug()`, com nomes reservados como `api`, `painel`, `admin`).
- **Domínio próprio:** o cliente cria um `CNAME` para `lojas.<produto>.com.br`; o sistema verifica e emite o certificado HTTPS sozinho. Caminho mais simples na nossa infraestrutura: Caddy com TLS "on demand" (só emite para domínios cadastrados e verificados em `tenant_domains`). Alternativa se crescer: Cloudflare for SaaS.
- O painel e os apps usam o mesmo endereço (`/painel`, `/app`), então o funcionário também vê a marca da loja.

## 5. Isolamento de dados

Três camadas, porque vazar pedido ou cliente de uma loja para outra acaba com o produto:

1. **Contexto do tenant em toda requisição.** Endereço (ou token do Hub/app) → `organization_id` → guardado no contexto da requisição (AsyncLocalStorage). Jobs da fila, webhooks e eventos carregam o mesmo id.
2. **Row Level Security no Postgres.** Cada transação faz `set_config('app.org_id', …)`; as políticas permitem só linhas daquela organização (`organization_id = …` ou `store_id` de uma loja dela). A aplicação conecta com um usuário **sem** permissão de ignorar RLS. O console da plataforma usa outra conexão, e tudo que ele faz vai para o `audit_log`.
3. **Teste automático de vazamento.** Um teste cria duas organizações e confirma que nenhuma rota, fila ou relatório devolve dado da outra. Roda em todo PR.

Também separados por cliente: arquivos (`tenants/<org>/…` no armazenamento), chaves no Redis, limites de uso (um cliente com pico não derruba os outros), exportação completa dos dados (o cliente que sair leva tudo) e exclusão depois do prazo combinado.

**Webhooks** chegam num endereço só e são roteados pelo id externo: `phone_number_id` do WhatsApp, ID da loja na 99Food, `merchantId` do iFood, conta no banco. Cada um aponta para uma loja, e a loja para a organização.

> As tabelas de negócio já têm `store_id` desde a Fase 0 e as lojas já pertencem a uma organização; a RLS entra junto com o primeiro módulo da API que lê dados de loja (Fase 1), antes do segundo cliente.

## 6. Assinatura e cobrança

### 6.1 Planos (exemplo de desenho; preços a definir pelo Krizek)

| | Essencial | Completo | Rede |
|---|---|---|---|
| Lojas | 1 | 1 | várias |
| Cardápio, PDV, KDS, caixa, entregas | ✓ | ✓ | ✓ |
| Estoque/CMV e financeiro | básico | completo | completo + consolidado |
| WhatsApp com IA | adicional | incluso até um limite | incluso até um limite |
| 99Food / iFood | ✓ | ✓ | ✓ |
| Domínio próprio | – | ✓ | ✓ |
| Montagem da marca pela equipe | taxa | taxa | taxa |

Planos, limites e recursos ficam na tabela `plans` (não no código). O Krizek pode ligar um recurso para um cliente específico sem trocar o plano. Os valores do protótipo são ilustrativos.

### 6.2 Como cobra

- **Adaptador de gateway**, igual aos de banco e maquininha: começa com um (candidatos: Asaas, Pagar.me, Iugu; comparar taxas na hora de contratar) e dá para trocar.
- Teste grátis (ex.: 14 dias) → escolhe o plano → assinatura recorrente (Pix, boleto ou cartão). O gateway avisa por webhook; o sistema grava em `platform_invoices`.
- **Atraso nunca para uma loja no meio do expediente:**
  - D+1: aviso no painel e no WhatsApp do dono; tudo funciona (`INADIMPLENTE`).
  - D+15: `SOMENTE_LEITURA`, aplicado só depois do fechamento do caixa: pedidos em andamento terminam; o painel abre; novos pedidos param.
  - D+30: `SUSPENSA`. Dados guardados e exportáveis pelo prazo combinado no contrato.
- Custos variáveis que a plataforma paga (IA do WhatsApp, por exemplo) têm limite por plano e aparecem no consumo do cliente.

## 7. Credenciais de cada cliente

| Integração | Como fica em produto para várias lojas |
|---|---|
| **WhatsApp (API Oficial)** | A plataforma vira **Tech Provider** da Meta e usa o **Embedded Signup**: o dono conecta o próprio número clicando num botão, sem copiar token. Cada cliente tem a sua conta do WhatsApp Business e a sua forma de pagamento na Meta. ([Tech Provider](https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/get-started-for-tech-providers), [Embedded Signup](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/overview/)) |
| **99Food** | Cadastro na 99Food Open Platform como **empresa de software**; cada loja autoriza a integração com o ID dela. Confirmar no cadastro se a 99 trata software de terceiros de outro jeito. Plano B continua sendo Open Delivery. |
| **iFood** | Muda a recomendação do Apêndice A: para vender a várias lojas, o app no Portal do Desenvolvedor é do tipo **distribuído** (o centralizado é para quem integra só as próprias lojas). Cada loja autoriza o app. |
| **Banco e gateway de Pix** | Credenciais e certificados da conta **do cliente**; o dinheiro das vendas nunca passa pela plataforma. |

Todas ficam em `integration_credentials`, cifradas com chave por registro e chave mestra fora do banco (variável de ambiente agora, cofre de chaves depois). A tela mostra só a dica (`…4821`), o status (ativa, expirada, com erro) e o botão de trocar. Segredo nunca vai para log, nem para o repositório.

## 8. Modelo de dados (já no código)

Migração `20261211000000_multi_tenant`:

| Tabela | Para quê |
|---|---|
| `organizations` (+ `slug`, `status`, `onboarding_step`) | O cliente pagante |
| `brand_themes` | Versões da marca (rascunho, publicada, arquivada) |
| `tenant_domains` | Subdomínio e domínios próprios, verificação e HTTPS |
| `plans`, `subscriptions`, `platform_invoices` | Planos, assinatura (com `setup_gift`), faturas |
| `integration_credentials` | Credenciais cifradas por cliente/loja |
| `agency_accesses` | Acesso da equipe com motivo e prazo |
| `users.platform_role`, `audit_log.organization_id/via_agency` | Papéis da plataforma e rastreio |

Código compartilhado: `packages/shared/src/theme.ts` (motor de marca, modelos prontos, validação de endereço) com testes.

## 9. Nome do produto e do repositório (proposta, nada foi alterado)

O sistema não pode se chamar "Seu Alves": outros clientes não vão querer o nome de uma hamburgueria no painel deles, e o Seu Alves vira só mais um cliente (o primeiro). Sugestões de nome, para o Krizek escolher:

| Nome | Ideia |
|---|---|
| **Brasa** | Curto, de cozinha, fácil de falar no telefone |
| **Comanda Viva** | Diz o que faz: pedido andando do canal até a entrega |
| **Chapa Quente** | Lembra lanchonete; bom para o primeiro nicho (hamburguerias) |
| **Pedidu** | Nome inventado, mais fácil achar domínio livre |

Antes de escolher: conferir marca registrada no INPI e domínio `.com.br` no registro.br.

**Repositório:** recomendo **não renomear agora**. O cardápio do Seu Alves que está no ar e o protótipo são servidos pelo GitHub Pages deste repositório (`krizekpedro.github.io/seu-alves-lanches/...`) e renomear quebra esses links. Quando o nome existir: renomear o repositório para o nome do produto e, no mesmo dia, mudar o cardápio do Seu Alves para o endereço dele na plataforma (`seu-alves.<produto>.com.br`).

## 10. Onde entra no roadmap

| Quando | O quê |
|---|---|
| **Agora (este PR)** | Modelo de dados do tenant, motor de marca, protótipo da tela de marca e do console |
| **Fase 1** | Contexto do tenant + RLS + teste de vazamento; telas lendo a marca do banco em vez do `brand.css` fixo |
| **Antes do 2º cliente** | Onboarding, console da plataforma, modo agência, cobrança, credenciais cifradas, WhatsApp Tech Provider, app iFood distribuído |
| **Depois** | Domínio próprio, modelos de marca a partir de clientes, relatórios da plataforma (receita, cancelamentos, uso) |

A hospedagem atual (1 servidor com Coolify) aguenta as primeiras dezenas de lojas. Quando crescer: banco gerenciado separado e imagens em CDN.

## 11. Pendências do Krizek

1. Escolher o nome do produto (seção 9).
2. Definir preços dos planos e da montagem da marca.
3. Como faturar as assinaturas (com o seu contador).
4. Contrato/termos de uso e tratamento de dados dos clientes finais (com um advogado), porque a plataforma guarda dados de clientes de cada loja.
