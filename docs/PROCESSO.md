# Know SEO — Processo de Construção

> **Para quem lê isto numa conversa nova:** este arquivo existe para você não
> começar do zero. Ele conta o que o produto é, por que cada decisão foi
> tomada, quais bugs já foram encontrados e corrigidos (e a causa raiz de
> cada um), o que está pronto e o que falta. Leia antes de propor qualquer
> mudança de arquitetura — muita coisa aqui já foi discutida e decidida.

Última atualização: setembro/2026
Repositório: https://github.com/walaceholvorcen/KnowSEO
Raiz do código: `platform/`

---

## 1. Como trabalhar comigo (o dono do projeto)

Isto foi dito explicitamente e vale para toda conversa futura:

- **Seja direto.** Nada de resposta floreada, nada de listar cinco opções e
  perguntar qual eu quero. Diga o que vai fazer e faça.
- **Aja como diretor de desenvolvimento.** Tome as decisões técnicas. Só me
  pergunte o que é decisão de negócio (preço, escopo, prioridade) ou o que
  depende de credencial/acesso que só eu tenho.
- **Valide de verdade.** Não diga "está pronto" sem rodar. Os bugs mais
  importantes deste projeto só apareceram quando a coisa rodou em produção
  com dado real.
- **Comentário no código explica o "porquê", não o "o quê".** O padrão do
  repositório é comentário curto explicando a razão da decisão ou o bug que
  aquilo evita. Siga esse padrão.
- Idioma do produto e dos comentários: **português**. A interface do blog
  público do cliente pode estar em espanhol (mercado alvo).

---

## 2. O que é o Know SEO

SaaS multi-tenant que gera e publica artigos de blog com IA, ao mesmo tempo
em que monitora a saúde de SEO do site do cliente e se a marca dele está
sendo citada por IAs.

Antes se chamava "Content OS". Foi rebatizado para **Know SEO**, tema azul
marinho, com dark mode (Claro/Escuro/Sistema).

### Os seis módulos

| Módulo | O que faz | Depende de IA? |
|---|---|---|
| **Auditoria SEO** | Diagnostica problemas no site do cliente: 21 regras, nota Google e nota IA | Não — determinístico |
| **Geração de Artigo** | Título, meta SEO, HTML semântico, links internos | Sim (Claude) |
| **Visibilidade em IA** | Detecta se a marca é citada por ChatGPT/Claude/Perplexity | Consulta sim, detecção não |
| **Estratégia** | Sugere keywords com etapa de funil, dificuldade e nota de oportunidade | Sim (Claude) + DataForSEO opcional |
| **Blog Multi-tenant** | Cada cliente tem blog em subdomínio ou domínio próprio | Não |
| **Analytics Próprio** | Pageview e clique em CTA sem depender do Google | Não |

**Decisão fundadora:** os módulos determinísticos funcionam sem a chave da
Anthropic. Isso foi de propósito — permitiu subir para produção e validar
auditoria, blog e analytics antes de ter a credencial de IA em mãos.

---

## 3. Stack

- **Next.js 16** (App Router, TypeScript, Tailwind v4)
  ⚠️ Esta versão tem breaking changes em relação ao que você provavelmente
  conhece. Consulte `node_modules/next/dist/docs/` antes de escrever código
  de rota. `params` é `Promise` e precisa de `await`.
- **Supabase** — Postgres + Auth + Row Level Security
- **Anthropic Claude** (`claude-opus-5`) com structured output validado por Zod
- **DataForSEO** (opcional) — volume de busca real quando configurado
- **Vercel** — deploy, com wildcard de subdomínio para os blogs

Testes: `npm test` (node:test nativo, sem framework). 56 testes hoje.

---

## 4. Arquitetura — decisões e o porquê

### 4.1 Multi-tenant com RLS
Cada workspace é isolado por Row Level Security no Postgres. O código de
aplicação não filtra workspace "na mão" nas rotas autenticadas — quem
garante o isolamento é o banco. O client admin (service role) só é usado
nas rotas públicas do blog, onde não existe sessão de usuário.

### 4.2 Resolução de tenant (`src/lib/tenant.ts`)
Três formas de chegar num blog:
1. subdomínio puro (`demo`) — rota de preview `/b/demo`
2. `cliente.nossodominio.com` — subdomínio próprio
3. `blog.docliente.com` — domínio próprio conectado

O proxy injeta o header `x-tenant-base` no modo preview. **Sem isso**,
sitemap, canonical e og:image apontariam para um subdomínio que não existe
em ambiente sem wildcard (ex.: `.vercel.app`).

Existem duas funções e a diferença importa:
- `tenantOrigin()` / `tenantBaseUrl()` → base do blog, **pode ter caminho**
  (`https://app.com/b/cliente`)
- `tenantAssetOrigin()` → **só esquema + host**. Usada para og:image, porque
  a capa mora na raiz do app (`/api/og/...`), não sob o caminho do tenant.

### 4.3 Padrão de provedor para Visibilidade em IA
`src/lib/ai-visibility/provider.ts` define a interface `AiProvider`. Hoje só
existe `claude-provider.ts`. Isso permite plugar Perplexity depois sem tocar
na lógica de negócio.

**A detecção de citação é determinística, não usa LLM.** `src/lib/citation.ts`
normaliza acentos, extrai domínios e casa com fronteira de palavra — para que
"Acme" não case dentro de "Acme Industries". Testado.

### 4.4 Regras de auditoria são funções puras
`src/lib/audit/rules.ts` — cada regra recebe os sinais das páginas e devolve
achados. Nenhuma faz rede. Por isso dá para testar tudo sem mock.

Pipeline: `parse.ts` (extrai 11 sinais por página; parser de HTML em JS puro,
sem jsdom, que seria lento) → `rules.ts` (21 regras) → `runner.ts` (orquestra:
sitemap, crawl, regras, notas).

### 4.5 Prompt caching
O "DNA da Marca" vira system message cacheado (`buildBrandSystemPrompt()`),
reaproveitado entre artigos do mesmo blog. Economiza token e mantém
consistência de voz.

---

## 5. A nota da auditoria (mudança importante)

**Problema:** vercel.com tirava 67/100. Injusto e sem significado.

**Causa raiz:** penalidade fixa por severidade (crítico = −25) independente
de quantas páginas o problema atingia. Um título duplicado em 1 de 50
páginas pesava igual a um em 50 de 50.

**Solução:** penalidade **proporcional ao alcance**.

- Peso por severidade: `critical=30`, `high=12`, `medium=6`, `quick_win=3`, `info=0`
- Multiplicado pela fração de páginas afetadas
- `MIN_SCOPE = 0.15` — mesmo 1 página afetada ainda conta alguma coisa
- **Achados de site inteiro** (HTTPS, robots.txt, sitemap) **não diluem**:
  o peso é integral, não importa se o site tem 1 ou 500 páginas

**Resultado:** vercel.com passou de 67 para 90.

**Faixas nomeadas** (`scoreBand()`) — número cru não diz nada ao cliente:

| Nota | Faixa |
|---|---|
| 90+ | Excelente |
| 70–89 | Bom |
| 50–69 | Precisa Atenção |
| <50 | Crítico |

Duas notas separadas: **Google** (todos os achados menos categoria `geo`) e
**IA** (só categoria `geo` — prontidão para ser citado por LLM).

Detalhe de implementação: o helper `scope()` devolve `{ affectedUrls, affectedCount }`.
`affectedUrls` é **amostra** (máx. 12, para não estourar a UI); `affectedCount`
é o total real. **A nota usa `affectedCount`.** Já houve bug por usar o
tamanho da amostra.

---

## 6. Bugs encontrados e corrigidos (com causa raiz)

Guardado porque cada um custou tempo e nenhum era óbvio.

### Nota da auditoria dura demais
Já descrito na seção 5. Penalidade fixa → proporcional.

### `max_tokens: 32000` exigia streaming
O SDK da Anthropic exige streaming acima de certo limite de tempo estimado.
Um artigo tem ~4.000 tokens. Baixado para **16.000** — margem suficiente e
sem a complexidade de streaming.

### Colisão de slug quando a geração falhava no meio
Se a geração quebrava, o rascunho ficava no banco. Tentar de novo com a
mesma keyword estourava no insert e o usuário ficava **preso naquela pauta**.
Corrigido com `uniqueSlug()`, que testa `-1`, `-2`... até achar livre.

### og:image apontando para caminho inexistente
No modo preview a base do tenant inclui `/b/demo-prod`. Uma URL relativa
resolvida contra ela virava `/b/demo-prod/api/og/...` — 404, preview social
quebrado. Corrigido com `tenantAssetOrigin()` (seção 4.2).

### Rotas de IA devolviam 500 com corpo vazio
Sem chave configurada, o SDK estourava por dentro e a tela travava sem
explicação. Criado `src/lib/ai-config.ts` com `isAiConfigured()` (valida o
prefixo `sk-ant-`). As rotas agora devolvem:
- **503** + mensagem clara quando não há chave
- **502** quando a IA falha em tempo de execução

### Chave da Anthropic salva mascarada na Vercel
Foi colado o valor **mascarado** que a UI mostra (`sk-ant-a•••`) em vez da
chave real. Uma rota de diagnóstico revelou o caractere `•` (U+2022) dentro
do header. Solução: colar a chave real, salvar, **redeploy**.
⚠️ Variável de ambiente na Vercel só passa a valer após novo deploy.

---

## 7. Segurança

- **`.githooks/pre-commit`** bloqueia commit com segredo: `sk-ant-api`,
  segredo do Supabase, chave de papel de serviço, chave AWS, chave PEM, e
  arquivos `.env` com valor real (ignora `.example`/`.sample`/`.template`).
  Ativar com:

  ```
  git config core.hooksPath .githooks
  ```

  O hook monta os padrões por concatenação de string de propósito — escrito
  inteiro, ele casaria consigo mesmo e bloquearia o próprio commit.

- **Proteção SSRF no crawler** (`src/lib/crawler.ts`): bloqueia localhost,
  IPs privados, link-local e protocolos não-http. 14 casos testados.

---

## 8. Banco de dados

Migrations em `supabase/migrations/`:
- `0001_init.sql` — workspaces, workspace_members, blogs, brand_dna,
  keywords, articles, internal_links, analytics_events
- `0002_ai_visibility.sql` — ai_queries, ai_visibility_checks
- `0003_site_audit.sql` — site_audits, audit_findings

Todas com RLS por workspace.

---

## 9. Estado atual — validado em produção

Rodado de ponta a ponta com dado real:

- ✅ Artigo real gerado (guia do Modelo 130, imposto espanhol) — 1.414
  palavras, 7 H2s, estrutura correta
- ✅ Publicado no blog; og:image renderizando
- ✅ Pageview registrado no analytics próprio
- ✅ Metadados SEO presentes: canonical, JSON-LD, Open Graph
- ✅ 56 testes passando (33 de parse+regras, 23 de proporcionalidade da nota)
- ✅ Auditoria: 25 páginas em ~4s; crawler: 200 páginas em ~5s

### SEO técnico por tenant (pronto)
`sitemap.xml`, `robots.txt` (crawlers de IA liberados **de propósito**),
`llms.txt` (índice em markdown para ChatGPT/Claude/Perplexity), `feed.xml`
(RSS), JSON-LD `Article`, URL canônica, capa gerada com a cor da marca que
serve também de preview ao compartilhar.

---

## 10. O que falta (em ordem de prioridade)

1. **Trava de qualidade do artigo** ← próximo
   Rodar as próprias regras de auditoria no HTML gerado **antes de deixar
   publicar**. Reprovar se: conteúdo raso (<300 palavras), sem H2, sem link
   interno, meta fora do tamanho. É a rede de segurança para quando a
   geração sair ruim — sem isso, artigo ruim vai ao ar com a marca do
   cliente. *Desenhado, não implementado.*

2. **Tela de ROI por artigo**
   "Este artigo trouxe 340 visitas e 6 conversas no WhatsApp." O dado de
   analytics **já existe**; falta só a tela. Muito retorno por pouco esforço.

3. **Ligar os achados da auditoria aos outros módulos**
   Achado "sem llms.txt" → botão "Habilitar Visibilidade IA".
   Achado "conteúdo raso" → botão "Gerar Artigo sobre X".

4. **Recuperação de senha** — não existe hoje. Cliente trancado para fora em
   um mês. É bloqueador comercial.

5. **Cron semanal de Visibilidade em IA** — para ter tendência de citação ao
   longo do tempo, não só uma foto.

6. **Cobrança / planos** — `plan` e `credits` já estão no schema; falta
   checkout e webhook (Paddle ou Lemon Squeezy).

7. **Agendamento de publicação** — `scheduled_at` já existe no schema; falta
   o cron que publica.

8. **Segundo provedor (Perplexity)** — API mais barata e devolve fontes
   citadas. O padrão de provedor já está pronto para receber.

9. **Domínio próprio automático** — hoje o DNS é manual; deveria provisionar
   via API da Vercel.

---

## 11. Como rodar

```
cd platform
npm install
cp .env.example .env.local   # preencher
npm run dev
```

Variáveis obrigatórias: `NEXT_PUBLIC_SUPABASE_URL`,
`NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`,
`ANTHROPIC_API_KEY`, `NEXT_PUBLIC_APP_DOMAIN`, `NEXT_PUBLIC_ROOT_DOMAIN`.
Opcionais: `DATAFORSEO_LOGIN`, `DATAFORSEO_PASSWORD`.

Em dev, `*.localhost:3000` funciona nativamente no Chrome/Edge/Firefox sem
mexer no arquivo hosts.

```
npm test     # 56 testes
npm run lint
npm run build
```

---

## 12. Mapa do código

```
src/
  proxy.ts                      resolve tenant, injeta x-tenant-base
  app/
    (auth)/                     login, signup
    (dashboard)/                audit, contents, strategy, visibility,
                                reports, settings, dashboard
    api/
      audit/run                 roda auditoria
      articles/generate         gera artigo (créditos, slug único, links)
      keywords/suggest          sugere keywords (+ DataForSEO)
      ai-visibility/run         checa citação da marca
      internal-links/crawl      lê sitemap do cliente
      og/[articleId]            capa gerada
      track                     analytics de primeira parte
    sites/[domain]/             blog público: home, artigo, sitemap,
                                robots.txt, llms.txt, feed.xml
    onboarding/                 5 passos, créditos por progresso
  lib/
    audit/          parse, rules (21), runner, types, 2 arquivos de teste
    ai-visibility/  provider (interface), claude-provider, questions, runner
    supabase/       client, server, admin, middleware
    anthropic.ts    prompts + structured output (Zod)
    ai-config.ts    isAiConfigured()
    citation.ts     detecção determinística de citação
    crawler.ts      crawl de sitemap + guarda SSRF
    tenant.ts       resolução de tenant e origens
    dataforseo.ts   volume de busca real (opcional)
```

---

## 13. Regras que não devem ser quebradas

- Nunca colocar segredo no código. O hook bloqueia, mas não confie só nele.
- Nunca usar o tamanho da amostra (`affectedUrls`) em cálculo de nota — use
  `affectedCount`.
- Achado de escopo de site não pode diluir por número de páginas.
- Toda rota que chama IA precisa de `isAiConfigured()` antes e `try/catch`
  em volta, com mensagem útil.
- Metadados e og:image usam `tenantAssetOrigin()`, não `tenantBaseUrl()`.
- Regras de auditoria continuam funções puras, sem rede.
- O blog do cliente nunca herda o título do app — sempre o nome da marca dele.

---

## 14. Mapa do que existe hoje

Legenda: ✅ testado rodando · 🟡 construído, não validado ponta a ponta ·
⬜ não existe

> A chave da Anthropic **deixou de ser bloqueio** — está configurada em
> produção e a geração já rodou de verdade. Não há mais item 🔴.

### Conta e configuração
| | |
|---|---|
| ✅ | Cadastro, login, logout |
| ✅ | Workspace (+ tela de recuperação se o usuário ficar sem um) |
| ✅ | Criar blog com subdomínio |
| ✅ | Onboarding de 5 passos creditando +1 artigo cada |
| ✅ | Dark mode (Claro/Escuro/Sistema) |
| 🟡 | DNA da Marca (formulário salva e alimenta o prompt; não cliquei ponta a ponta) |
| 🟡 | Cor da marca, botão CTA (link ou WhatsApp) |
| ⬜ | Recuperação de senha — **bloqueio comercial** |

### Conteúdo
| | |
|---|---|
| ✅ | Editor de artigo (título, corpo, SEO) |
| ✅ | Estratégia — keywords com funil, dificuldade e oportunidade |
| ✅ | Gerar artigo com IA — rodou em produção (1.414 palavras, 7 H2s) |
| ✅ | Publicar → artigo aparece no blog público |
| 🟡 | Volume de busca real (só com DataForSEO configurado) |
| ⬜ | Trava de qualidade antes de publicar — **maior risco aberto** |
| ⬜ | Agendamento (campo `scheduled_at` existe, falta o cron que publica) |
| ⬜ | Piloto automático (escolher pauta + gerar + publicar sozinho) |

### Blog público — a parte mais sólida
| | |
|---|---|
| ✅ | Home do blog + página de artigo |
| ✅ | Capa gerada com a cor da marca |
| ✅ | Preview ao compartilhar (WhatsApp/LinkedIn) |
| ✅ | `sitemap.xml`, `robots.txt`, `llms.txt`, `feed.xml` |
| ✅ | JSON-LD + canonical |
| ✅ | Rodando em produção |
| 🟡 | Domínio próprio (campo salva, DNS é manual) |

### Auditoria de SEO
| | |
|---|---|
| ✅ | 21 regras — 25 páginas em ~4s |
| ✅ | Nota proporcional ao alcance, separada para Google e IA |
| ✅ | Faixas nomeadas (Excelente / Bom / Precisa Atenção / Crítico) |
| ✅ | Histórico por site |
| ⬜ | Achado virar ação (botão "gerar artigo", "habilitar visibilidade IA") |

### Linkagem interna
| | |
|---|---|
| ✅ | Crawler de sitemap (200 páginas em ~5s, não duplica) |
| ✅ | Proteção contra SSRF (14 casos) |
| ✅ | Adicionar página manualmente |

### Analytics
| | |
|---|---|
| ✅ | Tela de Relatórios |
| ✅ | Contador subindo com visita real (confirmado em produção) |
| ⬜ | ROI por artigo — o dado já está no banco, falta a tela |

### Visibilidade IA (diferencial)
| | |
|---|---|
| ✅ | Dashboard: score, evolução, concorrentes, status por pergunta |
| ✅ | Detector de citação, determinístico (17 testes) |
| ✅ | Degrada com aviso claro sem a chave |
| 🟡 | Gerar perguntas / Analisar (chave já funciona, não rodei ponta a ponta) |
| ⬜ | Cron semanal (hoje é foto pontual, sem tendência) |
| ⬜ | Segundo provedor (Perplexity) — interface pronta, falta o adaptador |

### Negócio
| | |
|---|---|
| ⬜ | Cobrança (`plan` e `credits` já no schema, falta checkout e webhook) |
| ⬜ | Multi-blog na interface (o banco já suporta) |
| ⬜ | Conexão automática de domínio via API da Vercel |

**Leitura:** o motor está bom. Falta o que transforma em produto vendável —
trava de qualidade (risco), senha e cobrança (bloqueio), ROI e piloto
automático (valor percebido).

---

## 15. Design — "tinta e sinal"

Toda tarefa de interface invoca a skill `frontend-design` antes de escrever
código. Não é opcional.

**A regra que manda em tudo:** neste produto a cor já tem função. As faixas
de nota falam por cor. Se a marca também for saturada nesse espectro, o
cliente não sabe mais se a cor significa "marca" ou "resultado". Logo: base
neutra, uma cor de marca só, e verde/âmbar/vermelho reservados para dado.

| Papel | Token | Hex |
|---|---|---|
| Fundo claro | `slate-100` | `#f3f4f1` |
| Texto / fundo escuro | `slate-900` | `#15191c` |
| Marca (ação, link, ativo) | `cobalto-600` | `#1b3fcb` |
| Realce de citação | `realce` | `#dde3ff` |
| Nota excelente / bom | `nota-excelente` | `#1f6b45` |
| Nota atenção | `nota-atencao` | `#8a5b0f` |
| Nota crítico | `nota-critico` | `#9e2a20` |

Os neutros substituem os **valores** do `slate` do Tailwind em vez de
renomear ~500 classes: o slate padrão puxa para azul e brigava com o
cobalto. O `navy-*` virou `cobalto-*` por renomeação mecânica.

Tipografia: **IBM Plex Sans** na interface, **IBM Plex Mono**
(`font-display`) só onde o número é o produto — nota da auditoria, score.
Números levam a classe `.tabular`. **Regra que virou lei depois de
feedback real ("parece uma revista"): serifada e manchete editorial não
entram no painel.** O produto mede posicionamento - a referência visual é
instrumento (radar, medidor), não editorial. O veredito que abre cada tela
é sans semibold com a ação à direita, header de ferramenta; já foi frase
gigante serifada duas vezes (Instrument Serif, depois Plex Serif) e as
duas vezes leu como capa de matéria.

Decisões que valem regra:
- A cor fica na faixa, nunca no número. Pintar o "55" de vermelho obriga o
  cliente a decorar o significado das cores antes de ler a tela.
- Faixa aparece sempre em duas formas — filete colorido **e** palavra —
  para quem não distingue as cores.
- Nada de rótulo em CAIXA ALTA acima de conteúdo. Foi removido de todas as
  telas; é o tique mais denunciador de página gerada.
- A cor do cliente nunca assume texto branco: `src/lib/contrast.ts` decide
  entre papel e tinta pela luminância (WCAG). Vale para cabeçalho do blog,
  banner de CTA e capa gerada.
- O padrão do blog é tinta, não a cor do Know SEO — o blog é do cliente.
  Migration `0004` corrige o violeta pré-rebrand que sobrara no schema.

---

## 16. Google Meu Negócio (novo módulo)

Auditoria do perfil público do negócio no Google — mesma filosofia da
Auditoria SEO: determinística, sem precisar o cliente conectar nada.

**Por que só auditoria, e não gestão completa (responder avaliação, criar
post):** existem duas APIs do Google para isto, e são muito diferentes.

| | Places API (New) | Business Profile API |
|---|---|---|
| Autorização | só a nossa chave (projeto no Google Cloud) | OAuth por cliente **+** aprovação de acesso do Google |
| O que dá para ver | nome, endereço, status, telefone, site, horário, nota, nº de avaliações, fotos (contagem) | tudo isso + descrição, serviços, responder avaliação, criar post, métricas de ligação/rota |
| Bloqueio | nenhum, cai no primeiro dia | aprovação do Google pode levar semanas — fora do nosso controle, igual foi a chave da Anthropic |

Optamos pela Places API para o v1. **Não existe "descrição do negócio" nem
"serviços cadastrados" nem "o dono respondeu essa avaliação" no que
auditamos** — isso só a Business Profile API expõe, e exige o cliente
autorizar.

### Regras (7, determinísticas, sem rede — `src/lib/gbp/rules.ts`)

| Achado | Severidade |
|---|---|
| Perfil fechado (temporária ou permanentemente) | Crítico |
| Sem telefone | Alto |
| Sem site vinculado | Alto |
| Sem horário de funcionamento | Médio |
| Menos de 3 fotos | Ganho rápido |
| Menos de 10 avaliações | Ganho rápido |
| Nota abaixo de 4.0 | Informativo — não é "corrigível" com um clique, então não teria sentido cobrar como se fosse |

Nota final: peso fixo por severidade, sem diluição por alcance (aqui é um
perfil só, não várias páginas — a proporcionalidade da Auditoria SEO não se
aplica). Reutiliza as mesmas faixas nomeadas (Excelente/Bom/Precisa
Atenção/Crítico) via `scoreBand()`.

### Decisões de implementação

- **`NotaCard` foi extraído** de dentro de `audit-board.tsx` para
  `src/components/lede.tsx` — é o terceiro lugar que precisa de "nota de 0
  a 100 + faixa" (Google, IA, agora perfil no Google). Regra de três:
  na terceira repetição, vira componente compartilhado.
- **Confirmação do negócio:** a busca por texto pode achar o lugar errado
  (nome comum, cidade grande). A tela mostra nome + endereço encontrados
  logo na abertura, para o cliente confirmar antes de confiar na nota.
- **Custo:** cada campo pedido à Places API é cobrado. O field mask pede só
  o que as regras usam — nada de "trazer tudo e filtrar depois".
- **Credencial:** `GOOGLE_PLACES_API_KEY`, checada por `isGbpConfigured()`
  no mesmo padrão de `isAiConfigured()` — 503 com mensagem clara quando
  falta, resto do produto funciona normal.
- Schema (`0005_gbp_audit.sql`) espelha `site_audits`/`audit_findings` de
  propósito, sem `affected_urls`/`affected_count` (não fazem sentido para
  um perfil só).

### Pendências
- Ligar este módulo à corrente do painel Início (`src/lib/gargalo.ts`) —
  hoje ele fica de fora do diagnóstico de gargalo.
- Fase 2 (gestão via Business Profile API) segue bloqueada por aprovação do
  Google, fora do nosso controle.

---

## 17. Estratégia e Configurações no padrão do veredito

Mesma reforma da seção 15/16, aplicada às duas telas que ainda usavam o
formato antigo (título + subtítulo + lista de cards).

**Estratégia:** abre com `"N pautas esperando escolha"` em vez de título
genérico. Cada keyword virou linha com filete, não card - funil, dificuldade
e volume em uma frase corrida, sem pílula colorida decorativa (a pílula de
"oportunidade" antes era sempre verde, para os três valores possíveis -
cor que não distingue nada é decoração, não informação; virou texto plano).
Dificuldade reaproveita a cor das faixas de nota (fácil = mesma cor de
"saudável", difícil = mesma cor de "atenção") em vez de emerald/red cru.

**Configurações:** as três abas (DNA da Marca, Blog e Domínio, Interface)
ganharam abertura com veredito real, calculado a partir do dado:
- DNA da Marca: conta quantos dos 5 campos de voz estão preenchidos -
  "vazio" / "parcial: 3 de 5" / "completo".
- Blog e Domínio: usa `domain_status` do schema para dizer se o domínio
  próprio está ativo, aguardando DNS, ou com erro.
- Interface: sem diagnóstico (é config pura), mas com frase direta em vez
  de "Gerencie o tema da interface."

O bloco azul de ação em Linkagem Interna saiu pelo mesmo motivo do bloco
da Auditoria (seção 15): competia com o veredito no topo da tela.

### Espanhol residual eliminado
Sweep final encontrou e corrigiu: "Inicia sesión" (link no signup),
"Aún no hay páginas mapeadas", "páginas detectadas y guardadas",
"Detectar páginas automáticamente" (faltava o acento certo em português),
placeholder "suempresa.com/servicios", e comentários de código em
`src/app/page.tsx` e `signup/page.tsx`.

**Observação, não bug:** o DNA da Marca real do cliente de teste (blog em
`pt`) tem descrição e público-alvo escritos em espanhol - dado do próprio
cliente, não string da interface. O prompt já força a saída em português do
Brasil independente disso (seção 6), mas o conteúdo-fonte do DNA vale a
pena revisar com o cliente.

### NotaCard, Lede, Linha, Secao — vocabulário de tela estabelecido
Depois desta rodada, toda tela do painel (Início, Conteúdos, Auditoria,
Estratégia, Visibilidade IA, Google Meu Negócio, Relatórios, as 3 de
Configurações) usa o mesmo vocabulário de `src/components/lede.tsx`:
`Lede` (abertura com veredito), `Linha` (item de lista com filete),
`Secao` (rótulo de subseção), `NotaCard` (nota de 0-100 com faixa). Tela
nova deve usar essas peças antes de inventar layout próprio.

---

## 18. Análise de Mercado — a etapa que faltava antes da pauta

Pedido do cliente: "antes de fazer os blogs, fazer uma análise de mercado e
encontrar as maiores oportunidades, até visualmente, para agregar valor
para quem assinou o plano de SEO".

### A decisão que definiu o módulo: não inventar número

A Estratégia já sugeria pauta, mas `difficulty` e `opportunity_score` são
**opinião do modelo**, não dado de mercado (seção 14 e COMO_FUNCIONA). O
caminho fácil aqui era montar um quadrante bonito com esses campos e
chamar de análise de mercado. Isso seria um painel que mente — e num
produto que vende prova, o cliente descobre no primeiro cruzamento com
uma ferramenta de verdade.

Então o módulo só usa o que dá para medir sem comprar dado:

| Fonte | O que mede | Real? |
|---|---|---|
| Sitemap público dos concorrentes | quantos artigos cada um publicou por tema | sim, lido ao vivo |
| Search Console do cliente | impressão, clique e posição por termo | sim, dado do Google |
| `internal_links` do próprio cliente | o que ele já cobre | sim, do crawl que já existia |

**Volume de busca continua não existindo** enquanto a DataForSEO não for
ligada. A interface fala em "artigos publicados", nunca em "buscas" — a
regra está escrita no topo de `src/lib/mercado/temas.ts` porque é o tipo
de precisão que se perde numa refatoração distraída.

### Como o tema é extraído (tudo cálculo, zero IA)

Bigramas dos `<title>`, sem palavras vazias (pt + es). Bigrama em vez de
palavra solta porque "google ads" é tema e "google" é ruído.

Dois defeitos apareceram só ao rodar contra sites reais, e os dois viraram
teste:

1. **Assinatura variável no fim do título.** A remoção de boilerplate
   original casava a cauda inteira, e um concorrente real assinava
   "| Ranking comparado", "| Ranking actualizado", "| Ranking 2026" —
   caudas diferentes, mesma assinatura. Resultado: "ranking comparado"
   subia como tema de mercado. Agora a contagem é **por palavra da cauda**:
   "ranking" se revela repetida e cai.
2. **Um site sozinho abafando o mercado.** Um concorrente tinha 22 páginas
   de serviço com "agências SEO" e isso ficava em primeiro lugar. A
   ordenação passou a ser **largura antes de volume**: um tema que três
   concorrentes diferentes cobrem é evidência de demanda; um tema que só um
   cobre é o posicionamento dele — e a tela diz isso na própria linha.

Também não existe "oceano azul" aqui: tema que nenhum concorrente cobre
não entra. Cobertura zero num crawl não prova demanda nenhuma, prova só
que ninguém escreveu.

### A camada do Search Console

Duas situações de leitura direta, sem modelo no meio:

- **Página 2** (posição 11–20, ≥10 impressões): tem demanda, tem
  relevância reconhecida, e ninguém clica porque ninguém rola até lá.
- **Sem clique** (posição ≤10, ≥30 impressões, CTR <1%): o problema não é
  o conteúdo, é o título e a descrição no resultado.

Essa camada é extra, não requisito: se o token do Google falhar, o erro é
engolido e a análise de cobertura ainda vale.

### Detalhes que valem lembrar

- Os concorrentes sugeridos vêm do **Raio X - GEO** — domínios realmente
  citados no lugar da marca. Melhor ponto de partida que uma caixa vazia.
- As páginas do cliente são reaproveitadas de `internal_links` em vez de
  rastrear o mesmo site duas vezes; só cai no crawl ao vivo se aquela
  etapa nunca rodou.
- A barra de cada tema é normalizada pelo **maior total da lista**, não
  por linha: normalizada por linha, um tema com 2 artigos pareceria do
  mesmo tamanho de um com 22.
- "Gerar pauta" leva o tema e os títulos reais dos concorrentes para o
  prompt da Estratégia — a sugestão deixa de ser palpite no vácuo e passa
  a responder a uma lacuna medida.
- Medido em produção: 3 concorrentes de porte médio, ~18s.
- `Mercado` entra na barra lateral **antes** de Estratégia: a ordem da
  barra é a ordem do trabalho.

### Limite conhecido

Portal de notícia como concorrente polui o resultado (temas como "google
wallet", "iab spain" apareceram ao testar com um). É problema de escolha
de concorrente, não do cálculo — a tela orienta a apontar concorrentes
diretos.

---

## 19. Volume de busca real — Planejador de Palavras-chave do Google Ads

A Estratégia sempre foi o módulo mais frágil do produto pelo motivo escrito
na seção 14: `difficulty` e `opportunity_score` são leitura do modelo, não
dado de mercado. A DataForSEO resolveria, mas é paga e nunca foi ligada. O
Planejador de Palavras-chave resolve de graça, então virou a fonte padrão.

### A distinção que virou regra de esquema

O Google Ads devolve `competition` / `competitionIndex`, e o caminho
tentador era jogar isso no campo `difficulty` — "pronto, dificuldade agora é
real". Seria dado errado com cara de dado certo.

**`competition` é concorrência de ANUNCIANTES**: quantos estão dando lance
naquele termo. Não é dificuldade de ranquear organicamente. As duas andam
juntas em termo comercial ("advogado trabalhista madrid") e se separam por
completo em termo informativo — ninguém anuncia em "o que é tag canonical",
e ranquear ali pode ser dificílimo.

Por isso a migration 0009 cria `competition_index` como coluna própria, com
`comment on column` dizendo o que ela não é, e `difficulty` continua sendo
o que sempre foi. Na tela, as duas aparecem em linhas separadas e nomeadas:
o volume medido em cima, "Leitura da IA: ..." embaixo. Antes as duas se
misturavam na mesma frase e não havia como o cliente saber o que era medido
e o que era palpite.

### País: o parâmetro que ninguém lembra e que muda tudo

Volume de busca não existe solto — existe por país. "Agencia SEO" na Espanha
e no Brasil são números completamente diferentes, e o produto não pergunta
ao cliente onde ele vende.

A dedução é: **TLD do domínio primeiro, idioma como reserva**. O caso real
que forçou essa ordem está no banco — o blog `testando dataknow` tem
`language = 'pt'` e domínio `dataknow.es`, uma agência espanhola. Deduzir
pelo idioma traria volume do Brasil para decidir pauta na Espanha.

A dedução nunca fica escondida: a linha da pauta diz "1.900 buscas por mês
na Espanha". Palpite errado aparece na hora em vez de virar decisão em cima
do país errado. Se algum dia aparecer cliente `.com` vendendo em outro país,
aí sim vale um seletor por blog — não antes.

A preposição ("na Espanha", "no Brasil", "em Portugal") mora na tabela de
países junto do rótulo, não num `if` na interface: um ternário ali erraria
em metade dos países.

### Escopo somado à conexão existente

`adwords` entrou nos SCOPES da mesma conexão Google que já servia Search
Console e GA4. Uma tela de login para as três coisas. Consequência a lembrar
**toda vez que um escopo mudar**: a autorização antiga continua valendo com
os escopos velhos. Foi exatamente o que aconteceu com `userinfo.email` —
diagnosticado consultando a API com o refresh token guardado, que devolveu
apenas `webmasters.readonly` e `analytics.readonly`. Reconectar não basta se
o Google reaproveitar o consentimento: tem que revogar em
`myaccount.google.com/permissions` antes.

### Detalhes operacionais

- `GOOGLE_ADS_API_VERSION` é variável de ambiente porque o Google aposenta
  versões a cada poucos meses; virar a versão não deve exigir deploy.
- O corpo do erro do Google Ads é registrado no log (truncado em 800
  caracteres). É lá que aparece a causa real — token sem acesso básico,
  conta errada, versão morta. Sem isso a falha vira "não veio volume".
- Falha de volume nunca derruba a geração de pauta: é enriquecimento.
- `keywordSeed` aceita no máximo 20 termos por chamada; enviamos 8.
- **Sem campanha ativa gastando, o Google devolve faixas** em vez do número
  exato. Continua sendo medição do Google, e a tela de Integrações avisa.

### Oportunidade que ficou registrada e não foi feita

`generateKeywordIdeas` devolve, além dos termos que mandamos, **as ideias
relacionadas que o próprio Google sugere, já com volume**. Isso permitiria
inverter a Estratégia: em vez de a IA inventar keyword e o Google medir
depois, o Google propõe os termos reais e a IA escolhe os ângulos. É a
evolução natural do módulo — ficou de fora desta rodada só para não misturar
duas mudanças grandes na mesma entrega.

---

## 20. Raio X - GEO — o dia em que o diferencial parou de mentir

Revisão crítica do módulo (auditoria linha a linha, setembro/2026) encontrou
um defeito que invalidava a métrica que o produto vende como prova.

### O defeito

`claude-provider.ts` juntava **duas coisas diferentes no mesmo array**: as
fontes que o modelo de fato citou, e **todos os resultados brutos da busca**
— inclusive o que ele leu e descartou. O comentário no próprio código dizia
"Resultados brutos da ferramenta de busca" e logo abaixo fazia
`citationUrls.push(item.url)`.

Três consequências, todas graves num produto que vende prova de citação:

1. **Falso positivo direto.** Bastava o site do cliente aparecer no resultado
   de uma busca para a tela escrever "Citado como fonte, posição 1". O modelo
   podia nunca tê-lo mencionado.
2. **`position` não significava nada.** Era o índice num array misturado, e
   os blocos de busca entram antes do texto — ou seja, era aproximadamente a
   posição no SERP que o Claude consultou, vendida como posição na resposta.
3. **A lista de "concorrentes" era raspagem de SERP.** Por isso apareciam
   `semrush.com`, `sortlist.com`, `agencies.semrush.com` no banco real. E o
   lixo vazava: o painel Início chegava a anunciar "a IA cita semrush.com no
   seu lugar", e a Análise de Mercado usava essa lista para **sugerir
   concorrentes** — a ferramenta se auto-envenenava.

### A correção

`AiAnswer` passou a ter `citationUrls` **e** `searchResultUrls`, separados.
Só o primeiro prova citação.

O segundo não foi jogado fora, porque tem valor próprio e oposto:
`found_in_search` marca quando a busca **encontrou** a marca e o modelo
**escolheu outro**. É o diagnóstico mais acionável do módulo — o problema
não é ser descoberto, é o conteúdo da página. A tela diz isso com essas
palavras.

### Outras correções da mesma rodada

- **Diretório não é concorrente.** `isDirectory()` classifica agregadores,
  redes e enciclopédias numa lista própria (`directories`). Não são
  escondidos: viram uma seção com leitura própria — "quando a IA recorre a
  diretório é porque não achou empresa com resposta boa o bastante, e essa é
  a lacuna mais fácil de ocupar". Filtrado **na leitura também**, porque as
  checagens antigas continuam sujas no banco.
- **A tela afirmava algo falso.** Dizia "quando alguém pergunta ao ChatGPT"
  sobre dado 100% do Claude. Agora nomeia o motor medido, tirado do próprio
  registro (`provider`).
- **O detector estava cego.** `brand_names` e `brand_domains` existiam no
  schema desde o primeiro dia e **nunca tiveram tela** — o detector caía no
  nome do blog, que no banco de teste era "testando dataknow". Nenhuma
  menção real casaria nunca. O formulário agora vive em Configurações →
  Marca.
- **O blog hospedado contava como concorrente do próprio cliente.** Só
  `custom_domain` entrava nos domínios da marca; `dominiosDaMarca()` agora
  inclui `subdominio.ROOT_DOMAIN`.
- **Menção pelo endereço escrito.** "Visite clinicamadrid.es" no corpo da
  resposta não casava, porque só o *nome* era procurado no texto.
- **`run_id`.** A rodada era deduzida agrupando por `checked_at::date`. Duas
  análises no mesmo dia viravam um ponto só com totais somados — "15
  perguntas" virava "30" — e uma rodada que atravessasse a meia-noite se
  partia em duas. Agora cada rodada tem identidade; a data segue valendo
  como reserva para as linhas antigas.
- **O botão travava.** `call()` não tinha `try/catch`: função que estourasse
  o tempo limite deixava "Analisando..." preso até recarregar a página.
- **`answer_excerpt` era gravado e nunca exibido.** Agora é a prova do
  veredito, dentro da linha da pergunta. Subiu de 500 para 2000 caracteres,
  porque 500 cortavam no meio da frase que recomendava o concorrente.

### O laço que faltava

O módulo media a derrota e parava ali, com o gerador de artigo na tela ao
lado. Agora cada pergunta perdida tem **"Escrever a resposta"**, que leva a
pergunta ao prompt da Estratégia com instrução própria: ângulos concretos e
verificáveis, porque modelo não cita folheto.

É o único fosso disponível aqui. Profound, Peec e Otterly medem GEO melhor
que nós e **nenhuma delas escreve o conteúdo**. Medir é commodity; responder
não é.

---

## 21. Auditoria — de conferidor de tags para auditoria técnica

Mesma revisão crítica da seção 20. A evidência que abriu o caso foi empírica:
rodando contra dois sites reais, `dataknow.es` tirava 93 e
`isocialweb.agency` tirava 94 — duas empresas diferentes, notas quase
idênticas, ambas em "Excelente", com três e seis achados cosméticos. **A nota
não discriminava.**

### A linha que apagava metade do SEO técnico

`crawler.ts` fazia `return res.ok ? res : null`. Tudo fora da faixa de
sucesso era descartado, e isso eliminava por construção a categoria inteira:
sem status não há 404, não há 500, não há cadeia de redirecionamento, não há
comparação entre o que o sitemap anuncia e o que o site entrega.

E produzia um efeito perverso na nota: as páginas quebradas sumiam da
amostra e `totalPages` encolhia junto. **Quanto mais quebrado o site, mais
limpa a amostra que sobrava para avaliar.**

`fetchComStatus()` agora devolve status e URL final sem descartar nada.
`safeFetch` continua existindo com o mesmo contrato de antes, construído em
cima dele, para não mexer na linkagem interna.

Duas regras novas nascem desse dado, e as duas trazem **o valor medido na
evidência** em vez de repetir a definição da regra:

- `URLS_QUEBRADAS` — separa "respondeu erro" de "não respondeu" (timeout,
  DNS, TLS são problemas diferentes de um 404), e sobe para crítico quando
  há 5xx, porque erro de servidor faz o Google reduzir o rastreamento do
  site inteiro.
- `URLS_REDIRECIONADAS` — o endereço anunciado não é o final. Pegou de
  primeira, em site real: `isocialweb.agency → www.isocialweb.agency/`.

### Falsos positivos que estavam em pé

**`ROBOTS_BLOCKS_ALL` ignorava o agrupamento por User-agent.** Procurava
`Disallow: /` em qualquer lugar do arquivo. Um site que bloqueia rastreador
de IA — hoje comum — era acusado de bloquear o site inteiro, severidade
crítica, **−30 pontos**. Site saudável caía de 100 para 70.
`robotsBloqueiaTudo()` agora monta os grupos e respeita a precedência real:
se existe grupo do Googlebot ele manda, senão vale o curinga. Grupo de outro
agente não diz nada sobre indexação no Google.

**`alt=""` era contado como imagem sem alt** — e `alt=""` é a marcação
*correta* de imagem decorativa em WCAG. O próprio texto de correção da regra
dizia isso, e havia um teste congelando o comportamento errado. Corrigido o
código e o teste. Efeito medido: `dataknow.es` perdia 9 achados falsos e
subiu de 93 para 96.

**O botão travava.** `handleRun` não tinha `try/catch`: auditoria que
estourasse os 120s deixava "Analisando..." preso até recarregar a página — e
estourar é plausível num site grande.

### O que a mudança fez com as notas

| Site | Antes | Depois | Por quê |
|---|---|---|---|
| dataknow.es | 93 | 96 | sumiram 9 achados falsos de `alt=""` |
| isocialweb.agency | 94 | 90 | apareceu um redirecionamento real |

As duas notas se moveram em **direções opostas**. É exatamente isso que
poder de discriminação significa: antes as duas eram 93 e não diziam nada.

### O que continua faltando (ordem de retorno)

1. Link quebrado de verdade: os `<a href>` ainda são só contados, nunca
   requisitados. O `fetchComStatus` já é a peça que faltava.
2. Peso por importância de página — `noindex` na home de um site de 25
   páginas ainda dilui para 4,5 pontos e a nota fica "Excelente".
3. Piso da nota IA. Sem `llms.txt`, sem schema e sem H2, o pior caso ainda
   é ≈70, que é faixa "Bom".
4. `LOW_INTERNAL_LINKS` mede outlink e o texto fala de inlink — mede a coisa
   errada e quase nunca dispara.
5. SPA client-side ainda vira relatório de lixo (título duplicado e H1
   ausente em tudo). Precisa detectar o padrão e avisar, não pontuar.

---

## 22. Raio X - GEO em segundo plano, três assistentes, e a auditoria que se acompanha

Três pedidos do cliente numa mensagem só: o GEO "é muito demorado, e se eu
sair do radar ele para e se clicar em analisar volta de novo"; "precisamos
nos encontrar também fora do Claude, ChatGPT e Perplexity"; e, na
Auditoria, "como auditoria o cliente pode fazer umas 3 e não querer mais —
o que fazemos para ter recorrência?".

### Por que o GEO "parava"

Não parava por acaso: era a arquitetura. A rota rodava a análise **dentro
da requisição do navegador**, as perguntas **uma de cada vez**, e só
gravava no banco **no fim**. Quinze perguntas com busca na web, ~20s cada,
davam cinco minutos. Sair da tela ou estourar o tempo perdia a rodada
inteira, inclusive o que já tinha respondido — e ao voltar, nada dizia que
havia algo rodando, então o clique recomeçava do zero.

Quatro mudanças, cada uma matando um pedaço do problema:

1. **`after()` do Next 16** — a rota cria a rodada, responde na hora com o
   identificador, e o trabalho continua depois que a resposta voltou
   (`maxDuration = 300` vale para o `after`). A análise deixou de depender
   da tela aberta.
2. **Paralelo, seis por vez** — trinta consultas (dez perguntas × três
   motores) em cerca de dois minutos, contra cinco minutos para quinze
   consultas em série.
3. **Grava a cada resposta** — rodada interrompida deixa no banco tudo o
   que chegou até ali.
4. **`ai_visibility_runs`** (migração 0011) — a rodada tem registro próprio.
   A tela reabre em "12 de 30" quando o cliente volta, consulta o progresso
   a cada 3s em `/api/ai-visibility/status`, e mostra as respostas
   conforme chegam. Clique duplo devolve a rodada em curso em vez de abrir
   outra. Rodada "rodando" há mais de 10 minutos é órfã — morreu sem fechar
   — e é encerrada como erro para não travar o botão para sempre.

**Dez perguntas, não quinze.** Com três motores, cada pergunta custa três
consultas com busca. Gerar perguntas novas agora **substitui** o conjunto
(desativa as antigas): antes elas se acumulavam, e como a nota é "citadas /
total da rodada", o denominador mudava e a evolução deixava de ser
comparável.

### Três assistentes

`OpenAiProvider` (API de Responses com `web_search`) e `PerplexityProvider`
(`sonar`), ao lado do Claude, cada um ligado por uma chave de ambiente —
sem chave, o motor simplesmente não entra na rodada. A separação entre
citação e resultado de busca da seção 20 vale nos três: no ChatGPT, as
anotações `url_citation` são citação e `web_search_call.action.sources` é
busca; no Perplexity, `citations` e `search_results`.

Formatos confirmados na documentação oficial de cada um antes de escrever.
Duas proteções porque os dois trocam de interface com frequência: o modelo
da OpenAI e o endpoint do Perplexity ficam em variável de ambiente, e o
Perplexity cai para o endpoint histórico se o atual devolver 404.

**O Claude continua no Opus 5.** A regra do projeto é não trocar modelo sem
o dono pedir. O ganho de velocidade veio do paralelismo, que era o gargalo
real — não do modelo. O Sonnet 5 suporta a mesma ferramenta de busca e fica
como opção se o custo por rodada pesar.

**A tela passou a ler a rodada em duas camadas.** Com três motores, "citado
em 3 de 30" não diz nada: o cliente pensa em perguntas. O veredito conta
perguntas em que a marca apareceu em *pelo menos um* assistente, e um
placar mostra cada motor separado — a divergência entre eles é a
informação, porque cada um busca num índice diferente. Motor sem chave
aparece apagado com "Sem chave configurada", em vez de sumir.

### A auditoria que se acompanha

A resposta à pergunta da recorrência não é uma feature, é uma mudança de
natureza: **auditoria é um exame; o que se vende é acompanhamento.** SEO
não muda na hora — a correção de hoje aparece em semanas. Sem comparação,
cada auditoria nova é uma lista parecida com a anterior, "adiantou?" fica
sem resposta, e é por isso que o cliente para de voltar.

- **`compararAuditorias()`** casa achados pelo `code` (o título muda com o
  número de páginas; o código não) e devolve resolvidos, novos, e os que
  persistem — marcando os que estão atingindo menos páginas (correção em
  andamento) ou mais (piorando). A tela abre dizendo "Desde a auditoria
  anterior: 2 problemas resolvidos, 1 novo" e mostra a nota antes → depois.
  A anterior é sempre do **mesmo site**: comparar domínios diferentes
  fabricaria "resolvidos" que nunca foram corrigidos.
- **Acompanhamento semanal** (`/api/cron/semanal`, toda segunda às 7h UTC,
  `vercel.json`) reaudita o último site auditado e refaz o Raio X - GEO de
  cada blog, sem ninguém clicar. Critério "rodou há mais de seis dias", não
  "é segunda-feira" — o que não coube num disparo entra no seguinte.
  Protegido por `CRON_SECRET`: sem ele a rota recusa tudo, e a tela **não
  promete** reauditoria automática (a página só mostra a frase quando o
  segredo existe).
- **`registrarAuditoria()`** saiu da rota para `src/lib/audit/salvar.ts`:
  agora são dois caminhos que auditam, e duas cópias do fluxo divergiriam
  na primeira correção. A auditoria manual não escreve a coluna `origem`,
  então continua funcionando mesmo antes de a 0011 ser aplicada.

### Mercado

O aviso do Search Console aparecia só depois de uma análise concluída —
o cliente descobria que faltou dado depois de rodar. Agora aparece desde o
início, como link direto para Integrações.

### Pendências registradas

- Alerta por e-mail quando a reauditoria semanal encontra algo **novo**
  (404, `noindex` que apareceu). É o que traz o cliente de volta sem ele
  lembrar de abrir o painel — precisa de provedor de e-mail.
- Crédito por rodada do Raio X - GEO. Continua sem débito, e agora é a
  operação mais cara do produto: até trinta consultas com busca na web.

---

## 23. Acabamento de instrumento — o painel "elitizado"

Pedido do dono: "melhorar muito o design, deixar elitizado", usando as
skills de design instaladas (`impeccable` conduzindo, `ui-ux-pro-max` na
checagem de UX e acessibilidade, `frontend-design` já regra da casa).

### A leitura que definiu a direção

Premium num painel de ferramenta não vem de enfeite, vem de **rigor** — o
mesmo que separa um instrumento de medição caro de um barato. A identidade
da seção 15 ficou intacta (paleta, IBM Plex, nada de serifada, nada de
cara de revista). O que faltava era acabamento de sistema, e o levantamento
provou com números:

- **Não existia botão.** Havia mais de 20 botões principais escritos à mão,
  em 5 variações de altura e espaçamento, e 26 campos com 4 variações.
- **Zero estados de foco desenhados.** Quem navega por teclado via o
  contorno padrão do navegador, diferente em cada um.
- **Coluna de 768px em todas as telas** — uma das causas do "parece
  revista" registradas na seção 15 e nunca atacada.
- **O texto secundário não passava no contraste.** `slate-500` dava 3,6:1
  sobre o fundo, abaixo dos 4,5:1 exigidos para texto pequeno.

### O que mudou

- **`src/components/ui.ts`** — `botao()`, `campo()` e `pagina()`. Funções
  que devolvem classe, não componentes: servem igual para `<button>`,
  `<Link>` e `<a>`. Botão com filete claro no topo e sombra curta (lê como
  tecla), estado de pressionado, e **44px em tela de toque**
  (`pointer-coarse:`) mantendo o compacto no mouse. A troca nos 23 arquivos
  foi feita por script sobre `className` literal; o que estava escrito de
  outro jeito foi convertido à mão.
- **Alturas medidas, não estimadas.** Campo e botão lado a lado agora têm
  38px os dois (antes 38 e 36). Conferido no DOM renderizado.
- **`slate-500` escurecido para `#6a716b`**: 4,7:1 no fundo, 5:1 no branco.
  Um token corrigiu o contraste do texto secundário do app inteiro.
- **Superfícies do navegador** em `globals.css`: seleção de texto no realce
  da citação, cursor e barra de rolagem na paleta, `color-scheme` escuro
  no modo escuro, e `:focus-visible` desenhado para o app inteiro.
- **A régua** — a única ousadia do painel. A `NotaCard` mostra a nota numa
  escala graduada de 0 a 100 com marcas altas exatamente nos limiares das
  faixas (50, 70, 90), os mesmos de `scoreBand()`. O cliente vê que 88 é
  "Bom" *e* que está a dois pontos de "Excelente". Vem do mundo do
  instrumento de medição, não é decoração: a escala é a real.
- **Moldura** — barra lateral agrupada pela ordem do trabalho
  (Diagnóstico → Produção → Resultado), com o blog operado no topo e os
  créditos como leitura em mono. Item ativo sobe para a superfície branca,
  como tecla pressionada. **No celular vira topo com menu** — antes a barra
  fixa de 240px ocupava a tela; fechado, o menu sai também da ordem do Tab
  (`invisible` junto com o deslize) e fecha no Esc.
- **Largura** — telas de análise em 1024px (`pagina()`), formulários em
  768px (`pagina("estreita")`): campo largo demais obriga o olho a
  atravessar a tela para ler o rótulo.
- **O veredito virou `<h1>`.** Era `<p>`: as telas não tinham título para
  leitor de tela nem para navegação por cabeçalho.

### Um erro de conteúdo que a inspeção visual pegou

O Raio X - GEO ainda abria com "no seu lugar apareceu agencies.semrush.com" —
o dado anterior à correção da seção 20. O filtro de diretório na leitura
tinha ido para o Início e o Mercado e **faltado na tela do próprio Radar**.
Só apareceu olhando a tela renderizada com dado real; nenhum teste pegaria.

### Como a revisão visual foi feita

Sem sessão de login no navegador do agente, foi criada uma vitrine local
(`src/app/vitrine`) que renderiza as telas reais com o dado real pelo
client admin. Devolve 404 em produção e **não é versionada**
(`.git/info/exclude`). Uma rodada de inspeção (claro, escuro, celular),
correção em lote, uma rodada de confirmação — e o detector da `impeccable`
rodou uma vez no fim, com zero achados.

### Regras que ficam

- Botão, campo e largura de tela vêm de `ui.ts`. Controle escrito à mão é
  regressão.
- Contraste de texto secundário é medido, não estimado.
- A régua é a única assinatura visual. Não replicar o gesto em outras
  telas como enfeite — ela vale porque a escala é real.

## 24. Pesquisa de mercado — o que um SEO de 25 anos ensina (Daniel Sócrates)

Setembro/2026. Estudo do perfil @danielsocrates.seo (44,8 mil seguidores,
CEO da SEO Genome, autor do livro "SEO de Entidade", no ramo desde 2001),
posts das últimas semanas + site da agência. O que ele ensina, e o que
disso vira funcionalidade nossa.

### O que ele martela, resumido

1. **Entidade é a tese central** (o livro inteiro é sobre isso): "o Google
   não ranqueia texto, ele escolhe quem responde". Máquina só cita quem
   ela reconhece como entidade: nome, categoria, relações, dado
   estruturado. Demonstração dele: colar o texto do site na ferramenta de
   linguagem natural do Google — texto genérico ("líder de mercado,
   soluções inovadoras") devolve "nenhuma categoria encontrada".
2. **A IA copia de um punhado de fontes**: ~15 domínios concentram ~68%
   das citações de ChatGPT/Claude/Gemini/Perplexity/AI Overviews, e quase
   nenhum é o site da empresa — são perfis e fichas de terceiros (YouTube
   subiu, Reddit despencou). "Confira em quais desses 20 você aparece."
3. **Search Console é a mina subaproveitada**: relatório novo de IA
   generativa (AI Overviews/AI Mode dentro de Desempenho); a caixinha
   "Search generative AI" em Configurações (incluir/excluir das respostas
   de IA, já vem marcada); consultas em posição 11–20 = "o tráfego mais
   barato que você tem"; propriedades de rede social (Instagram/TikTok/
   X/YouTube) sem precisar de site.
4. **Conteúdo único vence produção em série**: o Google recompensa
   experiência própria, casos, opinião — o que máquina e concorrente não
   copiam. Responder pergunta real (AnswerThePublic, modelo Quora) é o
   conteúdo que a IA cita.
5. **SEO local como reforço de sinal**: perfil do Google, foto com
   geolocalização, NAP consistente.
6. **Método da agência dele** = Diagnóstico → Plano → Execução → Medição
   ("linha de base antes, série depois"), com silos de conteúdo.

### O que já temos e ele valida

- A corrente do Início é o método dele em tela (diagnóstico → pauta →
  conteúdo → medição).
- O Raio X - GEO mede citação de verdade em 3 motores — ele só consegue
  oferecer isso ao cliente via relatório manual.
- "Página 2" via Search Console já é a seção "onde você já quase ganha"
  do Mercado.
- O filtro de diretórios nas citações já separa "fonte" de "rival".

### O que incluir (prioridade da pesquisa)

1. **Auditoria de Entidade** — categoria nova de regras: JSON-LD de
   Organization/LocalBusiness com nome+categoria+sameAs; nome consistente;
   detector de texto genérico na home (frases vazias tipo "líder de
   mercado") = o teste "seu site fala de nada pra máquina". Já parseamos
   JSON-LD; é estender regra, não motor.
2. **Fontes que a IA usa no seu mercado** — já gravamos citações e
   resultados de busca das rodadas do Radar; agregar por domínio e
   mostrar "a IA se apoia nestes sites no seu setor; você aparece em X
   deles", com ação por fonte. Dado real nosso, ninguém pequeno tem.
3. **DNA da marca com experiência própria** — campos para casos,
   números e opiniões, injetados na geração; trava de qualidade que
   recusa artigo genérico (detector determinístico de frase vazia).
4. **Checklist Search Console na Auditoria** — itens educativos: caixinha
   de IA generativa conferida, relatório de IA generativa aberto,
   posições 11–20 revisadas. Quando a API expor o relatório de IA,
   puxar para o Mercado.
5. **Pautas-pergunta** — pauta tipo "pergunta respondida" com FAQ schema
   no artigo publicado (é o formato que a IA recorta).
6. **Sinais locais na auditoria** (enquanto o módulo GMN espera o
   cartão): LocalBusiness schema, endereço visível no rodapé, telefone.

## 25. Auditoria de Entidade e as fontes que a IA usa (itens 1 e 2 da seção 24)

### Auditoria de Entidade — `src/lib/audit/entidade.ts`

Cinco regras novas, todas na nota **IA** (categoria `geo`, sem migração):

| Código | Severidade | O que mede |
|---|---|---|
| `SEM_ENTIDADE` | alto (médio se o site não tem schema nenhum) | nenhum bloco Organization/LocalBusiness |
| `ENTIDADE_SEM_SAMEAS` | médio | organização sem link para os próprios perfis |
| `ENTIDADE_INCOMPLETA` | ganho rápido (médio se falta endereço/telefone de negócio local) | name, url, logo, description, address, telephone |
| `ENTIDADE_NOME_INCONSISTENTE` | ganho rápido | a empresa com mais de um nome entre páginas |
| `TEXTO_GENERICO` | médio, proporcional | ≥2 frases de folheto na mesma página ("líder de mercado", "soluciones innovadoras") |

Decisões:
- As quatro de entidade são **de site inteiro** (`SITE_INTEIRO` em
  `rules.ts`): a identidade da empresa é uma só, não dilui por página.
- `SEM_ENTIDADE` cai para médio quando o site não tem schema nenhum,
  porque `NO_SCHEMA` já cobra essa ausência por página — cobrar cheio nos
  dois puniria duas vezes.
- Vale a **ficha mais completa** do site: se uma página tem tudo, o que
  falta nas outras não impede o reconhecimento.
- Tipo múltiplo (`["Organization", "ProfessionalService"]`) usa o mais
  específico — é ele que diz se a empresa tem endereço físico. `Service`
  puro é oferta, não organização, e fica de fora.
- A lista de frases de folheto é conservadora: só entra o que não carrega
  fato em contexto nenhum. "Experiência" sozinho pode ser fato; "soluções
  inovadoras" nunca é. Duas frases na página, não uma: uma pode ser
  descuido num texto que tem fato.
- `tsconfig` ganhou `allowImportingTsExtensions`: é o primeiro módulo da
  auditoria importado por valor por outro, e os testes rodam no node puro,
  que exige a extensão.

Validado contra sites reais: `dataknow.es` ganha 2 achados verdadeiros
(sem `sameAs`; ficha sem logo e endereço); `isocialweb.agency` passa
limpo; o `seogenome.com` do próprio Daniel Sócrates tem a Organization sem
`sameAs` (o link para Instagram está só na pessoa) — a regra acerta.

### As fontes que a IA usa — `src/lib/ai-visibility/fontes.ts`

Substitui no Radar as listas "quem a IA cita no seu lugar" e "diretórios",
que mostravam um número grande e igual em cada linha ("1, 1, 1") e nada
sobre onde o cliente estava. Agora é uma lista só:

- Cada fonte com barra de **perguntas em que aparece / total da rodada**,
  tipo (concorrente ou plataforma) e em quais assistentes.
- **A linha "Seu site" entra na posição que a marca ocupa** — ver o
  próprio site atrás de um diretório é o argumento inteiro.
- Abertura: "A IA se apoiou em 46 sites diferentes para responder as
  perguntas do seu setor. O seu não é um deles." A frase de concentração
  ("as 5 maiores levam X%") só aparece a partir de 40%: num mercado de
  cauda longa, "5 sites levam 15%" é verdade que não diz nada.
- Ação dita uma vez por tipo, não um botão por linha: plataforma = ter
  perfil completo nela; concorrente = comparar no Mercado.
- Zero chamada nova: tudo sai do que as checagens já gravam. Diretório
  misturado em `competitors` (checagens antigas) é reclassificado na
  leitura.

## 26. Navegação lenta no painel — "parece que travou"

Queixa do dono: clicar para mudar de tela demorava, e o cliente podia
achar que o sistema tinha travado. Medido antes de mexer:

- Supabase e as funções da Vercel estão na mesma costa (iad1), banco a
  ~100ms. **Região não era o problema.**
- O **servidor de autenticação** do Supabase levava **300–700ms** por
  chamada — e era chamado **duas vezes a cada clique** (`getUser()` no
  proxy e de novo na página), antes de qualquer consulta de dado.
- Nenhuma tela do painel tinha `loading.tsx`. Todas são dinâmicas (dependem
  da sessão), e a doc do Next 16 é explícita: rota dinâmica sem
  `loading.tsx` não é pré-carregada e o clique espera o servidor inteiro
  sem mudar nada na tela.

O que mudou:

1. **`(dashboard)/loading.tsx`** — esqueleto no formato das telas (veredito
   com ação, linhas com filete). O Next pré-carrega esse esqueleto junto
   com os links do menu, então a tela troca **no instante do clique**.
2. **`getClaims()` no lugar de `getUser()`** no proxy e em
   `requireUserAndWorkspace`. O projeto assina o token com ES256 (conferido
   no JWKS), então a assinatura é verificada localmente contra a chave
   pública — é a recomendação atual do Supabase. O dado continua protegido
   pelo RLS; o token vencido continua sendo renovado no proxy.
3. **`cache()`** do React em `requireUserAndWorkspace` e
   `getWorkspaceBlogs`: layout e página pediam a mesma coisa na mesma
   requisição.
4. Vínculo e workspace **numa consulta só**, pelo relacionamento
   (`workspace:workspaces(*)`).
5. **Sinal no item do menu** (`useLinkStatus`): um ponto cobalto pulsa no
   item clicado enquanto a tela não entra — para o caso de o esqueleto
   ainda não ter sido pré-carregado (rede lenta, primeiros segundos).
   Tamanho fixo, só troca opacidade, para não empurrar o texto.

Resultado esperado por clique: de ~2 idas ao servidor de autenticação +
~5 consultas em sequência para 0 idas à autenticação + ~2 consultas antes
do dado da tela — e resposta visual imediata.

Atenção: o pré-carregamento só existe em produção (`next dev` não
pré-carrega). Testar a sensação de velocidade no deploy, não local.

## 27. A jornada do site — auditoria que retém

Pedido do dono, pela segunda vez: "o cliente faz 2 ou 3 auditorias, a nota
sobe e pra ele está bom". O histórico real confirma o padrão — o blog de
teste foi de 55 para 96 e parou. A seção 22 já tinha a comparação e a
reauditoria semanal; faltava **dizer ao cliente por que continuar, e
quando**.

### A tese

Nota alta é o começo da parte que dá resultado, por dois motivos que a
tela agora diz com data:

1. **O Google não reage na hora.** A correção vale no site no minuto em que
   é feita; a posição muda de 2 a 8 semanas depois. Quem para no dia em que
   a nota sobe perde a janela em que o efeito aparece.
2. **Site não fica parado.** Página nova, plugin, link que quebra — e
   ninguém avisa.

### O que entrou — `src/lib/audit/jornada.ts` (função pura, 6 testes)

- **Quatro etapas em sequência real**: Diagnóstico → Correção → Efeito no
  Google → Manutenção. A correção termina na primeira auditoria depois da
  qual nenhuma outra voltou a ter item crítico ou alto (se um alto
  reapareceu, conta da recuperação). O efeito é a janela de 14 a 56 dias
  depois dela, com as datas escritas. Manutenção começa quando a janela
  fecha.
- **Próxima verificação, com data e motivo** — substitui o card "Páginas
  analisadas", que ocupava o lugar mais nobre da tela sem pedir ação:
  - item alto aberto → "Agora": corrigir e rodar de novo, porque a
    auditoria confirma no site na hora;
  - correção há menos de 14 dias → 7 dias depois: confirmar que se manteve;
  - estável → mensal; vencida → "Atrasada", com a data da última;
  - com `CRON_SECRET` → a próxima segunda, 7h UTC, marcada como automática.
- **Gráfico de evolução** das notas Google e IA, com os limiares 50/70/90
  da régua e a frase "desde 04/09 a nota subiu 41 pontos". É a recompensa
  visível do trabalho — o motivo para voltar e ver a linha continuar.
- **Ação por etapa**: na janela do efeito, Mercado (o que o Google já
  mostra) e Estratégia; em manutenção, Raio X - GEO e Estratégia. A auditoria
  deixa de ser fim de linha e aponta para os módulos que fazem crescer.

### Decisões de gráfico (skill de dataviz)

- Cores validadas no validador da skill contra os dois fundos. Cinza para a
  série IA **reprovou** (lê como desativado); a paleta ficou em dois passos
  do cobalto — Google `cobalto-600`/`#7389f1` (escuro), IA `#94a6fa`/
  `#3450d4` — com a IA **tracejada** como segunda codificação e rótulos
  diretos no fim das linhas (o tom claro tem contraste abaixo de 3:1, e o
  rótulo é a compensação exigida).
- Um eixo só. Piso da escala na dezena abaixo da menor nota (nunca acima de
  40), escrito no eixo: com piso 0 o gráfico era metade vazio.
- SVG esticado só para linhas e grade (`vector-effect: non-scaling-stroke`);
  pontos, rótulos e dica em HTML por cima, para o texto não deformar.
- Dica ao passar o mouse ou focar pelo teclado em qualquer ponto da faixa
  vertical, e tabela escondida para leitor de tela.

### Pendência que fecha o laço

Lembrete por e-mail na data da próxima verificação e quando a reauditoria
semanal achar algo **novo**. É o que traz o cliente de volta sem ele
lembrar de abrir o painel — depende de provedor de e-mail.

## 28. Google Ads: o token morreu, a versão morreu, e a tela passou a medir

Ao passar o passo a passo do Planejador de Palavras-chave para o dono,
três coisas apareceram — todas descobertas batendo na API de verdade com o
token guardado no banco, não lendo documentação:

1. **A versão padrão estava morta.** `v21` (nosso default) devolve 404. Só
   `v22` a `v26` respondem, medido em setembro/2026. O padrão virou `v26`.
2. **O developer token foi aposentado** pelo Google em 9/9/2026: "optional
   and ignored by the API servers". O nível de acesso passou a ser do
   **projeto do Google Cloud** que gera as credenciais OAuth. Nosso
   `isGoogleAdsConfigured()` exigia o token — travaria para sempre quem
   cria a conta hoje e nunca vai receber um. A função foi removida.
3. **O nível concedido por padrão (Explorer) bloqueia justamente o
   Planejador** (`KeywordPlanIdeaService` está na lista de serviços de
   planejamento restritos). Precisa pedir **Básico**, que hoje é aprovado
   em minutos na página da Google Ads API dentro do Cloud Console.

E a conexão real do banco tinha só `webmasters.readonly` e
`analytics.readonly` — o escopo `adwords` foi somado ao código depois, e o
Google reaproveita o consentimento antigo. Sem revogar em
`myaccount.google.com/permissions`, reconectar não adianta.

### O que mudou no código

- **A conta de anúncios é descoberta sozinha** (`listAccessibleCustomers`):
  `GOOGLE_ADS_CUSTOMER_ID` virou opcional, e ideia de palavra-chave não
  muda de conta para conta. Um passo manual a menos para ativar.
- **`diagnosticarGoogleAds()`** pergunta ao Google o que a conexão consegue
  fazer e devolve um de cinco estados: sem conexão, sem escopo, sem conta
  de anúncios, sem acesso ao Planejador, pronto. A tela de Integrações
  mostra o estado medido e, quando falta acesso Básico, os três passos
  para resolver. Antes ela dizia "ligado" com base numa variável de
  ambiente, enquanto a API recusava toda chamada.
- O gate por variável saiu de `keywords/suggest`: o volume é enriquecimento
  e já degrada sozinho.

**Regra que fica:** credencial de terceiro se verifica chamando, não
lendo `process.env`. Este módulo passou semanas "configurado" sem nunca ter
respondido uma vez.

## 29. Senha e multi-cliente — dois dos três bloqueadores comerciais

Item 2 da avaliação (seção em `docs/AVALIACAO.md`): sem recuperação de
senha, sem cobrança e sem multi-cliente não existe venda. Dois foram
resolvidos aqui; cobrança depende de decisão de negócio.

### Recuperação de senha

- `/esqueci` → `resetPasswordForEmail` com `redirectTo` para
  `/api/auth/confirmar?destino=/nova-senha`.
- **A rota aceita os dois formatos de link** (`code` do fluxo PKCE e
  `token_hash` + `type` do modelo antigo). Qual chega depende do template
  do projeto no Supabase, e errar isso trancaria o cliente para fora
  justamente na tela feita para destrancá-lo.
- `destino` só é aceito se começar com `/` — parâmetro de URL não pode
  virar redirecionamento aberto.
- A confirmação é igual exista ou não a conta. Dizer "e-mail não
  cadastrado" entrega ao curioso quem é cliente.
- `/nova-senha` confere a sessão **antes** do formulário: link expirado
  vira aviso com link para pedir outro, em vez de erro depois de digitar.
- O aviso de link inválido no login ficou isolado em `<Suspense>`:
  `useSearchParams` derruba a pré-renderização estática da página inteira.

**Depende de configuração no Supabase (fora do código):** a URL do app em
Authentication → URL Configuration, `/api/auth/confirmar` na lista de
redirecionamentos permitidos, e SMTP próprio — o remetente padrão do
Supabase tem limite baixo e não serve para cliente real.

### Multi-cliente

- `getBlogAtivo()` lê o cookie `blog_ativo` e **confere se o id pertence ao
  workspace** antes de usar; valor desconhecido cai no primeiro blog. Sem
  essa checagem, editar o cookie à mão apontaria o painel para o cliente de
  outra agência (o RLS ainda barraria os dados, mas a tela erraria).
- Cookie, não coluna: a escolha é do navegador de quem opera, então duas
  pessoas da mesma agência podem estar em clientes diferentes ao mesmo
  tempo.
- `blogs[0]` saiu de 11 telas; a barra lateral virou seletor quando há mais
  de um cliente, com "Adicionar cliente" ao lado.
- `BLOG_COOKIE` mora em `src/lib/blog-cookie.ts`: importar `workspace.ts`
  do navegador arrastaria o client de servidor do Supabase para o pacote do
  front.
- O onboarding passou a servir também para cadastrar cliente novo
  (`?novo=1`) — e saiu do espanhol residual.

## 30. Trava de qualidade — as regras da auditoria antes de publicar

Risco mais caro que o produto tinha aberto: a geração saía ruim e ia ao ar
com a marca do cliente, sem ninguém conferir. A auditoria só acusaria
"página rasa" depois, no site dele.

`src/lib/artigo/qualidade.ts` (função pura, 10 testes) aplica ao artigo as
mesmas regras e os mesmos limites de `src/lib/audit/rules.ts`, em dois
níveis:

| Trava (bloqueia) | Aviso (publica e informa) |
|---|---|
| menos de 300 palavras | título de SEO fora de 30–60 |
| nenhum H2 | meta fora de 70–155 |
| nenhum link interno | 2+ frases de folheto (reusa `frasesVazias`) |
| pauta ausente do título e da abertura | parágrafo acima de 150 palavras |
| markdown ou tag de documento vazada | sem lista nem tabela |
| | menos de 2 números no texto inteiro |
| | pauta já publicada (canibalização) |

Decisões:

- **Dois níveis, não um.** Bloquear tudo viraria obstáculo; avisar tudo
  viraria decoração. Trava é só o indefensável.
- **"Publicar mesmo assim"** existe, como segunda ação explícita. O dono
  pode ter razão contra a regra; o que não pode é publicar sem saber.
- **A conferência roda no que está na tela**, não no que está no banco: o
  editor é campo editável e o texto corrigido ainda não passou pelo
  salvamento.
- **Link interno de verdade:** conta `href` relativo ou que aponte para uma
  página conhecida do cliente (`internal_links`), não qualquer `<a>`.
- **Palavras curtas fora da checagem de pauta:** exigir "de" e "para" no
  título transformaria a regra em loteria.
- **Número no texto é o rastro de substância** (preço, prazo, ano). Texto
  inteiro sem nenhum costuma ser o texto que serve para qualquer empresa.
- **Segunda tentativa pelo mesmo crédito** na rota de geração quando a
  trava reprova, ficando no melhor dos dois resultados. A falha foi da
  geração, não de quem pediu. Só uma repetição: insistir mais é queimar
  token num prompt que não está resolvendo.

Validado na vitrine com artigo real do banco: bloqueou a publicação, mostrou
1332 palavras, o achado e como corrigir.

Isto é também o pré-requisito do piloto automático: publicar sozinho só é
aceitável com uma trava no caminho.

## 31. Gemini no Raio X - GEO — o quarto motor, e o único de graça

Pedido do dono depois de o Google Ads travar: "teríamos alguma fonte de
busca que no momento seja free?". O Gemini é a única que faz sentido para
este módulo — e é a mais relevante para o cliente, porque responde usando a
busca do Google, a mesma base das AI Overviews e do AI Mode.

- **Camada gratuita real:** milhares de consultas com busca por mês, sem
  cartão. Nossa rodada usa 10 por análise.
- **API de "interactions"**, não a de `generateContent`: é a atual para
  busca com fundamentação, e o formato lembra o da OpenAI — um array de
  passos, com as citações em anotações `url_citation` dentro de
  `model_output`. Confirmado na documentação antes de escrever, como nos
  outros três.
- **Modelo em variável de ambiente** (`GEMINI_GEO_MODEL`, padrão
  `gemini-3.8-flash`): o Google aposenta versão a cada poucos meses.

**Limite honesto, registrado no código:** o passo `google_search_result` do
Gemini devolve o widget de sugestões em HTML, não a lista de endereços
consultados. Então `searchResultUrls` fica vazio neste motor — não por
esquecimento. Consequência: aqui não dá para dizer "a busca te encontrou e a
IA escolheu outro", que nos outros três é o diagnóstico mais acionável. A
citação, que é a métrica principal, continua sendo provada.

O placar da tela virou quatro colunas (2×2 no celular), e a ordem de
exibição passou a ser ChatGPT, Gemini, Perplexity, Claude — ordem de uso
pelo comprador. Um teste que usava "gemini" como exemplo de motor
desconhecido passou a usar "copilot": o nome virou motor de verdade.

## 32. Ficha da empresa pronta para colar

Os achados de entidade (`SEM_ENTIDADE`, `ENTIDADE_SEM_SAMEAS`,
`ENTIDADE_INCOMPLETA`) diziam "adicione sameAs" — e o cliente não sabe o que
é JSON-LD. Agora cada um traz o bloco pronto.

- **Parte do que o site já publica** (`fichaDoSite`): o nó da organização
  como veio, mais o que dá para achar no HTML — perfis de rede no rodapé
  (um por rede, o mais repetido entre páginas; post, compartilhar e perfil
  de pessoa ficam de fora), `tel:`, `<img>` que se declara logo, `og:site_name`,
  meta description. Nada do que existe se perde.
- **O cliente completa na tela** só o que o site não disse (perfis, logo,
  endereço, telefone, nome), copia e cola. Campo vazio não entra no bloco:
  "PREENCHA AQUI" colado em produção é pior que campo ausente.
- **Sem migração:** o bloco vai no fim de `fix`, depois de
  `MARCA_FICHA`; a tela separa (`separarFicha`). Auditoria antiga continua
  mostrando só o texto.
- Validado: dataknow.es (site em JS, perfis não estão no HTML → formulário
  pede); seogenome.com (Instagram e YouTube achados sozinhos no rodapé).

## 33. Motor sem chave sai da tela do Raio X - GEO

Pedido do dono: sem chave paga de ChatGPT, Gemini e Perplexity, os três não
deviam aparecer no painel. Eles já não entravam na rodada (`getProviders()`
filtra por `isConfigured()`), mas o placar mostrava as quatro colunas, três
delas com "Sem chave configurada" — uma coluna vazia no lugar mais nobre da
análise, e um lembrete de conta que ninguém vai abrir.

Agora o placar só lista motor com chave **ou** com dado gravado (rodada
antiga continua legível), e **some inteiro quando sobra um só**: com um
motor, o placar repetiria o número que o veredito já dá. As frases da tela
("Medido em Claude", "Consultando Claude") já saíam da lista de motores
ligados e passaram a ficar certas sozinhas.

Os adaptadores dos quatro continuam no código: não custam nada desligados e
basta a variável de ambiente para religar qualquer um.

## 34. Nome do cliente e a prévia no celular

Dois defeitos que só apareceram com o produto em uso:

- **O nome do blog não tinha onde ser corrigido.** Ele nasce no cadastro e
  aparece no topo do blog publicado, no compartilhamento e na barra lateral
  do painel — um "testando dataknow" digitado no primeiro dia ficava lá para
  sempre. Virou o primeiro campo de Configurações → Blog e Domínio.
- **A prévia do editor no modo celular deixava um bloco branco.** A moldura
  branca ocupava a coluna inteira e o telefone tem 390px: sobravam ~160px de
  branco à direita, que leem como página quebrada. A moldura passou a ter a
  largura do aparelho escolhido, centralizada.

## 35. Créditos fora do painel

Decisão do dono, já anunciada na seção de avaliação: quanto o cliente pode
gerar passa a ser o plano que ele assina, não um contador interno. Saíram:
o bloco "Créditos" da barra lateral, o veredito "seus créditos acabaram" da
Estratégia, o bloqueio 402 e o débito na rota de geração, e o +1 por passo
do onboarding.

A coluna `credits` continua no banco (sem migração): quando a cobrança
entrar, o saldo volta vindo do plano. O risco que isso tirava do lançamento
era concreto — a conta de teste estava com 1 crédito, e o segundo artigo
seria recusado com "no credits available".

## 36. Passo a passo do domínio, pronto para enviar ao cliente

O DNS é do cliente e ninguém entrega esse acesso a uma agência, então
conectar o blog nunca vai ser automático. O painel passou a entregar a única
coisa que resolve: o texto pronto para mandar, com o endereço já preenchido
(Configurações → Blog e Domínio → Publicar no domínio do cliente).

- Quatro passos em linguagem de quem nunca ouviu falar de CNAME, com
  "Copiar para enviar ao cliente" — o texto sai numerado, para WhatsApp.
- **Domínio raiz vira aviso, não passo.** O campo aceitava `cliente.com`, e
  apontar o endereço principal para nós substituiria o site do cliente pelo
  blog. Quando o valor salvo é raiz (`ehDominioRaiz`, com a lista de
  terminações de dois níveis: `com.br`, `co.uk`...), a tela diz isso e o
  passo a passo já usa `blog.cliente.com`.
- **"Conferir se já está no ar"** bate no endereço de verdade
  (`/api/blog/verificar-dominio`) e separa três desfechos: não respondeu
  (DNS propagando), respondeu outra coisa (falta liberar o domínio no
  projeto da Vercel), respondeu o blog. A marca que a checagem procura é o
  `generator: "Know SEO"` do blog público. Isso também conserta o
  `domain_status`, que era escrito no cadastro e nunca mais — a tela dizia
  "aguardando DNS" para sempre.

## 37. Início vira painel: tudo o que o produto sabe, numa tela

Pedido do dono: "no início, um dashboard completo e visual com tudo — SEO,
GEO, mercado, blog, perguntas, estratégia e conteúdo — para ter uma
visualização de tudo em uma página só".

A tela antiga já tinha o veredito de gargalo e a corrente em lista, mas cada
elo era só um número: nota, pautas, artigos, visitas. Quem abria o painel
via o placar e ia para outra tela descobrir o que ele significava.

### O que passou a caber na tela

Seis painéis, um por assunto, cada um com a leitura em forma própria (a
regra da seção 15 vale: a forma é a informação, não enfeite):

| Painel | O que mostra |
|---|---|
| Saúde do site | notas Google e IA nas duas réguas, faixa escrita, quantos problemas graves, "+7 desde a anterior" |
| Raio X - GEO | células por pergunta citada, quem a IA cita no lugar, motores medidos, quantos sites ela usou |
| Mercado | temas com barra dupla (seus artigos × dos concorrentes), termos na página 2 |
| Pautas | quantas esperam e as três de maior volume |
| Conteúdo | artigos no ar, últimos três com as visitas de cada um, rascunhos pendentes |
| Visitas e conversas | totais de 28 dias e as barras dia a dia |

O endereço do blog publicado entra na linha de apoio do veredito, com aviso
quando o domínio próprio ainda não foi confirmado.

### Decisões

- **O gargalo continua mandando.** A frase de cima é a mesma de antes, e o
  painel do elo travado ganha filete âmbar e a frase "É aqui que está
  travado". Alcance e conversão marcam o mesmo painel — os dois são o que o
  blog publicado devolveu.
- **Vazio é convite, não buraco.** Painel sem dado explica o que aquela
  análise faz e o link do cabeçalho vira a ação ("Auditar", "Analisar
  mercado").
- **Duas levas de consulta, não uma por painel.** A segunda leva
  (achados da auditoria, temas do mercado) depende de um id que só existe
  depois da primeira; tudo o mais vai junto no mesmo `Promise.all`.
- **`painel.tsx`** guarda `Painel`, `Numero` e `Vazio`. Painel novo no
  Início usa essas peças antes de inventar layout.

## 38. Identidade visual do cliente: logo e duas cores, num lugar só

Pedido do dono: "um local para colocar toda a identidade visual do cliente,
para sair nos blogs e nos carrosséis — logo, cor principal e secundária; até
mesmo a IA pegar as cores do logo".

Existia só "Cor principal", em Blog e Domínio. E `theme.logo_url` estava no
banco desde o primeiro dia **sem nenhuma tela que o preenchesse**.

### As decisões

- **Arquivo, não endereço do site do cliente.** Logo servido do site dele
  costuma ter proteção contra uso externo, e a capa e o carrossel são
  desenhados no servidor: precisam buscar a imagem. Vai para o balde público
  `marca` do Supabase Storage (2 MB, PNG/JPG/WEBP/SVG), caminho por blog.
- **As cores saem do logo no navegador, não da IA** (`src/lib/paleta.ts`,
  6 testes). Canvas, agrupamento em 16 níveis por canal, fundo branco e
  transparente descartados, e uma cor com saturação vence o preto do texto
  desde que apareça em 5% dos pixels lidos — logo preto com símbolo colorido
  tem a cor da marca no símbolo. Sem segunda cor no logo, a secundária é a
  principal escurecida. É instantâneo, não custa chamada de API, e o cliente
  confere as duas amostras antes de aceitar ("Usar estas cores").
- **A proporção do logo é medida no envio** e guardada em `theme.logo_ratio`:
  o satori (capa e carrossel) exige largura e altura, e não busca a imagem
  para descobrir. SVG não entra na capa nem no carrossel — nem sempre
  desenha — mas aparece normal no blog.
- **Onde a identidade sai:** topo do blog (logo no lugar do nome escrito),
  capa do artigo, slides do carrossel e botão de CTA, que passa a usar a
  cor secundária quando existe. Filete de acento na capa e no carrossel
  também vira a secundária; igual à principal, volta a ser a cor de texto.

Validado com um logo de verdade no banco: capa e carrossel renderizaram com
o logo no topo e o acento amarelo. O teste foi revertido depois (o blog do
cliente voltou sem logo).

## 39. Backlog de correção de 15/09 — 25 itens em sete blocos

Revisão externa (Claude Cowork, conta `dataknow`, testada a 371px) listou 25
defeitos. Foram atacados em blocos paralelos, cada um com teste onde havia
lógica. O que cada bloco resolveu, e o que se aprendeu:

- **Idioma (07).** O prompt forçava português do Brasil por código, e o DNA
  repetia isso em texto livre — para uma agência espanhola, 17 pautas e 3
  artigos saíram no idioma errado. `src/lib/idioma.ts`: o idioma vem do país
  do domínio, com o idioma cadastrado como reserva; a regra de estilo do DNA
  que contradiz perde, e o formulário avisa. Mesma dedução do volume de busca
  (seção 19) — TLD primeiro.
- **Mercado (08).** A tela dizia "não achamos temas em comum" com
  concorrentes brasileiros cadastrados, enquanto listava logo abaixo os
  espanhóis que o próprio Raio X descobriu. Agora o formulário já vem com
  eles.
- **Datas (01).** `formatDate` sem `timeZone` = UTC no servidor e local no
  navegador: a mesma auditoria aparecia em dois dias, e o React acusava
  hidratação (#418). Um fuso só, UTC, nos dois lados.
- **Cron (06).** A migração 0011 está aplicada em produção — a causa está
  fora do código. A rota, porém, engolia a falha: `{ok:false}` resolvido
  contava como sucesso e devolvia 200. Agora conta falha, registra no log e
  ordena os blogs.
- **Domínio (03, 04).** O link "ver no ar" usava o domínio próprio mesmo sem
  DNS: como o site do cliente responde 200 em qualquer caminho, o link
  *parecia* funcionar. `enderecoDoBlog()` só usa o domínio quando
  `domain_status` é `active`; o campo recusa apex e `www` na digitação.
- **Raio X (12, 13, 09, 10).** Markdown cru virou HTML (`src/lib/markdown.ts`,
  escapa antes de marcar); a resposta é gravada inteira; a manchete nomeia o
  motor quando só um foi medido; e imprensa deixou de ser chamada de
  concorrente — três tipos agora: plataforma, imprensa e site citado.
- **Auditoria (05, 02).** `SOFT_404`: pedimos um caminho inventado e
  comparamos com a home. dataknow.es respondia 200 com a home em qualquer
  rota e tirava 100 — agora tira 88, com o achado. O crawler ganhou
  `tituloDaPagina()` para não repetir o título da home em site feito em JS.
- **Interface (14–18, 21–25).** Passada a 371px: campos que quebram linha em
  vez de cortar, onboarding em português e responsivo, 404 próprio, "Abrir
  blog" na barra lateral, eixo do gráfico em passo regular até 100, estado
  vazio para série zerada, e a linha do tempo duplicada no DOM removida.

Duas correções que só apareceram na revisão do diff: a capa e o carrossel
agora respondem com cache de um dia, então a URL leva `?v=` derivado da
identidade (nome, cores, logo) — sem isso, trocar a marca serviria a imagem
velha; e o detector de imprensa casava por pedaço de palavra
("express**press**", "com**post**ela"), o que roubava domínios legítimos da
lista de concorrentes.

## 40. Brief de correção de 16/09 — o blog que não abria

Segunda auditoria externa, 16 tarefas. As que mudaram a arquitetura:

- **O endereço do blog nunca existiu.** `cliente.knowseo.vercel.app` é
  subdomínio de segundo nível: o certificado `*.vercel.app` cobre um nível só
  e a conexão cai no TLS, antes do HTTP. Nenhuma configuração conserta. A
  fonte de verdade virou o caminho `https://<app>/b/<slug>`, que sempre
  abre; o domínio próprio é alias, e só entra no link quando é subdomínio
  seguro **e** verificado. `/b/` e não `/<slug>`: um cliente chamado
  `login` sequestraria rota do app. Um script (`npm run test:blog`) faz GET
  real no endereço publicado — o bug durou semanas porque nada abria a URL
  que o app publicava.
- **Domínio raiz em quatro camadas.** Digitação, envio, rota de servidor e
  constraint no banco; e o tenant se recusa a servir host inseguro. A lista
  fixa de terminações (`com.br`, `co.uk`…) deixava passar `cliente.gob.es`:
  virou Public Suffix List (`tldts`). A revisão achou que o RLS deixava o
  navegador gravar `domain_status='active'` direto; a 0012 tira UPDATE e
  INSERT dessas colunas do usuário — só as rotas de servidor gravam.
- **Slug renomeável com 301** (`slugs_anteriores`, migração 0012). Slug
  antigo presente em mais de um blog não redireciona: mandar os links de um
  cliente para outro é pior que 404.
- **Fuso de quem opera, não UTC.** Cookie `fuso` detectado no navegador,
  editável em Interface; `src/lib/datas.ts` formata no servidor com fuso
  explícito (sem #418). No blog público, o fuso é o do país do domínio.
- **"Analisar" não dava sinal** porque a auditoria real leva 2–5s e o botão
  voltava ao normal no mesmo instante em que chamava `router.refresh()`, que
  não é aguardado — a tela ficava igual. Estado ocupado dura até o refresh
  terminar, trava por ref contra duplo clique e dedupe no servidor.
- **Acervo fora do idioma** marcado na leitura (`detectarIdioma`), com
  "Descartar todas" — nada apagado em silêncio.
- **Cron com registro** (`cron_execucoes`, migração 0013) e `?forcar=1`; a
  tela só promete reauditoria quando há execução registrada.
- **Relatórios** com período, comparação, PDF por `window.print()` e link
  somente leitura assinado por HMAC (`RELATORIO_SECRET`), sem migração.
- **Régua auditável:** `CHECAGENS` lista as 31 regras; a auditoria mostra o
  que passou e o que falhou, e um teste garante que nenhuma regra emite
  código fora da lista.

## 41. Plano de conteúdo: a Estratégia deixa de entregar pauta solta

Pergunta do dono: "o que essa estratégia me entrega hoje para eu fazer esses
blogs e estar ranqueando?". A resposta honesta era: uma lista de pautas boas,
não um plano. Oito keywords sem relação entre si, cada artigo competindo
sozinho contra o mercado inteiro - e, no pior caso, competindo entre si.

O que ranqueia é cobertura de tema: um artigo amplo (pilar) e vários
específicos (apoio), ligados entre si. É o silo que a agência do Daniel
Sócrates vende (seção 24) e o que faltava aqui.

### O que entrou

- **`generateContentCluster`** devolve `{tema, pilar, apoios[]}` em vez de
  uma lista plana. O prompt não pede "mais pautas": pede que cada apoio
  responda **uma pergunta distinta** dentro do tema, porque dois apoios que
  se responderiam com o mesmo artigo canibalizam um ao outro e o site fica
  pior nas duas buscas.
- **Migração 0014**: `cluster_id`, `cluster_tema` e `cluster_papel` na
  própria tabela de keywords. Tabela nova obrigaria join em toda leitura da
  Estratégia para exibir a mesma coisa. `cluster_id` nulo é o que sempre
  existiu - pauta solta continua valendo (pergunta perdida no Raio X não
  vira plano de seis artigos). O id é gerado na rota: as seis pautas entram
  num insert só e precisam compartilhar o valor.
- **Duas portas**: "Montar plano" na Estratégia (o assunto é digitado) e
  "Plano do tema" no Mercado (o assunto é a lacuna medida, e os títulos
  reais dos concorrentes vão junto no prompt). No Mercado, "Gerar pauta"
  virou "Uma pauta" e perdeu o destaque - plano é o caminho recomendado.
- **O link entre os artigos é aplicado na geração**, não sugerido na tela:
  ao escrever uma pauta do plano, a rota busca os irmãos **já publicados**
  e manda a lista como link obrigatório, pilar primeiro. Rascunho não entra:
  linkar para artigo não publicado é mandar o leitor para um 404. Sem esse
  passo o cluster seria etiqueta na interface, não silo para o Google.
- **`agruparEmPlanos`** (função pura, 5 testes) monta a leitura da tela.
  Duas regras que valem: pauta descartada sai do plano **e do total**, senão
  "2 de 6" nunca chega a "6 de 6"; e plano sem pilar continua sendo plano,
  porque o cliente pode descartar o pilar e os apoios seguem do mesmo tema.

### Compatibilidade deliberada

As colunas do plano só entram no insert quando há plano. Assim a pauta
solta continua funcionando mesmo com o deploy na frente da migração - o
contrário quebraria a Estratégia inteira por uma coluna que ainda não
existe.

### O que isto não resolve

Volume de busca continua vindo da leitura do modelo enquanto o acesso
Básico da Google Ads API não for pedido (seção 28). O plano diz **em que
ordem escrever**; ele não prova a demanda de cada apoio.

## 42. Revisão de segurança de 17/09 — sessão, HTML, CSP e isolamento

Brief externo (caixa-cinza, uma conta só) com sete itens. Todos atacados; o
teste de isolamento que o brief pedia encontrou dois furos que ele não
tinha como ver de fora, e esses eram os piores.

### S1a — o token de sessão saiu do alcance do JavaScript

O cookie `sb-…-auth-token` guarda o refresh token, que renova sozinho. Ele
era legível por `document.cookie` porque o painel tinha um client Supabase
**no navegador** - login, cadastro, troca de senha e sete formulários
falavam direto com o banco. Qualquer XSS virava sessão roubada sem prazo.

- Tudo virou Server Action: `src/app/acoes-de-conta.ts` (entrar, cadastrar,
  criar workspace, pedir e trocar senha, sair) e `src/app/(dashboard)/acoes.ts`
  (salvar artigo, DNA, marca, integrações, links internos, descartar pauta).
  `src/lib/supabase/client.ts` foi apagado: não existe mais client de
  navegador, e a chave anon saiu do bundle.
- `COOKIE_DE_SESSAO` (`src/lib/supabase/cookie.ts`) põe `httpOnly` e
  `secure` nos dois clients de servidor. O proxy **regrava** os cookies de
  sessão antigos no primeiro pedido, então quem já estava logado passa a
  HttpOnly sem precisar entrar de novo.
- `criarWorkspace` usa o usuário da sessão, não um `userId` vindo do
  formulário como antes.

### S1c — HTML de fora passa por um sanitizador só

Dos "16 dangerouslySetInnerHTML" do bundle, 5 são nossos; o resto é do
React/Next. Classificados:

| Onde | Fonte | Tratamento |
|---|---|---|
| corpo do artigo (blog público) | modelo + editor | `htmlSeguro` na leitura |
| corpo do artigo (editor) | modelo + editor | `htmlSeguro` na carga da página |
| JSON-LD do artigo | título, resumo | `jsonParaScript` - `JSON.stringify` não escapa `<`, e um título com `</script>` abria script na página do cliente |
| resposta da IA (Raio X) | modelo | já escapava antes de marcar (`markdown.ts`) |
| script de tema | constante | ganhou nonce |

`htmlSeguro` (`sanitize-html`, lista do que entra) roda também **na
gravação**: na saída do modelo, antes da trava de qualidade, e no
`salvarArtigo`. O modelo lê a web antes de escrever - texto plantado numa
página pode induzi-lo a devolver HTML com script. 9 testes com os payloads
do brief (`onerror`, `javascript:` com maiúscula e espaço, `svg onload`,
`</script>` no JSON-LD).

### S1b/S2 — CSP com nonce, em Report-Only

`src/lib/csp.ts` + `proxy.ts`: nonce novo por pedido, nos três caminhos
(painel, blog por `/b/`, blog em domínio do cliente). O Next lê o nonce do
cabeçalho do pedido - inclusive no Report-Only, conferido no código dele - e
marca os próprios scripts. O layout raiz lê o nonce para o script de tema, o
que torna as páginas dinâmicas (exigência do nonce).

`style-src` fica com `'unsafe-inline'` e sem nonce: com nonce o navegador
ignora `'unsafe-inline'`, e o painel usa `style={}` em todo lugar.

Violações vão para `/api/csp` → log da Vercel. Conferido localmente: zero
violação no painel, no blog e no artigo; um `<img onerror>` injetado de
propósito apareceu no log como `script-src-attr`. **Para passar a bloquear,
troca-se uma linha** (`CABECALHO_CSP`), depois de uma semana de log limpo.

### S4 — capa e carrossel só de artigo publicado

`acessoAoArtigo`: publicado sai para qualquer um (é o preview do WhatsApp);
rascunho só para quem é do workspace, conferido pela sessão e pela RLS.
Rascunho sai com `Cache-Control: private, no-store` - senão a primeira
visita, do dono, deixaria a cópia na CDN para qualquer um.

### S5 — cabeçalhos

`next.config.ts`: `X-Frame-Options: SAMEORIGIN` (é ele que impede
clickjacking enquanto a CSP só avisa; SAMEORIGIN porque a prévia do editor
é iframe da própria origem), `nosniff`, `Referrer-Policy`,
`Permissions-Policy`.

### S7 — teto por hora, por workspace

`src/lib/limite-de-uso.ts` conta as linhas que a própria operação grava
(artigos, pautas, perguntas, rodadas do Raio X, auditorias, análises de
mercado) na última hora, somando os blogs do workspace. Sem tabela nova.
Tetos folgados para uso real, 429 com `Retry-After` acima deles.

### S6 — o que o teste de isolamento achou (migração 0015)

Escrevendo `scripts/isolamento.mjs`, a leitura das policies mostrou:

1. **`blogs` legível por qualquer um.** A policy "public can read published
   blogs metadata" era `using (true)`, e policies de SELECT somam. Medido
   com a chave anon, sem login: a tabela inteira, dos dois workspaces,
   com `workspace_id`, marca, WhatsApp do CTA e propriedade do Search
   Console. Nada no app dependia dela - o blog público lê com o client de
   serviço. Removida, junto com a de artigos publicados.
2. **Qualquer conta entrava em qualquer workspace.** O INSERT em
   `workspace_members` só conferia `user_id = auth.uid()`. Com o
   `workspace_id` que o item 1 entregava, bastava criar uma conta e se
   inserir como `owner` na agência alheia. Agora só se entra num workspace
   que ainda não tem ninguém (`workspace_sem_membros`, security definer para
   não entrar em recursão de RLS) - exatamente o passo do cadastro.

`npm run test:isolamento` cria duas contas descartáveis, monta uma agência
completa para cada e tenta, como B, ler, alterar, apagar, plantar artigo e
se vincular ao workspace de A; tenta o mesmo sem login; confere a capa de
rascunho no app. Apaga tudo no fim e sai com código 1 se algo passar. Rode
depois de qualquer migração que mexa em policy.

### O que fica de fora, e por quê

- A chave anon continua existindo nas variáveis de ambiente (os clients de
  servidor usam) - só saiu do navegador.
- Revisão linha a linha de todas as policies das tabelas 0002-0013: as de
  membro seguem o mesmo padrão da 0001 e o teste de isolamento cobre as
  principais. As que não têm policy nenhuma (`google_integration`,
  `cron_execucoes`) ficam fechadas para usuário por construção.

## 43. Conta nova nasce em liberação (migração 0016)

Nota de segurança do app dada ao dono em 18/09: 75/100, e o primeiro item
para subir era o cadastro aberto. Qualquer pessoa criava conta e gerava
artigos, pautas e rodadas do Raio X na conta da Anthropic do dono - e o
teto por hora da seção 42 vale por conta, então 50 contas eram 50 tetos.

- `workspaces.liberado` (padrão `false`; as contas que já existiam foram
  marcadas `true` na própria migração, são do dono).
- **Conta em liberação usa o que não custa IA**: auditoria, mercado,
  configurações, blog. `barrarSemLiberacao` fica só nas rotas que gastam
  IA ou API paga: artigo, pautas, perguntas e rodada do Raio X, carrossel e
  Google Meu Negócio. O robô semanal pula essas contas.
- **O usuário não se libera sozinho.** INSERT e UPDATE em `workspaces`
  passam a valer só para as colunas que o app grava (`id, name, slug` no
  cadastro; `name, onboarding_steps` depois). Mesmo padrão da 0012: o
  Supabase concede a tabela inteira, e permissão de tabela vence revoke de
  coluna - por isso tira-se da tabela e devolve-se por coluna.
- Aviso no topo do painel enquanto a conta não é liberada, com o contato
  de vendas (`NEXT_PUBLIC_CONTATO_VENDAS`) quando existe. Sem ele, o
  primeiro "Escrever artigo" seria a primeira notícia e soaria como defeito.
- `liberado !== false`, não `!liberado`: com o deploy antes da migração a
  coluna não existe, e travar todo mundo seria pior que deixar passar.
- O teste de isolamento ganhou três linhas: conta nova nasce em liberação,
  não se libera mudando a própria conta, e não nasce já liberada.

**Como liberar:** Supabase → Table Editor → `workspaces` → marcar
`liberado` na linha do cliente. Quando a cobrança existir, é o webhook de
pagamento que marca.

## 44. Blog numa pasta do site do cliente, e o caminho de volta ao site

Pedido do dono: o blog "vinculado" ao site do cliente, "os dois juntos".
Eram duas coisas: o blog morar no endereço do cliente e o blog levar ao site.

### O caminho de volta (`src/components/blog-publico.tsx`)

O blog não tinha nenhum link para o site da empresa. Agora o topo tem "Ir
al sitio web" (no idioma do blog) e o rodapé leva o domínio. O site vem de
`siteDoCliente()`: a pasta, senão o domínio comprado do subdomínio
(blog.cliente.com → cliente.com), senão o primeiro domínio da marca. Sem
nenhum, sem link - inventar seria pior.

### Blog na pasta: cliente.com/blog (migração 0017, `src/lib/pasta.ts`)

A pasta é o formato que mais ajuda o SEO do cliente: o Google trata como
parte do site. O subdomínio continua existindo, para sites que não passam
pelo Cloudflare (Wix, Squarespace, Shopify).

Como funciona: o cliente instala um Worker do Cloudflare (plano grátis) com
o código que o painel gera. O Worker encaminha só `/blog*` para
`<app>/pasta`, com o cabeçalho `x-knowseo-pasta` dizendo de qual pasta
veio. O proxy só atende se esse valor for exatamente o `pasta_url` de um
blog; qualquer outro valor é 404. A base dos links vira a pasta, então o
visitante continua em cliente.com/blog. Depois do "Conferir se já está no
ar" (`pasta_status = 'active'`), canonical, sitemap e JSON-LD passam para a
pasta - e o endereço antigo `/b/<slug>` aponta o canonical para ela, para o
Google juntar a força no domínio do cliente.

Armadilhas encontradas e tratadas, cada uma com teste:

- **HSTS da Vercel** vale para o domínio e TODOS os subdomínios por 2 anos.
  Repassado pelo Worker, derrubaria subdomínio do cliente sem https. O
  Worker remove HSTS e Set-Cookie da resposta, e não manda o cookie do site.
- **Slug no Worker criaria loop**: renomear o blog faria o 301 do slug
  antigo voltar para a pasta. O Worker não leva slug; o blog é achado pelo
  endereço da pasta.
- **Caminhos relativos iriam para o servidor do cliente**: `/_next`, capa
  `/api/og` e `/api/track`. `assetPrefix` absoluto na produção
  (`next.config.ts`), capa e rastreio com `origemDoApp()`, rastreio em
  `no-cors` sem Content-Type (evita a pré-checagem de CORS que a rota não
  responde), e `Access-Control-Allow-Origin` explícito em `/_next/static`
  para a fonte - a Vercel já mandava, `next start` não.
- **CSP**: com o blog na pasta, `'self'` é o site do cliente; o app entra em
  style/font/img/connect-src, e o relatório de violação vai para o app.
- **A regra de segurança de sempre** (o site do cliente nunca é substituído)
  em quatro lugares: validação na digitação, rota de servidor, constraint
  no banco (conferida: `https://dataknow.es/` foi recusado) e o Worker, que
  repassa intocado tudo o que está fora da pasta - mesmo com a rota do
  Cloudflare cadastrada larga demais.
- **Bug pego pelo teste antes de sair**: o gerador lia o caminho de um campo
  inexistente e o Worker saía com a pasta vazia, repassando tudo ao site do
  cliente. O teste carrega o código gerado como módulo e o executa com um
  fetch simulado - testar uma cópia não provaria nada.

Validação ponta a ponta: um "site do cliente" local rodando o mesmo código
do Worker contra o app em modo produção. Estilo, as 4 fontes, capa, links
que ficam na pasta, visita gravada com o caminho da pasta, canonical e
sitemap depois da confirmação, barra no fim do endereço, artigo inexistente
em 404, zero violação de CSP.

## 45. Autor e datas nos artigos; textos que prometiam demais (migração 0018)

Dois itens da revisão de 18/09 (nota de diretor de SEO/GEO):

**Autor e datas (E-E-A-T).** O artigo não dizia quem escreveu nem quando.
- `blogs.autor` (jsonb: nome, cargo, bio, perfil), gravado só pela coluna
  (`grant update (autor)`, padrão da 0012). Validação em `src/lib/autor.ts`:
  tudo vazio remove; com qualquer campo, nome obrigatório; perfil só https.
  Configurado em Configurações > Marca, "Quem assina os artigos".
- No artigo: assinatura abaixo do H1 (autor, "publicado", "atualizado" com
  `<time datetime>`) e quadro "Sobre o autor" no fim, no idioma do blog e no
  fuso do país do domínio. "Atualizado" só aparece com 24h ou mais depois da
  publicação: correção feita na hora de publicar não é atualização.
- JSON-LD: `author` vira `Person` com `jobTitle`, `description` e `sameAs`
  (o perfil) quando há autor; senão continua `Organization`. `publisher` com
  a URL do site do cliente e o logo da marca. OG: `article:published_time`,
  `modified_time`, `author`.

**Idioma da página.** `<html lang>` era pt-BR em todo blog, inclusive nos
em espanhol. O proxy passa o blog no cabeçalho `x-blog-host`; o layout lê e
usa `localeDoBlog` (es-ES, es-MX..., pt-BR, pt-PT, en). `resolveBlogByHost`
em `cache()` para o layout e a página não consultarem duas vezes. Datas do
blog público formatadas no mesmo locale.

**Textos que prometiam demais.**
- Estratégia dizia "volume medido" sem nenhuma palavra com volume (a conta
  Google Ads ainda não tem acesso básico). Agora diz que volume não está
  conectado e que dificuldade e oportunidade são leitura da IA; a frase
  antiga volta sozinha quando existir volume.
- Início dizia "Nada travado" quando o Raio X nunca tinha rodado. Agora
  aponta o Raio X como o que falta saber.

Conferido local: autor temporário no DataKnow (assinatura, quadro, JSON-LD
Person com sameAs, OG author), removido depois; blog em espanhol com
`lang="es-ES"` e data "17 sept 2026"; blog em português com pt-BR; painel
continua pt-BR.

## 46. Artigo no formato que a IA cita (migração 0019)

A partir dos 7 pilares do SEO semântico (material de 18/09): o gerador
cobria resposta direta no primeiro parágrafo, mas não o resto.

- **Regras novas no prompt** (`brand-prompt.ts`): a maioria dos H2 é a
  pergunta do leitor, e o primeiro parágrafo depois de cada um responde em
  1-2 frases que se entendem sozinhas (é o trecho que a IA recorta). Tabela
  HTML quando há comparação real. Dado de terceiros com a fonte nomeada.
  Seção final de perguntas frequentes, com título fixo por idioma
  (`TITULO_FAQ`), 3 a 5 H3 com resposta curta.
- **Dados e casos reais** (`brand_dna.provas`, campo novo no DNA): o que só
  a empresa tem. O artigo usa como experiência própria e nunca inventa
  número - sem o campo preenchido, não há caso nenhum no texto.
- **Schema FAQPage lido do próprio HTML** (`lib/artigo/faq.ts`): se o
  cliente edita a pergunta no editor, o schema acompanha; artigo antigo
  sem a seção não ganha schema. Mínimo de 2 pares. O Google só mostra FAQ
  como resultado rico para governo e saúde desde 2023; o schema é para as
  IAs, que extraem pergunta e resposta prontas.
- **Tabela no celular**: embrulhada numa caixa com rolagem própria na
  renderização - a página nunca rola para o lado.

Conferido com um artigo gerado de verdade (DataKnow, "agencia de marketing
o equipo interno para una pyme", 90 s): 6 de 8 H2 em pergunta, 1 tabela
com `th scope="col"`, os dois dados reais usados, dado do INE com a fonte
citada, 4 perguntas frequentes lidas pelo schema. Publicado por um minuto
no blog de teste para ver a tabela no celular (375 px: tabela rola dentro
da caixa, página não) e o FAQPage no HTML; artigo e visitas apagados.
Artigos já publicados não mudam: as regras valem para os novos.

## 47. "Ainda sem resposta" mentia quando faltava liberar o domínio

blog.dataknow.es: CNAME criado e correto, e o painel dizia "o CNAME ainda
não foi criado". A checagem só batia em https://; como o domínio ainda não
estava adicionado no projeto da Vercel, não há certificado, o TLS falha
antes de qualquer resposta e `fetchComStatus` devolve null - o mesmo null
de um domínio inexistente. A agência ficava esperando propagação de um
registro que já estava propagado.

Agora a evidência é o DNS (`node:dns/promises` lookup), não a resposta
HTTP: sem registro = "ainda não apareceu no DNS"; com registro e sem blog =
"o cliente já fez a parte dele, falta liberar na Vercel (Settings >
Domains)". Cobre também o DNS que achata CNAME em A.

## 48. Trocar o endereço do app por um domínio próprio

Preparado antes da troca, para que ela seja uma variável de ambiente:

- `NEXT_PUBLIC_APP_DOMAIN` já manda em tudo que é endereço absoluto: capa
  do artigo, rastreio, CSP, `assetPrefix`, endereço público de cada blog
  (/b/), redirect do Google e validação da pasta.
- **O endereço antigo passa a redirecionar** (proxy): quando o host da
  requisição é o de produção da Vercel e `NEXT_PUBLIC_APP_DOMAIN` já é
  outro, responde 301 para o novo. Hoje os dois são iguais e a regra não
  faz nada; no dia da troca ela liga sozinha e nenhum link indexado morre.
  Preview deployment não entra (host diferente do de produção).
- **Domínio do cliente nunca pode ser um endereço nosso**:
  `isSafeCustomDomain` passa a recusar o próprio app e qualquer subdomínio
  dele. Importa no dia em que existir wildcard no domínio próprio - sem a
  guarda, o blog de um cliente responderia num endereço nosso.
- O crawler se apresenta com o domínio atual, não com o fixo.

Fora do código, no dia da troca: domínio adicionado na Vercel (apex + www),
variável trocada, Supabase (Site URL e lista de redirect) e Google Cloud
(URI de callback) apontando para o novo endereço.

## 49. Domínio do cliente liberado sozinho (API da Vercel)

O buraco do fluxo: o cliente criava o CNAME e alguém da agência tinha que
entrar na Vercel e adicionar o domínio no projeto. Quem pulava esse passo
via "não responde" e "sem cadeado" sem nenhuma pista - foi o que travou
blog.dataknow.es, que chegou a ficar com um redirect preso da própria
Vercel para o endereço do app.

`src/lib/vercel.ts` fala com a API (`VERCEL_TOKEN`, `VERCEL_PROJECT_ID`, e
`VERCEL_TEAM_ID` em conta de time):

- Salvar o domínio em Configurações > Blog já **adiciona o domínio ao
  projeto**. Não existe mais passo manual.
- "Conferir se já está no ar" pergunta à Vercel o que falta e devolve o
  **registro exato que ela quer para aquele domínio** - inclusive o destino
  novo (`...vercel-dns-017.com`) e o TXT de posse quando o domínio já está
  em outra conta. O passo a passo que a agência copia usa esse valor; antes
  era um valor fixo no código, que já estava velho.
- Quatro respostas em vez de duas: esperando o DNS do cliente / emitindo o
  certificado / no ar / travou (com o motivo da Vercel escrito na tela).
- Sem token configurado tudo isso fica desligado e vale a checagem antiga
  por DNS (seção 47). Ambiente local segue funcionando sem token.

A prova de "no ar" continua sendo o blog responder com o nosso generator -
a Vercel dizer que está tudo certo não é o mesmo que a página existir.

### O redirect que engoliu o domínio do cliente (causa raiz)

blog.dataknow.es ficou horas respondendo 301 para o painel, com a Vercel
configurada corretamente o tempo todo (`verified: true`, `redirect: null`,
`misconfigured: false`, conferidos pela API). O culpado era a regra da
seção 48: ela deduzia o endereço antigo do app por
`VERCEL_PROJECT_PRODUCTION_URL`.

**Essa variável não quer dizer "endereço do app".** Ela passa a valer o
domínio próprio do projeto assim que um é adicionado - e a Vercel, com
`autoAssignCustomDomains`, apontou-a para blog.dataknow.es no instante em
que o domínio do cliente entrou. Resultado: o blog do cliente passou a se
achar "endereço antigo" e redirecionava para o painel.

Agora o endereço antigo é dito à mão (`DOMINIO_ANTIGO`). Regra que fica:
**variável de ambiente da plataforma não é fonte de verdade sobre o nosso
produto** - o que é "o endereço do app" é decisão nossa, escrita por nós.

Diagnóstico só foi possível batendo na API da Vercel com token: por fora,
o sintoma (301) apontava para a configuração do domínio, que estava certa.

## 50. "<none>" na tela de login

O dono não conseguia entrar e a tela mostrava `<none>` numa caixa vermelha.
Reproduzido com o cliente do Supabase: `error.status = 522` (o servidor de
contas não respondeu) e `error.message = "<none>"` - é o que a biblioteca
põe quando não há mensagem. A mensagem desconhecida passava direto para a
tela, como manda a regra do `traduzErroAuth`; só que "desconhecida" aqui
era "vazia".

Medido logo depois: 8 de 8 tentativas responderam normal. Falha de segundos
do lado deles.

- `entrar` repete uma vez, depois de 0,7s, quando o erro é 5xx. Senha errada
  é 400 e não repete - repetir senha errada só atrasa a resposta.
- `traduzErroAuth` traduz `<none>`, timeout e unavailable para "O servidor
  de contas não respondeu. Tente de novo em alguns segundos."

Regra que fica: mensagem de erro de terceiro que chega vazia é caso a
tratar, não caso a repassar.

## 51. Mercado e Google Meu Negócio saem da tela, não do produto

Decisão do dono: o painel apresenta o caminho curto (diagnóstico → pauta →
conteúdo → resultado). Mercado e Google Meu Negócio continuam inteiros -
rota, código, dado, teste - e só somem do que o cliente vê.

`src/lib/modulos.ts` guarda `MODULOS_VISIVEIS`. Quem consulta: a barra
lateral (item escondido sai, e grupo que fica vazio some junto), o painel
Início (o quadro de Mercado), a jornada da Auditoria (na janela de efeito
o botão passa a ser o do Raio X) e as fontes do Raio X (a frase perde o
link e termina em "responda melhor que ele").

Voltar é uma linha: `false` vira `true`. Nada foi apagado, então religar
não custa nada e o que já foi analisado continua no banco.

## 52. Relatório: a corrente inteira e a leitura do período

O relatório contava só a visita e o clique, sem dizer se aquilo era bom nem
o que fazer depois. Três blocos novos, na ordem em que a conversa acontece:

- **Onde o trabalho está**: cinco elos numa faixa - saúde do site (nota
  Google e nota IA), citações em IA, artigos publicados no período e no
  total, visitas com a variação, conversas com a taxa. É a corrente do
  produto inteiro numa olhada, sem abrir outra tela. Auditoria e Raio X são
  lidos do estado mais recente, não do período: são fotos de hoje.
- **A leitura do período** (`src/lib/relatorio/leitura.ts`, função pura, 7
  testes): quatro parágrafos - o que aconteceu, o que explica, o que virou
  conversa, em que pé está a base técnica - e um próximo passo com link.
  **Escrita por regra, não por IA**: o relatório vai assinado para o cliente
  final, e um modelo inventando causa ("o tráfego subiu por causa do artigo
  X") seria a pior mentira possível num produto que vende prova. As frases
  mudam de tom conforme o número: abaixo de 30 visitas o texto se recusa a
  culpar o botão de contato, porque não há volume para essa conclusão.
- **Movimento dia a dia**: uma barra por dia do período. O total esconde o
  formato - 6 visitas num dia é divulgação pontual, 6 espalhadas em 20 dias
  é busca começando a funcionar. Dia zerado ocupa lugar, senão o gráfico
  mente sobre o intervalo entre picos.

O mesmo conteúdo vale no link público e no PDF (os blocos novos têm
`break-inside-avoid`). Conferido na vitrine com dado real: 90 dias, 9
visitas, 2 conversas, nota 88, Raio X ainda não rodado naquele blog.

## 53. Revisão de UX/UI a duas vozes: impeccable + Emil Kowalski

Pedido do dono: usar as duas escolas de design instaladas, fazê-las chegar a
um consenso e elevar o painel. O protocolo `critique` da impeccable exige
duas avaliações isoladas: A (direção de design, sem ver ferramenta) e B
(detector mecânico + medição no navegador). As duas rodaram em subagentes
paralelos, sem se ver.

**O veredito cruzado:** o painel passa no teste mais difícil - não é
intercambiável (a régua graduada, o veredito no lugar do título, a corrente
na navegação). Heurísticas de Nielsen: 23/40. O padrão do que derruba é um
só: **o produto é excelente no caminho feliz e desarmado fora dele.**

A medição absolveu o movimento (nenhum `transition: all`, nada acima de
300ms, nenhum `ease-in`, foco desenhado em 22 de 22 controles) e a rolagem
lateral (zero em 375px). O detector mecânico achou 3 itens, os três falsos
positivos (o filete da casa e um `blockquote`).

O que entrou nesta leva:

- **`(dashboard)/error.tsx`** - o painel não tinha tela de erro. Toda falha
  de servidor caía no "Application error" do Next, com digest hexadecimal,
  na frente do cliente da agência. Um arquivo cobre as nove telas, no
  vocabulário da casa, com o digest explicado em vez de escondido.
- **Estratégia à prova de falha** - o arquivo não tinha um `try/catch`. A
  geração de artigo (~90s, a operação mais cara do produto) deixava o botão
  presoem "Gerando..." até alguém recarregar - e recarregar significa pagar
  de novo. Agora: `try/catch/finally` nos três pedidos, **uma geração por
  vez** (antes dava para disparar seis em paralelo), e descarte que volta
  atrás se o servidor recusar.
- **Editor que não perde trabalho** - rótulo nos cinco ícones da barra
  (eram 28×28 sem nome acessível), marca "Alterações não salvas", aviso do
  navegador ao fechar com texto pendente e `Ctrl/Cmd+S`.
- **Contraste: o par de cinza estava invertido.** `text-slate-400
  dark:text-slate-500` dava 2,10:1 no claro e 3,73:1 no escuro - reprovava
  nos dois. Trocado para `text-slate-500 dark:text-slate-400` (4,7:1 e
  8,4:1) em 13 arquivos. Também: placeholder do editor (1,33:1) e **links
  dentro do corpo do artigo no escuro (2,21:1)**, que vazavam para o blog
  publicado do cliente.
- **Um cobalto por tela.** A Estratégia tinha 7 botões cobalto simultâneos;
  a lei da casa é que cor é sinal. Ação de linha virou secundária, o
  primário ficou só no topo. No Raio X sem perguntas, "Analisar agora"
  nascia desabilitado e cobalto: agora quem tem o destaque é a ação
  possível.
- **Auditoria: o que corrigir subiu.** As 31 checagens (22 "passou")
  ficavam entre a nota e os achados, 963px de lista sempre aberta. Viraram
  `<details>` fechado ("28 de 31 checagens passaram") e foram para depois
  dos achados. E "Próxima verificação" era renderizada duas vezes com
  textos diferentes - ficou a do topo.
- **Celular:** nome do cliente na barra superior (sumia, e operar o cliente
  errado é o erro caro) e alvos de 44px no menu.
- **Relatório:** "22,2% de quem leu" sobre 9 visitas virou "2 de 9 visitas".
  Abaixo de 30 visitas, porcentagem é falsa precisão.

Conferido na vitrine com dado real, claro e escuro, 1280px e 375px: zero
reprovação de contraste, um único botão cobalto por tela, sete ícones com
rótulo, checagens fechadas por padrão, nome do cliente no topo do celular,
e a tela de erro renderizada de verdade (não só compilada).

## 54. A porta de entrada: de tela dividida a face de instrumento

"A tela de login está meio estranha... tela dividida e só." Era isso mesmo:
azul à esquerda, formulário à direita, e um card flutuando no meio do azul.

A direção não mudou (PROCESSO 15 e 23: instrumento, não revista) - mudou o
que a coluna da marca é. Ela deixou de ter um card e passou a ser **a face
do mostrador**:

- **Escala gravada** em tamanho grande, com traço a cada 2 pontos e marcas
  altas em 50/70/90 - a graduação real de `scoreBand()`, a mesma do painel.
  O cursor **assenta na leitura ao abrir** (900ms, ease-out forte), um único
  momento de movimento; login é ocasional, e o que se vê cem vezes por dia
  não anima.
- **Mostrador de citação**: dez células que acendem em cascata (45ms entre
  elas), a forma que o Raio X usa no painel.
- **Fundo de papel milimetrado** (linhas de 1px a 26px) com uma luz fria no
  alto e sombra no pé. Sem vidro, sem blur decorativo.
- **Honestidade**: "Leitura de exemplo. No painel, cada número vem da
  medição do seu site." Número inventado sem etiqueta, na porta de um
  produto que vende prova, seria a pior abertura possível.
- **No celular a marca voltou a existir**: antes a coluna escura sumia
  abaixo de 1024px e sobrava um formulário solto no branco. Agora há uma
  faixa com logotipo, a pergunta e a mesma escala com a leitura.
- `prefers-reduced-motion` desliga as duas animações.

Conferido a 1280px e a 375px: cursor em 72, dez células, zero rolagem
lateral.

## 55. O Início deixa de ser grade de cards

Nota de design dada ao dono: painel 7,5, e o Início era a tela mais fraca
(6) - justamente a que abre todo dia. O motivo: seis cards arredondados
soltos numa grade, que é a forma que a `Linha` foi criada para substituir no
resto do produto (seção 17). A tela mais aberta era a mais parecida com
qualquer outro dashboard.

- **`Bancada`** (`dashboard/painel.tsx`): os instrumentos de uma etapa num
  corpo só, separados por filete de 1px (`gap-px` sobre o fundo da borda).
  O `Painel` perdeu borda e canto próprios - virou célula. Num aparelho só,
  o elo travado é uma célula marcada; em cards soltos, era um card alarmado.
- **O painel que responde ao veredito fica marcado** mesmo sem gargalo
  (filete cobalto, "É daqui que fala o resumo lá em cima"). A frase do topo
  apontava para uma tela e nenhum painel respondia.
- **Um verbo por ação**: o veredito dizia "Rodar o Raio X" e o painel do
  mesmo assunto dizia "Analisar".
- **O esqueleto de carregamento ganhou a bancada.** Ele desenhava só lista,
  e a troca "pulava" no Início e na Auditoria - as duas telas mais abertas.

Conferido com dado real: três bancadas (2 + 2 + 1 células), nenhum painel
com borda ou canto próprio, filete cobalto no Raio X, uma coluna no celular,
zero rolagem lateral. Detector da impeccable: zero achados na tela.

## 56. Configurações: uma folha, não dez cards diferentes

A tela que o cliente novo mais visita tinha dez blocos de formulário com o
mesmo desenho e dez classes diferentes: `p-4` e `p-6`, `space-y-4` e
`space-y-6`, `mt-4` e `mt-6`. Lidas em sequência, as quatro abas pareciam
quatro produtos.

- **`folha()`** em `components/ui.ts`, ao lado de `botao()`, `campo()` e
  `pagina()`: um corpo de formulário só, com dois espaçamentos possíveis.
  Aplicada nos nove blocos das quatro abas.
- **As abas viraram `<nav>` com `aria-current`** e 44px no toque (tinham 38
  e são o único caminho entre as quatro telas).

Regra que fica: bloco de formulário vem de `folha()`. Card escrito à mão em
Configurações é regressão, como já vale para botão e campo.

## 57. Estratégia: descartar deixou de ser definitivo

Heurística mais fraca da revisão (controle e liberdade, nota 1): "Descartar"
era um clique, sem confirmação, sem desfazer e **sem tela para recuperar**.
A pauta descartada por engano levava junto o título e a medição de volume
que o modelo já tinha gerado - refazer custa chamada de IA.

- **Faixa de desfazer**: logo depois do descarte, "Descartada: <título>" com
  "Trazer de volta". Resolve o engano imediato sem caixa de confirmação -
  confirmar todo descarte atrapalharia quem descarta dez seguidas.
- **`<details>` "Descartadas (N)"** no fim da tela, fechado: recupera
  qualquer uma, em qualquer sessão, até 20 itens.
- **`restaurarPauta`** (acoes.ts) volta o status para `suggested`, com
  `.eq("status", "rejected")` - só descartada volta, nunca uma já escrita.

Conferido na vitrine com uma pauta marcada como descartada no banco: a lista
apareceu com o título certo e o botão, e o dado foi revertido depois.

## 58. Conteúdos: de galeria de capas para lista que responde

A tela mostrava uma grade de capas de 1200×630, três por linha, com título,
estado e data. Bonita e muda: quem abre Conteúdos quer saber **o que falta
revisar** e **o que já está rendendo**, e nenhuma das duas perguntas tinha
resposta ali.

- **Lista, não grade**: capa pequena à esquerda (some no celular), título,
  estado e data no meio, e **as visitas de 28 dias à direita** - o dado já
  estava no banco desde o primeiro dia, a uma consulta de distância.
- **Rascunho primeiro**: "Esperando revisão" antes de "No ar". É o grupo que
  espera decisão; publicado é arquivo.
- **`ContentsBoard`** separado da página, como audit/visibility/strategy: a
  página busca, o board desenha - e agora a tela pode ser revisada na
  vitrine (`?tela=contents`), que era o único lugar do painel sem isso.
- A largura passou a vir de `pagina()`; era a única tela com `max-w-5xl
  px-8 py-12` escrito à mão.
- **O último erro de lint do projeto saiu junto**: `Date.now()` no corpo de
  um componente (contents e audit). Virou função nomeada fora do componente.
  `npx eslint src` agora sai limpo.

Conferido na vitrine com dado real: dois artigos no ar, 0 e 9 visitas, capas
200 OK, uma coluna no celular.

## 59. Densidade: o mesmo ritmo nas oito telas

A nota de design apontou densidade desigual - a Auditoria era uma página de
quase 1.900px enquanto o Raio X cabia em uma tela. Aprovado pelo dono com
antes/depois.

- **A `Bancada` saiu do Início para o vocabulário** (`components/lede.tsx`,
  com 2 ou 3 colunas). A Auditoria abria com três cards soltos fazendo o
  trabalho de uma faixa de instrumento; o Google Meu Negócio, com dois.
  `NotaCard` e `ProximaVerificacaoCard` viraram células, sem borda própria.
- **Ritmo**: `Secao` de `mt-10` para `mt-8`, `Lede` de `mb-8 pb-6` para
  `mb-6 pb-5`. Vale para as oito telas.
- **A nota desceu de `text-5xl` para `text-4xl`.** Continua sendo a maior
  coisa da célula - deixou de ter altura de manchete.
- **Gráfico da jornada** de `h-36` para `h-28`: a tendência se lê igual.
- **Histórico**: três auditorias à vista e o resto em `<details>`. A
  comparação que importa (contra a anterior) já está na seção acima.

Medido na vitrine com dado real: Auditoria de **1.857px para 1.724px**.
Somado à reordenação da seção 53 (achados acima das checagens), a lista de
correções aparece cerca de 1.100px antes do que aparecia antes das duas
rodadas. Início 1.499px, Relatórios 1.866px, Raio X 768px - as três
renderizadas depois da mudança de ritmo, sem quebra.

Honestidade sobre o ganho: 7% de altura não é transformação. O que sobrou
de comprimento na Auditoria é conteúdo real; o próximo ganho viria de tirar
seção da tela (a jornada com o gráfico poderia abrir e fechar), não de
espremer mais.

### A jornada passou a abrir e fechar

Item escolhido pelo dono depois da densidade aprovada. A frase de recompensa
("Desde 09/09, a nota Google subiu 33 pontos, de 55 para 88") fica sempre à
vista - é o motivo de o cliente voltar. As quatro etapas, o gráfico e o "o
que fazer agora" ficam atrás de "Ver a jornada completa".

Quem abre a Auditoria para corrigir hoje não atravessa mais o
acompanhamento mensal: a página caiu de **1.724px para 1.410px** e a lista
de achados começa em **634px** - primeira tela, sem rolar. Aberta, a jornada
devolve os mesmos 1.760px de antes.

Medida acumulada das três rodadas (seções 53, 59 e esta): de 2.839px, com os
achados no fim, para 1.410px com os achados na primeira tela.

## 60. Autosave do rascunho

Último item aberto da revisão de UX (prevenção de erro): o editor avisava
que havia trabalho não salvo, mas não salvava. É o único documento do
produto e o mais caro de perder - 90s de IA e a revisão humana em cima.

- **Dois segundos depois da última tecla**, o rascunho é salvo. O relógio
  reinicia a cada mudança, então quem escreve sem parar não dispara uma
  gravação por letra.
- **Só rascunho.** Em artigo publicado, salvar sozinho jogaria no blog do
  cliente um texto no meio da edição - lá, salvar continua sendo decisão de
  quem escreve, e o cabeçalho diz "Alterações não salvas".
- **Três estados no cabeçalho**: "Salvando em instantes…", "Salvando…" e
  "Salvo <hora>".
- **A marca de não salvo só sai quando a gravação dá certo.** Ela era limpa
  no início do salvamento: um autosave que falhasse (slug repetido, sessão
  vencida) deixaria a tela dizendo "salvo" com o texto só na memória do
  navegador.
- O corpo é campo editável e não passa por estado; um contador de mudanças
  (`mudancas`) é o que permite ao efeito perceber a digitação no texto.

Conferido na vitrine com um rascunho de verdade criado para o teste: com
artigo publicado o autosave não dispara; com rascunho dispara em ~2s, e
como a vitrine não tem sessão a gravação falhou - a marca de não salvo
continuou de pé e o erro apareceu na tela, que é exatamente o
comportamento desejado. Rascunho apagado depois.

## 61. A régua de expectativa deixou de ser texto de outra pessoa

O dono avisou que o bloco "Por que os dados aparecem aos poucos" tinha sido
copiado e colado de outro produto. Além do problema óbvio de usar texto
alheio, o texto não falava do que o cliente vê **aqui** - servia para
qualquer ferramenta de SEO.

- **Cada fase passou a citar o que aparece neste painel**: "visitas e
  citações ficam em zero" (No ar), "é quando o Raio X pode devolver a
  primeira citação" (Indexado), "começa a aparecer no gráfico de visitas do
  relatório" (Gerando cliques). Isso é o que só nós podemos escrever.
- A abertura "SEO e GEO não são interruptor, são juros compostos" saiu:
  "Conteúdo não tem botão de ligar. Entre publicar e aparecer existe um
  caminho que o Google percorre no ritmo dele."
- **Aparência no vocabulário da casa**: `Secao` no título, `Linha` em cada
  fase (era `<dl>` dentro de uma caixa com filete lateral), mês em mono à
  direita e a fase atual marcada em cobalto.
- O rótulo do botão diz o que vem ("O que esperar em cada fase"), não uma
  desculpa pelos números baixos.
- A frase de prazo aparecia duas vezes na mesma tela; ficou só dentro do
  bloco.

A honestidade obrigatória continua, reescrita: a régua conta tempo desde a
primeira publicação, não mede indexação nem posição.


## 62. O banco saiu do caminho de quem lê o blog

Medição no blog do cliente, em produção, antes de mexer: `X-Vercel-Cache:
MISS` em toda visita, `Cache-Control: private, no-cache, no-store`, e o
primeiro byte chegando entre 0,9 e 2,0 segundos. Nada era guardado. Cada
leitor pagava a construção inteira da página.

O que pesava eram três idas ao banco por visita:

1. qual blog mora neste endereço (layout, metadados e página pediam o mesmo,
   e o `cache()` do React já juntava as três dentro de UMA visita - mas a
   consulta voltava a acontecer para o próximo visitante);
2. os metadados do artigo, para o `<head>`;
3. o corpo do artigo.

As duas últimas eram a mesma linha da tabela, buscada duas vezes com colunas
diferentes. Viraram uma. E as duas consultas restantes passaram a ser
guardadas por um minuto (`unstable_cache`), porque a resposta é a mesma para
todo mundo e muda só quando alguém publica.

Sitemap, feed, robots e llms.txt já diziam `Cache-Control: public,
max-age=3600` e mesmo assim respondiam do zero. `max-age` sozinho é
instrução para o navegador, e o rastreador do Google não tem navegador: quem
guarda cópia na borda é `s-maxage`. Trocado por `max-age=0, s-maxage=3600,
stale-while-revalidate=86400`.

Resultado medido no mesmo artigo, logo depois do deploy:

| | antes | depois |
|---|---|---|
| artigo, visita morna | 0,55 a 0,90s | 0,27 a 0,32s |
| artigo, primeira visita | 2,0 a 2,5s | 1,3 a 1,5s |
| sitemap.xml | 3,75s (MISS) | 0,20s (HIT) |
| robots.txt | ~1s (MISS) | 0,16s (HIT) |

Um minuto de validade é também o atraso máximo entre publicar e ver no ar -
dito de propósito, porque é a única coisa que o operador pode estranhar.

O que ficou de fora, e por quê: guardar o HTML da página na borda (que
levaria a visita fria de 1,4s para ~0,05s) exige que o HTML não carregue
nonce dentro dele, e hoje a CSP do blog usa nonce novo a cada pedido. Uma
cópia guardada traria o nonce de ontem e o navegador recusaria os scripts.
Trocar o nonce por `'unsafe-inline'` no blog é decisão do dono, não do
código: a defesa que sobra ali é o `htmlSeguro`, que é lista do que entra.
No painel nada disso se aplica - lá nada é guardado, e o nonce fica.

## 63. Nada do cliente embaixo do nosso domínio

Decisão do dono, 26/09: o conteúdo do cliente fica sempre atrelado ao
domínio DELE. Nada de blog em `cliente.ranknow.es`.

Isso derruba a necessidade de curinga no domínio próprio - e com ela a
necessidade de apontar os nameservers do ranknow.es para a Vercel. Fica um
registro só, para `app.ranknow.es`.

Fui conferir se a regra já valia, e não valia:

- `know-seo.vercel.app/robots.txt` respondia **404**: o app nunca teve
  robots.txt. Só os blogs tinham, cada um o seu
- `/b/<cliente>` respondia 200 para qualquer rastreador, sem `noindex`
- Com domínio do cliente ativo, o canonical protege (aponta para o endereço
  dele). Sem domínio, o canonical apontava para NÓS

Ou seja: havia conteúdo de cliente indexável embaixo da nossa marca, e cada
artigo publicado antes de o domínio ficar pronto nascia apontando para cá.

Três correções:

1. `src/app/robots.ts` - robots.txt do app, bloqueando `/b/` e `/api/`. Num
   host de cliente o proxy manda o `/robots.txt` para o robots daquele blog,
   que segue liberado
2. `noindex, nofollow` nas páginas do blog quando o endereço público ainda é
   o caminho da plataforma (`kind === "path"`). Com endereço do cliente
   ativo, nada muda: ali o canonical já resolve, e `noindex` seria errado
3. `/b/` passa a ser dito pelo que é - prévia para a agência, fora do
   Google - em vez de "o blog está no ar em..."

Conferido no navegador: `/b/testando` (sem domínio) sai com
`noindex, nofollow`; `/b/dataknow` (com `blog.dataknow.es` ativo) sai sem
`noindex`, com canonical no domínio do cliente. É o comportamento certo nos
dois casos.

**E a ordem da tela mudou.** Configurações do blog abria com "Publicar numa
pasta do site do cliente", que é o caminho MAIS DIFÍCIL: a pasta exige um
Worker do Cloudflare, o que só existe se o domínio do cliente já estiver lá
- e se não estiver, o pré-requisito é migrar nameservers, a operação mais
arriscada que existe num domínio (derruba site e e-mail se sair errado).

Agora abre com o subdomínio (`blog.cliente.com`): um registro CNAME, dois
minutos, funciona em qualquer registrador, risco zero para o site dele. A
pasta virou `<details>` marcado como avançado, com o pré-requisito dito na
primeira linha. Ela continua sendo o melhor formato de SEO - é upgrade para
depois da primeira prova de resultado, não porta de entrada.

Custo registrado: migrar de subdomínio para pasta depois exige 301 por
artigo já indexado, e isso não está construído.

## 64. O endereço antigo do blog passa a redirecionar

Custo registrado no fim da 63: cliente que começa em `blog.cliente.com` e
depois liga a pasta (`cliente.com/blog`) deixava os dois endereços
respondendo 200 com o mesmo texto. A pasta tem precedência em
`urlPublicaDoBlog`, então canonical e sitemap já apontavam para ela - mas o
endereço antigo continuava servindo o artigo inteiro. O Google escolhe
sozinho qual mostrar, e quem tem o link antigo nunca chega ao endereço que
soma autoridade ao domínio do cliente.

`enderecoNovoDoBlog()` (função pura, 6 testes) decide, e as duas páginas do
blog obedecem. Três recusas, cada uma de propósito:

- **Só o host do domínio próprio conta como endereço antigo.** A prévia
  (`/b/slug`) chega com caminho e nunca redireciona: ela existe para a
  agência conferir antes de o endereço do cliente estar de pé.
- **Endereço novo que seja o caminho da plataforma não vale.** Se o domínio
  do cliente deixar de ser verificado, o endereço público volta a ser o
  nosso - e mandar a visita do domínio dele para cá é justamente o que a 63
  proibiu.
- Sem domínio próprio gravado não há endereço antigo.

**308 e não 301**, ao contrário do slug renomeado (seção 40). O dado que
decide isto é o blog, que a página já carregou e guardou em cache; decidir
no proxy custaria uma consulta ao banco em toda visita ao blog - o oposto do
que a 62 acabou de conquistar. Google e Bing tratam 308 como permanente; a
diferença dos dois está no método da requisição, e aqui é sempre GET.

Como foi verificado, e o que não deu para verificar: os seis testes cobrem
os quatro caminhos da decisão. O caso real - pasta entrando no ar num blog
que já tem subdomínio - **não foi encenado em produção de propósito**: para
isso seria preciso marcar `pasta_status = active` no blog da DataKnow, e o
Worker não está instalado no site dela. O blog do cliente passaria a
redirecionar para uma pasta que não existe. Conferido o que importava: com o
dado real de hoje, `blog.dataknow.es` continua respondendo 200, sem
redirecionamento.

## 65. A conexão com o Google parou de morrer calada (migração 0020)

Contexto: o app OAuth está **em modo de teste** no Google Cloud, e nesse
modo o Google derruba o acesso **a cada 7 dias**, sempre, sem nada de
errado do nosso lado. Somado ao que a seção 18 já registrava - "se o token
do Google falhar, o erro é engolido e a análise de cobertura ainda vale" -
o resultado era o pior possível: a conexão morria toda semana e o produto
não contava a ninguém. Um piloto de 90 dias poderia passar inteiro sem
dado do Google.

O que entrou:

- **`conexaoGoogleMorreu(status, corpo)`** (função pura, 4 testes).
  `invalid_grant` é a única resposta que significa "este acesso não vale
  mais". 500, 502, 503 e 504 são soluço do lado deles: marcar a conexão
  como morta neles mandaria a agência reconectar sem precisar - e ensinaria
  a ignorar o aviso, que é como um aviso morre.
- **`google_integration.quebrada_em`**, escrita dentro de
  `obterAccessToken`. É o único lugar por onde toda leitura do Google passa
  (Search Console, GA4, Planejador), então o estado se mantém verdadeiro
  **sem uma única chamada nova em lugar nenhum**. Guarda a data da PRIMEIRA
  falha: o que a tela precisa dizer é há quanto tempo o dado parou de
  chegar. Volta a null na primeira renovação que funcionar, e na reconexão.
- **Aviso no painel, não só em Integrações.** Ninguém abre Integrações para
  conferir algo que não sabe que quebrou. O aviso mora no layout do painel,
  cobrindo as nove telas, ao lado do de conta em liberação. Custo: uma
  consulta pela chave primária, em paralelo com o blog ativo, para não
  somar tempo ao clique (PROCESSO 26).
- **Integrações diz a causa**, em ordem de probabilidade: app em modo de
  teste (e que reconectar resolve por 7 dias, não para sempre), acesso
  revogado em myaccount.google.com/permissions, senha trocada.
- **O cron semanal encosta na conexão** de cada workspace do lote. Não é
  para usar o token: é para a morte dele ser percebida mesmo que ninguém
  abra o Mercado naquela semana. Fora da lista de tarefas e em
  `allSettled`, porque falhar ali é o resultado esperado quando a conexão
  morreu e não deve contar como falha do cron.

Duas tolerâncias deliberadas, pelo padrão da casa (`liberado !== false`,
colunas de pasta opcionais): `select("*")` em vez do nome da coluna, e a
escrita de `quebrada_em` dentro de try/catch. Com o deploy antes da
migração a coluna não existe - e perder o Search Console por causa do aviso
seria pior que ficar sem o aviso. Na reconexão a limpeza é uma escrita
separada pelo mesmo motivo: juntá-la ao upsert faria a reconexão falhar
justamente para quem está tentando consertar a conexão.

`oauth.ts` passou a importar o client admin por caminho relativo com
extensão (`../supabase/admin.ts`): o atalho `@/` não é resolvido pelo node
que roda os testes, e o módulo agora tem função pura para testar.

**O que não deu para verificar:** o aviso na tela. Não existe nenhuma
conexão Google no banco - a tabela está vazia, e essa é a própria origem
desta rodada. Plantar um refresh_token falso em produção para ver o aviso
não se justifica. Conferido o que dava: os 4 testes da decisão, tipo, lint
e build limpos, e 392 testes no total.

## 66. O Gemini sai da rodada e da tela (a chave fica)

Decisão do dono ao fechar os planos de venda: o material só pode prometer o
que o app entrega. O Gemini tinha chave instalada e **a cota do Google
devolve 429 desde o primeiro dia** - então ele aparecia como coluna no
placar, consumia uma consulta por pergunta e errava em todas.

Coluna que nunca tem número é pior que coluna que não existe, e um motor
que não mede não pode entrar numa tabela de preços.

`MOTORES_DESLIGADOS` em `src/lib/modulos.ts`, ao lado de
`MODULOS_VISIVEIS` e pelo mesmo princípio da seção 51: o código continua
inteiro, só sai do que se vê. O filtro mora em `getProviders()`, que é o
único lugar que decide quem mede - então tira o motor **da rodada e da
tela ao mesmo tempo**, porque o placar recebe exatamente essa lista.

Duas escolhas que valem registro:

- **A chave continua no ambiente, intocada.** Apagar a variável na Vercel
  teria o mesmo efeito visual e seria irreversível: o valor não volta a ser
  legível depois de salvo, então consertar a cota exigiria pedir a chave de
  novo. Desligar por código é reversível em uma linha.
- **O filtro não entrou em `motoresNaTela`**, que lista também motor com
  dado gravado. Isso é de propósito (seção 33: rodada antiga continua
  legível) e hoje é inócuo - as 85 checagens do banco são todas do Claude,
  nenhuma do Gemini. Se algum dia houver dado gravado de um motor
  desligado, a rodada antiga continua contando a verdade do dia em que
  rodou.

Sem teste novo: é um filtro de uma linha sobre uma lista literal, e
`runner.ts` importa por atalho `@/` (que o node dos testes não resolve).
A prova é o placar receber a mesma lista que a rodada - o que o tipo
garante.

## 67. Calendário de publicação: um dia de trabalho, um mês de cadência

Pedido do dono: "uma pessoa pegar 1 dia pra fazer um calendário para o mês
inteiro". A evidência de que fazia falta estava no banco: `scheduled_at`
existe desde a migração 0001, **nunca foi usado por nada**, e três rascunhos
estavam prontos, sem data, esperando alguém lembrar deles.

Escolha do dono entre as duas formas: **(A) o robô publica o que uma pessoa
já escreveu e revisou**, não (B) gerar e publicar sozinho. O ganho que ele
pediu - concentrar o trabalho num dia - está inteiro no A, e sem estrear no
blog do cliente um texto que ninguém leu. O B fica como chave por cliente,
para depois.

### A decisão que organiza o módulo

**`scheduled_at` é a única verdade; artigo agendado continua rascunho.** O
esquema até aceita `status = 'scheduled'`, mas um terceiro estado teria de
ser tratado em seis lugares que hoje perguntam "é rascunho?" - o autosave do
editor, a contagem de pendências no Início, a lista de Conteúdos - em troca
de nada que a tela não resolva com uma data.

### As peças

- **`src/lib/calendario.ts`** (função pura, 12 testes): as semanas do mês, a
  distribuição das datas e a regra do robô. Tudo em UTC, com a data gravada
  à meia-noite e o robô rodando às 8h - um fuso não empurra a publicação
  para a véspera.
- **"Distribuir N no mês"** é a peça que responde ao pedido. Em vez de
  escolher doze datas à mão, espalha os rascunhos pelos dias úteis que
  **ainda restam** (nunca no dia 1 de um mês já começado, senão o disparo
  seguinte publicaria tudo de uma vez). Espaçamento parelho de ponta a
  ponta: seis artigos em outubro caem em 1, 7, 13, 20, 26 e 30.
- **Fim de semana fica fora**, e a tela diz isso sem legenda - sábado e
  domingo têm o mesmo tom dos dias do mês vizinho.
- **Mais artigos que dias úteis**: um por dia e o resto fica sem data, à
  vista. Dois no mesmo dia desperdiçaria a cadência que se está montando.
- **`/api/cron/diario`**, 8h UTC (`vercel.json`). Publica o que venceu e
  **roda a trava de qualidade antes** - é neste disparo que ninguém está
  olhando, e trava que não vale no caminho automático é decoração. Artigo
  reprovado não publica e **mantém a data**: ele aparece como "atrasado" no
  calendário, que é o que ele é. Limpar a data esconderia o problema.
- **`published_at` é a hora real**, não a data agendada: é ela que ordena o
  blog e entra no sitemap.

### Como foi verificado

Na vitrine, com os três rascunhos reais do blog de teste e datas gravadas à
mão (02/10 no passado, 13 e 20/10 no futuro), depois revertidas:

- 02/10 saiu em vermelho ("atrasado"), 13 e 20 em cobalto ("agendado"), hoje
  marcado com a pastilha
- a 375px a grade de sete colunas vira agenda, só com os dias que têm algo -
  zero rolagem lateral
- "Distribuir 3 no mês" aparece com os três rascunhos reais

O que **não** deu para verificar: a gravação pela ação de servidor. A vitrine
não tem sessão, e as ações usam o client do usuário com RLS - o update não
casa linha nenhuma, igual ao que aconteceu com o autosave (seção 60). O
caminho de escrita é o mesmo `update().eq(id).eq(status).select()` das outras
sete ações do arquivo, e o cálculo das datas está coberto pelos 12 testes.

Sem migração: a coluna já existia.

## 68. "Tente de novo em instantes" numa parede que não cai sozinha

07/10: a Estratégia parou de gerar pauta e a tela respondeu *"Não foi
possível gerar sugestões agora. Tente de novo em instantes."*

A causa, batendo na API da Anthropic com a chave do ambiente:

```
400 invalid_request_error
Your credit balance is too low to access the Anthropic API.
```

**Correção do diagnóstico, feita depois.** Essa chave é a do
`.env.local` - a que o `npm run dev` usa. O projeto tem **duas** chaves
Anthropic cadastradas na Vercel, uma marcada `development` e outra
`production,preview`, e o valor da segunda não é legível pela API (é
cifrado). Então o que está provado é: **a chave local está sem saldo**. Se
a produção caiu pelo mesmo motivo, não deu para confirmar daqui - a API da
Vercel não expõe log de execução, e a última chamada ao Claude em produção
que o banco registra é de 05/10, bem-sucedida.

Lição que vale mais que o diagnóstico: **chave de ambiente local não prova
nada sobre produção**, e eu afirmei antes de separar as duas. É a mesma
regra da seção 28 (credencial se verifica chamando) com um detalhe a mais -
chamando **a credencial certa**.

Quando acontece de verdade, tudo que passa por IA cai junto: artigo, pauta,
perguntas e o Raio X semanal. O que não usa IA - auditoria, blog, relatório,
calendário - continua de pé, que é exatamente o que a decisão fundadora da
seção 2 comprou.

A linha do tempo saiu do banco: as duas últimas pautas foram criadas às
11:54 e os dois últimos artigos às 11:58 e 12:02, os dois com corpo de 10
mil caracteres e `generation_status: done`. Nada quebrou no código.

### O defeito que era nosso

A mensagem. "Tente de novo em instantes" manda insistir num botão que não
vai funcionar nunca - só quem paga a conta resolve. O operador ficaria
clicando, e depois concluiria que o produto está quebrado.

`mensagemDeFalhaDaIA(err, generica)` em `src/lib/ai-config.ts` (função
pura, 4 testes) dá nome às três causas que têm conserto conhecido:

| Resposta da IA | O que a tela passa a dizer |
|---|---|
| `credit balance` | a conta está sem saldo, com o endereço do console |
| `rate limit` / 429 | excesso de pedidos no minuto, espere |
| `authentication` | a chave foi recusada, confira no console |
| qualquer outra | continua a frase genérica - para falha passageira, "tente de novo" é a orientação certa |

Ligada em `keywords/suggest`, `articles/generate` e `carousel/generate`.

**Regra que fica, irmã da seção 50:** erro de terceiro que tem causa
conhecida merece nome próprio na tela. Repassar "falhou, tente de novo"
para uma parede que não cai sozinha é pior que não dizer nada, porque
custa o tempo de quem opera.

## 69. Know SEO vira Ranknow, e o app muda de endereço

Dois movimentos no mesmo dia: o painel sai de `know-seo.vercel.app` para
`app.ranknow.es`, e o produto passa a se chamar Ranknow.

### O endereço

A landing page do Ranknow **já existia e está no ar** (ranknow.es, em
espanhol, com `/planes`, `/metodologia`, `/contacto` e páginas por
segmento). Ou seja, a raiz do domínio tem dono.

O dono pediu o painel em `ranknow.es/login`. Levantei o que isso exigiria -
um Worker da Cloudflare na frente do site inteiro, desviando a lista de
caminhos do app - e o código está escrito em `docs/worker-ranknow.js`, com
as três armadilhas tratadas (origem que não pode ser o endereço antigo sob
pena de laço infinito, HSTS removido, Set-Cookie repassado).

**Mas o plano caiu por um fato medido:** o DNS do ranknow.es está na
**GoDaddy** (`ns61/ns62.domaincontrol.com`), não na Cloudflare. O
"cloudflare" que aparece no cabeçalho é de quem hospeda a landing page.
Instalar o Worker exigiria migrar o domínio inteiro - a operação que esta
casa recusa desde a seção 63, e que aqui derrubaria o site e o e-mail da
própria empresa.

Ficou `app.ranknow.es`: um CNAME na GoDaddy, risco zero para a LP.

Sequência do que foi feito, nesta ordem:

1. Domínio adicionado ao projeto na Vercel **pela API, antes do DNS** - é
   ela que devolve o registro exato daquele projeto
   (`d433667938f5b093.vercel-dns-017.com`), e não o genérico
   `cname.vercel-dns.com` que estava na minha cabeça. Mesma lição da 49
2. CNAME criado na GoDaddy
3. Certificado: demorou ~20 minutos. No meio do caminho o http respondia
   404 e depois 308 - **o 308 é o sinal de que a Vercel já reconheceu o
   domínio** e só falta o TLS. Forçar a emissão pela API devolveu 403: o
   token do projeto não tem essa permissão
4. Variáveis trocadas pela API (`NEXT_PUBLIC_APP_DOMAIN`,
   `NEXT_PUBLIC_ROOT_DOMAIN`, `DOMINIO_ANTIGO`) e **commit vazio** para
   republicar - variável na Vercel só vale depois de deploy (seção 6)

Conferido em produção: `app.ranknow.es/login` 200, `know-seo.vercel.app`
301 preservando o caminho, `blog.dataknow.es` 200 intacto, e os artigos do
cliente já apontando para `app.ranknow.es/api/og` e `/api/track`.

### O Google saiu do modo de teste

Descoberta que corrige uma suposição minha: **os clientes conectam a
própria conta Google**, cada workspace a sua. A tela de Integrações diz
"uma conta só, da agência" - texto que não corresponde ao uso real e
precisa ser corrigido.

Por isso o modo de teste barrava todo mundo. Publicar o app (um botão) tira
o bloqueio; o botão só libera depois de a página Branding ter nome,
e-mail de suporte, domínio autorizado e as URLs de página inicial e
política de privacidade. **As três URLs já existiam no site** -
`ranknow.es`, `/privacidad`, `/terminos`.

O endereço de retorno novo foi conferido de fora, montando uma autorização
de verdade: o Google respondeu 302 em vez de erro de correspondência.

Falta a **verificação** (tira a tela amarela "app não verificado" e o teto
de 100 contas). Falta só gravar o vídeo demonstrativo. **Não subir
logotipo na tela de consentimento antes disso**: logotipo obriga
verificação mesmo com o app publicado.

### O nome

`src/components/marca.tsx` deixou de desenhar o logotipo e passou a servir
o **arquivo oficial** do site (`public/marca/ranknow.png` e
`ranknow-branco.png`, 632×111). Redesenhar marca é como se acaba com duas
marcas parecidas e nenhuma certa.

Efeito colateral bom: o logotipo antigo carregava **Montserrat Black
itálica em toda página** só para escrever "NOW SEO". Essa fonte saiu do
produto - uma requisição a menos por página.

Duas versões porque PNG não herda cor: a escura para fundo claro, a branca
para fundo escuro. A prop `claro` força a branca, para a coluna do login,
que é escura por identidade e não por tema.

**O que NÃO foi renomeado, de propósito:**

| Nome interno | Por quê |
|---|---|
| `x-knowseo-pasta` | é o cabeçalho que o Worker instalado no site do cliente envia. Renomear quebraria quem já instalou |
| `know-seo-theme` | chave no navegador com a escolha de tema. Renomear zeraria a preferência de todo mundo, sem ganho |
| `knowseo:preview` | mensagem entre o editor e o iframe de prévia, interna |
| `/knowseo-404-<aleatório>` | caminho inventado que a auditoria pede para detectar soft 404 |

**O marcador do blog mudou junto nos quatro lugares**: quem escreve
(`generator`) e os três que conferem se o endereço já responde com o nosso
blog. Separar os dois lados num deploy quebraria a checagem de domínio.

Nota de paleta: o âmbar do logotipo é o mesmo espectro que o painel usa
para "atenção" (seção 15). Convivem porque o logotipo mora sempre no mesmo
lugar, onde ninguém procura leitura de instrumento.

## 70. A cota do plano, do jeito que o site vende (migração 0021)

Com a landing page no ar, o produto passou a ter uma fonte de verdade
externa: **ranknow.es/planes**. E o que ela vende não é o que eu tinha
proposto na tabela de preços de setembro.

| O site cobra por | Degraus |
|---|---|
| **volume de publicação** | 4, 12, 30 ou 90 artigos **por mês** |
| prova grátis | **5 artigos no total**, sem cartão |

Não é por cliente nem por blog. E está certo: artigo é exatamente o que
custa IA do nosso lado.

### Onde a cota mora

`workspaces.plan` estava parado desde que os créditos saíram do painel
(seção 35) e volta a ter uso: `'pro'` é quem paga. Entra
`artigos_por_mes` com o degrau contratado, nulo na prova.

Sem grant novo: desde a 0016 o usuário só escreve `name` e
`onboarding_steps` em `workspaces`, então coluna nova nasce fora do alcance
dele. Quem vai escrever ali é o webhook da cobrança, quando existir.

### A regra, e o lado para o qual ela erra

`cotaDeArtigos()` (função pura, 7 testes) decide, e **a trava da rota e o
contador da barra lateral leem a mesma função** - divergir seria pior que
não ter contador: o cliente veria "faltam 3" e levaria recusa.

Duas tolerâncias, para lados opostos, e as duas deliberadas:

- **Valor inesperado erra para baixo.** Plano desconhecido, degrau zero ou
  negativo: cai na prova de 5. Errar cobrando a menos custa dinheiro; errar
  para o outro lado entrega o produto de graça sem ninguém perceber.
- **Coluna ausente não barra ninguém.** Com `select *`, a coluna que ainda
  não existe chega como `undefined` - diferente de `null`, que é a coluna
  existindo vazia. A diferença não é cosmética: sem ela, no instante do
  deploy toda conta cairia na prova de 5, e as duas contas do dono, com 17
  artigos no banco, perderiam o botão de escrever até alguém rodar o SQL.
  Mesma família do `liberado !== false` (seção 43).

### Onde a trava roda

Só em `/api/articles/generate`. É a única rota que consome cota - é a
geração que o site vende por volume. Fica **depois** de "conta em
liberação" e do teto por hora: quando os três valeriam, os outros dois
explicam melhor a recusa.

Conta artigo **criado**, não publicado: rascunho descartado já gastou IA. A
segunda tentativa da trava de qualidade (seção 30) reaproveita o mesmo
rascunho, então um clique continua valendo um artigo.

Resposta **402**, não 429: não é excesso de velocidade, é fim de plano. E a
mensagem diz a saída certa para cada caso - "a cota volta no dia 1" para
quem paga, "escolha um plano" para quem está na prova.

### O contador voltou para a barra lateral

No mesmo lugar onde os créditos ficavam até a seção 35, agora com outro
sentido: "8 de 30 artigos este mês". Sem ele o cliente descobre o limite
batendo nele, que é a pior hora. Em mono, pela regra da seção 15: número
lido como instrumento.

Custo: uma contagem com `head: true` (que não traz linha) no mesmo
`Promise.all` do blog ativo. Falha de leitura some o contador em vez de
mostrar número errado.

### O que esta rodada NÃO resolve

O site promete quatro coisas que o produto não tem - publicação para
LinkedIn, ebook, gestão de equipes e integração com plataformas de blog - e
o "painel com dados reais do Google" depende de um Search Console que ainda
não foi conectado. Travar cota não aproxima nada disso; é conversa de
produto, não de código.

E duas perguntas de negócio ficaram abertas: **quantos blogs por conta**
(o site diz "1 blog", o produto deixa adicionar clientes sem limite) e **o
que exatamente a prova grátis não pode**.

## 71. O robô publicou zero de três — e a trava não estava errada, estava cega

Primeiro agendamento real do calendário: 13 artigos distribuídos por
outubro, três deles para 07/10. O robô rodou em 08/10 às 08:54, achou os
três e **reprovou os três**, com o mesmo motivo:

```
tarefas: 3 | falhas: 3
reprovados: "Nenhum link para o site do cliente" (×3)
```

Os artigos tinham **quatro e seis links** para o site do cliente, todos
para páginas que o produto conhece (`internal_links`). Conferido no banco.

### A causa, que é minha

`avaliarArtigo` conta link interno de duas formas: `href` relativo, **ou**
endereço que esteja na lista de páginas conhecidas do cliente. O gerador
escreve link absoluto (`https://dataknow.es/metodologia`). Sem a lista, só
a primeira forma vale - e nenhum artigo passa.

A primeira versão do robô não passava a lista, e o comentário que escrevi
na época diz o raciocínio errado em voz alta: *"as regras que dependem
delas já foram conferidas quando uma pessoa publicou... ou não publicou"*.
Pois é: **não publicou**. Ninguém publicou nada por aquele caminho, então
nada tinha sido conferido, e o caminho automático aplicou uma regra que não
tinha material para julgar.

Economizei a consulta errada. A trava fez exatamente o que devia - barrou o
que, pelo material que recebeu, não tinha link interno.

### O conserto

As páginas do cliente e a pauta de cada artigo, buscadas **uma vez para a
fila inteira** (duas consultas no total, não duas por artigo): um `in` em
`internal_links` pelos blogs da fila e outro em `keywords` pelos
`keyword_id`. O robô passa a conferir com o mesmo material que o editor.

Provado contra os dois artigos reais que ficaram presos, rodando
`avaliarArtigo` dos dois jeitos: "Nenhum link para o site do cliente" antes,
**passa** depois.

### A regra que fica

**Trava que roda em dois caminhos precisa do mesmo material nos dois.** Se
um lado julga com menos informação, ele não fica mais permissivo - fica
mais severo, e reprova o que é válido. O barato de uma consulta a menos
custou três artigos não publicados e um robô que parecia quebrado.

Um detalhe que salvou o diagnóstico: o robô **mantém a data** do artigo
reprovado e grava o motivo em `cron_execucoes`. Sem esse registro, o
sintoma seria "o calendário não publica" e a causa estaria invisível.

## 72. Distribuir duas vezes no mesmo mês empilhava tudo no mesmo dia

`distribuirDatas` nasceu com uma regra explícita: nunca dois artigos no
mesmo dia, porque publicar dois no mesmo dia desperdiça a cadência que o
módulo existe para construir. E foi exatamente isso que ela fez no
primeiro uso real — três artigos no dia 20 de outubro e três no dia 30.

O defeito não estava na matemática do espaçamento, estava no que a função
enxergava. Ela recebia só os rascunhos daquela chamada e o intervalo do
mês. Quem usa o calendário não distribui uma vez: escreve cinco, clica,
escreve mais cinco na semana seguinte, clica de novo. A segunda chamada
recalculava o espaçamento do zero sobre o mês inteiro e caía nas mesmas
datas da primeira, que ela não sabia que existiam.

A correção é um parâmetro `ocupadas` e um `filter` antes da conta: os dias
já tomados saem da lista de candidatos, e o espaçamento se refaz no que
sobrou. A ação carrega essas datas do banco — só do blog dos rascunhos que
vão receber data, não do workspace, porque dia cheio no blog de um cliente
não é motivo para não publicar no de outro. Quando não sobra dia nenhum, a
mensagem diz o que fazer ("escolha as datas uma a uma ou use o mês
seguinte") em vez do "não sobrou dia útil neste mês", que era mentira: dia
útil sobrava, livre é que não.

As treze linhas que já estavam no banco foram desempilhadas à mão (dois
artigos movidos, 20→16 e 30→23). Vale registrar por que foi à mão: a
função corrigida resolve o próximo clique, não o que já está gravado —
código novo não volta no tempo.

**A lição que vale além deste bug:** a função era pura, testada, e os doze
testes passavam. Nenhum deles chamava a função duas vezes. Teste de
função pura prova a regra que você escreveu; o uso real é que descobre a
pergunta que você não fez.

## 73. Remarcar e desmarcar: a metade que faltava no calendário

O calendário sabia marcar data e não sabia trocar nem tirar. Faltava a
metade que todo mundo usa depois da primeira semana: o cliente pediu para
adiar, o artigo precisa de revisão, a data saiu errada.

A ação do servidor já aceitava `null` desde o primeiro dia — era só tela
que faltava. Onde colocar foi a única decisão real. Dentro da célula da
grade não cabe: a célula tem 24px de altura útil e um campo de data viraria
popover, peça nova para um botão que se usa de vez em quando. Virou uma
lista "Agendados", acima de "Esperando data", com o mesmo formato do bloco
que a pessoa já sabe usar — título, campo de data, e um jeito de desfazer.

A lista sai de `porDia`, a mesma estrutura que desenha a grade, filtrando
publicado (que não volta atrás). Buscar uma segunda lista no servidor seria
duas fontes para a mesma pergunta, e elas divergem.

Um detalhe de React que custou um minuto: `defaultValue` não se atualiza
quando o servidor devolve a data nova, então o campo mostrava a antiga até
recarregar a página. A chave do campo é a própria data — muda a data, nasce
um campo novo.

"Tirar data" não apaga nada: o rascunho volta para a lista de baixo com o
texto inteiro. A tela diz isso, porque um botão que parecia apagar artigo
ninguém clicaria.

### 73b. Conferir a tela sem poder entrar nela

A tela do calendário exige login, e eu não entro na conta de ninguém. A
saída foi uma página temporária fora do grupo `(dashboard)` — portanto sem
a trava de sessão — passando ao componente os mesmos props que o servidor
passaria, com os títulos reais de outubro. Rodou em localhost, serviu para
olhar, foi apagada antes do commit.

Valeu o trabalho: achou um defeito que nenhum teste pegaria. No celular, a
linha de "Agendados" é `flex-wrap`, com o título em `flex-1 truncate` e,
do lado, o campo de data (160px) mais o botão. Como `min-w-0` deixa o
título encolher até zero, os dois couberam na mesma linha e o título saiu
como "M..", "G..", "F..". `flex-wrap` só quebra quando não cabe, e cabia.

`w-full sm:w-auto sm:flex-1` resolve: no celular o título toma a linha
inteira e os controles descem; de tablet para cima nada muda. O mesmo
aperto existia, menor, no bloco "Esperando data" — corrigido junto, porque
guardar um defeito conhecido para outro dia é como não tê-lo achado.

O clique também foi testado de verdade: "Tirar data" chamou a ação do
servidor e trouxe de volta o erro do Postgres (os ids da prévia eram
pedaços, não uuid). Prova chata, mas é prova — o caminho botão → ação →
banco → mensagem na tela está ligado.

## 74. A migração 0021 teria dado o plano mais caro de graça ao primeiro cliente

No dia 18/10 entrou a primeira conta que não é do dono: Mibolsillo. No dia
19 ela apareceu travada na tela de Estratégia — comportamento correto da
0016, que faz conta nova nascer em liberação para ninguém gerar artigo na
conta da Anthropic do dono sem passar por ele.

O travamento era o sintoma. Olhando por causa dele, apareceu o defeito de
verdade, que ainda não tinha acontecido porque ninguém rodou o SQL:

```sql
update workspaces set plan = 'pro', artigos_por_mes = 90
 where plan is distinct from 'pro';
```

Quando escrevi isso, as únicas contas do banco eram as duas do dono, e
"todas as contas que existem" queria dizer "as minhas". Uma semana depois
passou a querer dizer outra coisa. Rodar a migração hoje daria a um cliente
que não pagou nada o degrau de 90 artigos/mês — de graça, em silêncio, e
descoberto só na primeira fatura da Anthropic.

O recorte virou `created_at < '2026-10-01'`. Data, e não lista de nomes:
diz na própria linha qual era o mundo quando a migração foi escrita.

**A lição:** migração com `where` que significa "o que existe agora" é uma
bomba de efeito retardado. Ela é escrita num dia e roda noutro, e entre os
dois o banco muda. O recorte tem que ser verdade nos dois dias — por isso
data fixa, nunca "todos".

E uma segunda, operacional: a liberação manual da 0016 depende de alguém
reparar que um cliente se cadastrou. Ninguém reparou por um dia inteiro.
A trava funcionou; o aviso de que ela disparou não existe.

## 75. O freio deixou de ser uma pessoa e virou um número (migração 0022)

A 0016 fez conta nova nascer travada porque era o único freio que existia:
sem cota, uma conta solta gerava artigo sem limite na conta da Anthropic do
dono. A trava funcionou — e no dia 18/10 cobrou o preço dela. Um cliente de
verdade se cadastrou e ficou um dia inteiro olhando um aviso amarelo,
porque a trava disparou e ninguém foi avisado.

A 0021 mudou o terreno: agora existe cota, e `barrarSemCota` confere na
rota que escreve. Conta sem plano tem 5 artigos no total, que é o que o
site vende. O freio virou um número conferido a cada clique, em vez de uma
pessoa lembrando de clicar.

O que decidiu a troca não foi técnico, foi o uso real: a plataforma hoje é
ferramenta de trabalho, não produto de prateleira. A conta é montada aqui
dentro e entregue pronta a quem vai usar. A aprovação manual não estava
protegendo de estranho nenhum — estava atrasando o próprio dono.

A mudança é uma linha (`alter column liberado set default true`) e nenhuma
linha de código. A coluna fica, o aviso na tela fica: `liberado = false`
continua pausando uma conta específica à mão. Deixou de ser o estado
inicial de todo mundo e virou exceção.

**O que continua aberto, e foi dito ao dono:** o cadastro é público. Com o
portão aberto, quem achar o endereço cria conta e ganha os 5 artigos da
prova. Se um dia isso incomodar, o conserto não é voltar a aprovar na mão —
é fechar o cadastro e criar conta por convite, que é o que "nós montamos
aqui" já descreve.

**A lição:** uma trava manual é um empréstimo, não uma solução. Ela cobra
juros em atenção humana todo dia, e o dia em que ninguém paga é o dia em
que o cliente fica olhando para a parede. Trava boa é a que confere sozinha.

## 76. Todo mundo no degrau cheio (migração 0023)

Decisão do dono, pela mesma razão da 0022: a plataforma hoje é ferramenta
de trabalho. Quem entra foi cadastrado por ele para usar de verdade, e a
prova de 5 artigos — feita para quem chega sozinho pelo site — só
atrapalhava quem já estava dentro. Toda conta passa a nascer com
`plan = 'pro'` e `artigos_por_mes = 90`.

A cota **não** foi desligada, e a diferença importa: `barrarSemCota`
continua conferindo a cada clique, 90 continua sendo teto, e o número volta
a ser 4, 12 ou 30 quando a cobrança entrar. Mudou o valor inicial, não a
existência do freio.

A prova de que o freio é real apareceu no mesmo minuto. Mibolsillo foi
liberado ontem e, ao conferir hoje, estava em **5 de 5**: tinha escrito
cinco artigos e batido no teto da prova. A trava funcionou sem ninguém
olhando — e sem este pedido, o cliente estaria travado de novo amanhã.

Um detalhe de como se escreve isso: o `update` saiu com `where`, e não
solto. `update workspaces set ...;` sem filtro foi recusado pela trava que
vigia escrita em produção, com razão — é indistinguível de um acidente.
Com `where plan is distinct from 'pro' or artigos_por_mes is distinct from
90` a linha diz o que faz, toca só em quem precisa e pode rodar de novo.
Não foi obstáculo contornado: era SQL melhor.

**O preço, dito em voz alta ao dono:** o cadastro em app.ranknow.es é
público. Com portão aberto (0022) e degrau cheio (0023), uma conta criada
por um desconhecido nasce com 90 artigos/mês na conta da Anthropic do dono.
O conserto certo não é diminuir o número — é fechar o cadastro e criar
conta por convite, que é exatamente o que "nós montamos aqui, quem usa é
outra pessoa" já descreve.

## 77. A vitrine entrou no controle de versão

A pasta `src/app/vitrine/` — uma página que desenha todas as telas do
painel lado a lado com dado real, e três rotas que rodam auditoria e Raio X
sem passar pelo app — existia só neste computador. Não estava no
`.gitignore`, e sim no `.git/info/exclude`, que é um arquivo local: nem o
GitHub nem outra máquina jamais souberam que ela existe. Um `format C:`
teria levado 455 linhas de código embora sem aviso.

Antes de subir, li os quatro arquivos, e a leitura era obrigatória: todos
usam `createAdminClient()`, que é a chave de administrador do banco. Se um
deles não tivesse trava, publicar seria expor dado de cliente a qualquer
pessoa com o endereço. Os quatro começam com a mesma linha:

```ts
if (process.env.NODE_ENV === "production") notFound();
```

Em produção são 404 — conferido ao vivo antes do commit. Valem só com
`npm run dev`.

**A lição:** `.git/info/exclude` é o esconderijo mais perigoso que um
projeto tem, justamente por ser invisível. `.gitignore` todo mundo lê num
diff; o exclude não aparece em lugar nenhum, não viaja com o repositório, e
quem herdar a máquina não vai descobrir. Se é para esconder, que seja no
`.gitignore`, onde a decisão fica à vista.

## 78. O painel da agência: subcontas, e dois administradores (migração 0024)

Pedido do dono: "um painel central que será o da agência, com subcontas
dentro; o meu usuário e o do Renan como admin, com acesso às subcontas e
podendo adicionar novos clientes".

Até aqui cada pessoa via só a própria conta. Três clientes eram três
logins, ou a senha do cliente emprestada.

### A decisão que definiu o desenho: cliente é workspace, não blog

O esquema da 0001 previa "workspace = agência, blogs = clientes". Não foi
esse o caminho, por três fatos que já estavam de pé: a cota é por workspace
(0021), o site vende um blog por conta (seção 70), e o primeiro cliente de
verdade entrou com login próprio e conta própria. Juntar todo mundo num
workspace só tiraria do cliente o login que vê apenas o que é dele, e
obrigaria a migrar dado de produção. Cada cliente continua sendo um
workspace - a tela chama de subconta - e o que entra de novo é uma lista
curta de administradores.

### A mudança inteira cabe numa função

Todas as policies do banco perguntam a mesma coisa a
`auth_workspace_ids()`: "de quais workspaces esta pessoa é?". Para quem
está em `agencia_admins`, a resposta passa a ser "todos". Nenhuma das vinte
e tantas policies foi tocada, e subconta que nascer amanhã já entra na
resposta sem ninguém lembrar de vincular nada.

`agencia_admins` tem RLS ligada e **nenhuma policy**: pelo navegador
ninguém lê nem escreve. Quem pudesse inserir uma linha ali viraria dono de
todos os clientes.

Os dois administradores entram por data (donos das contas anteriores a
outubro, o mesmo recorte da 0021), não por e-mail: endereço de pessoa não
mora em repositório.

### A auditoria que veio antes de ligar

"Admin enxerga tudo" tem um efeito colateral que só aparece depois: toda
consulta que confiava **só** na RLS para separar cliente passaria a
devolver o dado de todos misturado na tela de um. A seção 4.1 deste
arquivo diz justamente que "o código não filtra workspace na mão".

Um script varreu as 150 e poucas consultas do app atrás das que não têm
filtro explícito de blog, workspace ou id. Sobraram doze: as três novas do
painel da agência (que querem tudo, de propósito), checagens de slug
único, e rotas de robô que já usam o client de serviço. Nenhuma tela de
cliente dependia só da RLS - o multi-cliente da seção 29 já tinha posto
`blog_id` em tudo. Sem essa conferência, a migração seria um vazamento
entre clientes com cara de recurso novo.

### As peças

- **`requireUserAndWorkspace`** faz três perguntas em paralelo: de que
  conta a pessoa é, se é administradora, e se a subconta do cookie
  `subconta_ativa` existe para ela. O cookie é editável pelo visitante,
  então quem decide é o banco - a leitura passa pela RLS. Administrador sem
  subconta escolhida não cai numa conta qualquer: vai para `/agencia`.
- **`/agencia`** fora do grupo do painel, de propósito: lá não existe
  subconta ativa, e chamar `requireUserAndWorkspace` dali fecharia um laço
  de redirecionamento.
- **`src/lib/agencia.ts`** (função pura, 6 testes). O estado que a tela
  destaca não é número de artigo, é **fila vazia**: em outubro o calendário
  de dois clientes ficou parado duas semanas e ninguém viu, porque para ver
  era preciso entrar em cada conta. A frase de abertura conta isso - "3
  subcontas: 2 sem nada agendado".
- **Criar subconta reusa `criarWorkspace`**, o caminho do cadastro: a conta
  nasce e quem criou entra como dono. Não é detalhe - subconta sem dono
  ficaria aberta à regra "entre num workspace que ainda não tem ninguém"
  (0015).
- **"Todas as subcontas"** no topo da barra lateral, só para administrador.

### Tolerância ao deploy antes do SQL

Sem a função no banco, `rpc("eh_admin_da_agencia")` devolve erro, o erro
vira "não é administrador" e o painel segue exatamente como era. O código
pode ir ao ar antes da migração.

### Como foi verificado, e o que ficou para depois do SQL

Na vitrine (`?tela=agencia`), com o dado real de produção: três subcontas,
"2 sem nada agendado", Mibolsillo com 4 agendados e próximo em 18/11; a
1280px e a 375px, claro e escuro, zero rolagem lateral, alvos de 40 e 44px.

O que a vitrine não prova é o que depende de sessão: a troca de subconta e
o administrador enxergando o que antes não via. Isso só se confere com a
0024 aplicada.

### O que este painel ainda não faz

Dar login ao cliente de uma subconta criada pela agência. Hoje o cliente
tem login quando ele mesmo se cadastra (e a conta dele aparece no painel).
O convite por e-mail é o passo seguinte, e depende de SMTP próprio: o
remetente padrão do Supabase manda poucos e-mails por hora.

## 79. O Claude lendo o blog: a medição que não depende de ninguém (migração 0025)

Pedido do dono, depois de ver no Search Console que a IA do Google já
mostra o site dele: trazer esse número para a tela do GEO, e ter o mesmo
acompanhamento para o Claude, que para ele é "primordial".

### O Google não entrega o relatório por API

Antes de escrever uma linha, a API do Search Console foi chamada com a
conexão real da DataKnow. O relatório de IA generativa (junho/2026) existe
na tela e não existe na API: `type: "generativeAi"` e variações voltam 400,
e `searchAppearance` volta vazio. A API responde normalmente para o resto
(8.461 impressões de busca comum em 90 dias). Sem API, o caminho possível é
importar o arquivo que o botão "Exportar" gera - e isso só se constrói com
um arquivo de verdade na mão, para o leitor não ser escrito às cegas.
Fica pendente do arquivo.

### O Claude não tem painel - mas o blog é nosso

Anthropic, OpenAI e Perplexity não oferecem nada parecido com o Search
Console (conferido em 19/11/2026). Só que o blog do cliente é servido por
este app, então dá para contar sem pedir nada a ninguém:

- **O robô abrindo o artigo.** `Claude-User` busca a página quando alguém
  faz uma pergunta e o Claude precisa ler ao vivo: é o mais perto que
  existe de uma impressão. `Claude-SearchBot` monta o índice de busca dele,
  `ClaudeBot` coleta para treino. Os três são contados, e **não se
  misturam**: "o Claude leu para responder" e "o Claude treinou em cima"
  são fatos diferentes, e somar os dois inflaria o número que importa.
- **A pessoa que clicou no link da resposta.** O navegador diz de onde ela
  veio (`document.referrer`), e o ChatGPT ainda marca o link com
  `utm_source`.

ChatGPT e Perplexity entram na mesma régua de graça - é a mesma tabela de
nomes. É o que a Profound vende como "Agent Analytics".

### As decisões

- **Mesma tabela das visitas, tipo novo (`ai_bot`)**, em vez de tabela
  própria: é o mesmo fato ("alguém pediu esta página"), com as mesmas
  chaves e a mesma regra de acesso. Antes de fazer isso, os quatro lugares
  que contam visita foram conferidos: todos filtram por tipo, então a linha
  nova não infla visita nem clique.
- **Anotado no servidor**, porque robô não executa o JavaScript do contador.
  A gravação vai em `after()`: o robô não espera o banco, e falha de
  medição nunca derruba a página.
- **A rota pública recusa `ai_bot`.** `/api/track` aceita pedido de
  qualquer um; se aceitasse o tipo novo, um `curl` fabricaria "o Claude leu
  seu artigo". Só o servidor grava, lendo o cabeçalho do pedido de verdade.
- **A coluna `referrer` estava cheia de lixo.** Gravava o cabeçalho do
  pedido de rastreio - que é a própria página do blog. Ou seja, o endereço
  do artigo, em todas as linhas, desde o primeiro dia. Agora grava de que
  site a pessoa veio, só a origem (sem caminho nem parâmetro, que podem
  carregar dado de quem navegava), e só se for outro site.
- **A tela diz desde quando conta.** "0 leituras em 28 dias" seria mentira
  num período em que ninguém estava contando. A data está fixa no código e
  aparece escrita no bloco.

### Como foi verificado

Servidor local contra o banco real, no blog da conta de teste: três pedidos
com os cabeçalhos dos robôs (dois do Claude, um do ChatGPT), um de pessoa
comum, duas visitas simuladas (vinda de `claude.ai` e marcada
`utm_source=chatgpt.com`) e uma tentativa de forjar robô pela rota pública.
Resultado: três linhas de robô com o papel certo, nenhuma para a pessoa
comum, as duas visitas reconhecidas, a falsificação recusada com 400. A
tela mostrou os números em 1280px e 375px. As cinco linhas de teste foram
apagadas em seguida.

### O limite, dito na função

O robô é reconhecido pelo nome que declara, e nome se forja. Serve para
tendência, não para auditoria. O degrau seguinte é conferir o IP contra as
faixas que cada empresa publica.

### 79b. A piscada do banco que virava 404 por um minuto

Na conferência depois do deploy, a capa de `blog.dataknow.es` respondeu
404 uma vez; os quatro pedidos seguintes deram 200 com os 13 artigos.

A causa provável é um defeito da seção 62. As três consultas guardadas por
um minuto (qual blog mora neste endereço, o artigo, a lista de artigos)
faziam `const { data } = ...; return data ?? null` - o erro era ignorado.
Uma falha de leitura devolvia "não existe", e **"não existe" era guardado
por sessenta segundos**: todo visitante daquele minuto via 404 no blog do
cliente por causa de um soluço que durou um instante.

Agora as três lançam o erro. `unstable_cache` não guarda exceção: o pedido
azarado falha sozinho, e o seguinte consulta de novo.

**A lição:** cache transforma erro passageiro em erro durável. Em toda
função guardada, "não achei" e "não consegui perguntar" precisam ser
respostas diferentes - e só a primeira pode ser guardada.

Dito com honestidade: a causa é provável, não provada. O 404 não se
repetiu para ser examinado, e a correção fecha o caminho que o explicaria.

## 80. Os dois gráficos, e o que o filtro "Só o blog" revelou

Pedido do dono: um painel como o de IA generativa do Search Console, com
caixas para escolher Claude, ChatGPT e Perplexity, e o desempenho do Google
dentro do Ranknow, "para não precisar abrir as duas abas".

### As peças

- **`src/components/grafico-de-linhas.tsx`** - linha por dia, uma ou mais
  séries, dica com linha vertical, setas do teclado e tabela para leitor de
  tela. Serve às duas telas.
- **`src/lib/grafico.ts`** (9 testes) - o dia no fuso de quem opera, as
  marcas do eixo em passo redondo, e os trechos da linha: `null` é "não há
  dado", diferente de zero, e a linha não atravessa buraco.
- **Raio X**: o bloco "Assistentes lendo o seu blog" virou painel no formato
  do Search Console - a métrica em cima (leituras para responder, cliques,
  indexação), as caixas dos três assistentes, o gráfico de 28 dias. O trecho
  anterior a 19/11 fica vazio e marcado "contagem ligada".
- **Desempenho - Google** (`/performance`, no menu em Resultado): cliques,
  impressões, CTR e posição por dia, período de 7/28/90 dias, consultas e
  páginas. Lido da API do Search Console e guardado por meia hora.

### Decisões de gráfico (skill de dataviz)

- **Um eixo só.** O Search Console sobrepõe cliques e impressões em duas
  escalas, e as linhas se cruzam onde não significa nada. Aqui se troca de
  métrica nos cartões de cima.
- **Três cores conferidas pelo validador**, nos dois temas e em todos os
  pares (as linhas se cruzam): cobalto, laranja `#eb6834`/`#d95926` e água
  `#1baf7a`/`#199e70`. A água fica abaixo de 3:1 no fundo claro, então cada
  série leva também um tracejado próprio e a legenda traz o total em texto.
- **A cor segue o assistente**, não a ordem: desmarcar o Claude não repinta
  o ChatGPT.
- **O eixo do Google termina no último dia fechado.** O Google omite o dia
  sem impressão (zero de verdade) e ainda não tem os dois ou três mais
  recentes (não se sabe). Desenhar zero nos últimos faria toda semana
  parecer queda.
- **Posição média pesada pela impressão**, como o original, e com o eixo
  invertido: posição 1 em cima.

### Um defeito pego olhando a tela

A tabela para leitor de tela levava `sr-only` direto na `<table>`. Tabela
ignora `width: 1px`, e a página ganhava 7px de rolagem lateral no celular.
A classe foi para uma caixa em volta.

### O que o filtro revelou - e isto vale mais que o gráfico

Ao testar "Só o blog" contra a API real, o blog da DataKnow devolveu **zero
impressões** em 28 dias, contra 7.235 do site inteiro. A inspeção de URL do
próprio Google respondeu, para seis artigos seguidos: *"URL is unknown to
Google"*, nunca rastreada. E a propriedade não tem **nenhum sitemap
enviado**.

Treze artigos no ar desde outubro, e o Google não sabe que existem. O
`robots.txt` do blog aponta o sitemap, mas ninguém chega ao `robots.txt` de
um subdomínio que nenhuma página linka - e o site institucional não tem
link para o blog. O crescimento que o dono viu no relatório de IA
generativa é do site principal, não do conteúdo publicado por aqui.

No Mibolsillo alguém enviou o sitemap do site em 11/11: três de seis
artigos conferidos já estão indexados.

É a explicação mais provável para "nenhuma visita desde setembro", e o
produto não tinha como perceber: publicar terminava em "está no ar".
Publicar tem de terminar em "o Google sabe". O conserto não é de código
ainda: enviar o sitemap do blog no Search Console e o cliente pôr um link
para o blog no site dele. O passo de produto é o painel conferir isso
sozinho e avisar.

**A lição:** o filtro existia para comparar dois números e acabou medindo
se o produto funciona. Dado recortado pelo que é nosso é a pergunta que
faltava - o número do site inteiro deixava o blog pegar carona no mérito
alheio.

### 80b. O painel passou a perguntar "o Google conhece este blog?"

No topo de Desempenho - Google entra um bloco com a resposta: quantos dos
doze artigos mais recentes o Google indexou (uma inspeção de URL por
artigo, guardada por uma hora), se o sitemap do blog foi enviado e lido, e
o que fazer quando falta. `src/lib/google/indexacao.ts`, função pura, 7
testes.

Três decisões:

- **O sitemap do site principal não vale pelo do blog.** No Mibolsillo
  havia `cliente.com/sitemap.xml` enviado; o do blog é outro arquivo, em
  outro endereço.
- **Falha de conferência não vira "não indexado".** Cota estourada ou rede
  fora contam como "sem resposta" e não entram na conta - senão um soluço
  do Google mandaria a agência cobrar do cliente um link que já existe.
- **Enviado e ainda não lido é espera, não erro**, e o bloco não manda
  enviar de novo.

O dono enviou o sitemap da DataKnow em 19/11. A tela do Search Console
mostrou "Não foi possível buscar o sitemap" logo depois; a API, consultada
em seguida, disse o contrário - baixado quatro segundos após o envio, 14
endereços, zero erros. Aquela mensagem é o estado inicial da tela do
Google, não um defeito do arquivo (conferido: 200, `application/xml`, XML
válido, sem `noindex`).

## 81. O que o benchmark de 13 repositórios trouxe para o produto

Em 25/11 foram lidos 13 projetos abertos de SEO e GEO no GitHub, sem
instalar nada (geo-optimizer-skill, geo-seo-claude, claude-seo, open-seo,
elmo, potato, niubigeo, aws-samples de citação, seomachine e outros). A
descoberta que orienta tudo: o único teste sério (geo-optimizer-skill, 341
páginas contra o Perplexity, com estudo registrado antes de rodar) não
achou relação entre a nota GEO e ser citado. A nota IA da Auditoria diz
"apto a ser lido"; quem prova citação é o Raio X. Cinco coisas entraram.

### 1. Raio X com número confiável
- **Cada pergunta duas vezes por motor, a terceira só onde as duas
  discordam** (`paresParaDesempate`). A mesma IA, perguntada de novo, às
  vezes cita e às vezes não; uma resposta só fazia o número da semana
  depender do sorteio. Rodada de 10 perguntas no Claude: 20 a ~25
  consultas, ~2 min (medido: 10 consultas levavam ~55s).
- **Margem de erro** (intervalo de Wilson, 95%) ao lado do número, com o
  tamanho da amostra: "0%, pode estar entre 0% e 28%, com 10 respostas".
  Wilson e não a fórmula simples porque não fica negativo com taxa perto de
  zero, que é o caso comum.
- **A evolução só compara rodadas do mesmo conjunto de perguntas**, e
  "Gerar perguntas" avisa que recomeça a série. Variação dentro da margem é
  dita como tal ("ainda não dá para dizer que mudou").
- A linha da pergunta conta as respostas ("citou você em 1 de 3") em vez de
  repetir o motor três vezes.

### 2. "O que mudou" no Desempenho - Google
`compararPeriodos` (função pura): o período contra o anterior de mesmo
tamanho, os dois terminando três dias antes de hoje (o Google ainda não
fechou esses dias; sem o recuo, toda página "perderia" cliques). Lista quem
subiu ou caiu 2+ posições (com 10+ impressões nos dois lados), termos na
posição 8 a 20, páginas que perderam 30% dos cliques e páginas disputando
a mesma busca. A disputa é agrupada por par de páginas (as variações de uma
busca são o mesmo problema) e ignora a home, que aparecer junto de outra
página numa busca pela marca é o normal. Com dado real achou que
`/gestao-de-performance/` e `/sobre-nosotros` da DataKnow disputam 19
buscas.

### 3. Trava de qualidade
Três avisos (não travas), calibrados nos 33 artigos publicados - nenhum
dispara neles:
- **Dado sem fonte**: só estatística de população ("73% das empresas") ou
  estudo sem nome ("estudos mostram"), sem link, sem atribuição escrita e
  sem citação entre parênteses. A primeira versão pegava qualquer
  porcentagem e acusava a regra 50/30/20 e o Gartner nomeado.
- **Texto genérico**: menos de 2 nomes próprios ou números por 100
  palavras (os reais ficam entre 2,8 e 11,2).
- **Ritmo de máquina**: desvio do tamanho das frases abaixo de 4 (os reais
  ficam entre 6,6 e 22,7).
- `htmlSeguro` tira caracteres invisíveis (largura zero, controle de
  direção).

### 4. Aviso ao Bing (IndexNow)
A cada publicação (manual ou pelo robô diário) o Bing recebe a home e os
artigos. A chave é derivada do id do blog e servida em
`<blog>/indexnow.txt` (também na pasta). Só em produção e só para blog no
endereço do cliente: `/b/` é `noindex`. Nunca lança. O Google não
participa do protocolo.

### 5. Três regras novas na Auditoria (nota IA)
- `IA_BLOQUEADA_NO_ROBOTS`: robots.txt barra o robô de busca ou de leitura
  de ChatGPT, Claude ou Perplexity. Bloquear só o treino (GPTBot,
  ClaudeBot) não é achado. `robotsBloqueiaTudo` passou a ser o mesmo
  `robotsBloqueiaAgente` com o Googlebot.
- `IA_BLOQUEADA_NO_SERVIDOR`: a home pedida como OAI-SearchBot, Claude-
  SearchBot e PerplexityBot volta 401/403/429/503 enquanto abre normal. O
  texto avisa que o teste se apresenta pelo nome a partir de outro
  endereço, então pede confirmação no painel antes de mudar.
- `SCHEMA_FORA_DO_TEXTO`: pergunta de FAQ ou título de artigo no JSON-LD
  que a página não mostra.

Conferido em sites reais: DataKnow, Mibolsillo, os dois blogs e
isocialweb passam limpos; o nytimes.com acusa as duas primeiras, e é
verdade (o robots.txt dele barra os seis robôs e o servidor responde 403).

### O que ficou de fora, e por quê
ai.txt, `/ai/*.json`, Content-Signal e negociação de markdown: nenhum
mostrou efeito. Nota GEO calculada por IA: opinião com cara de número.
Vigia de artigos no ar (mudança de título/canonical): vale quando houver
mais clientes publicando. ChatGPT pelo app real exige intermediário pago
(DataForSEO ou Cloro, ~US$ 0,65-1,20 por pergunta/mês); o Perplexity mudou
de endpoint (`/v1/agent`) em 27/09 e o adaptador precisa ser reescrito
antes de ligar. Um dos repositórios afirma que a política do Google proíbe
mostrar dado do Planejador de Palavras-chave fora de campanha - não
conferido, e precisa ser antes de vender volume de busca como recurso.

## 82. Páginas que o Google mostra e ninguém clica - e o que o dado desmentiu

Pedido do dono (09/12): o maior problema é a demora em ver avanço de SEO.
A aposta da tela nova era a mais rápida do manual: página que já tem
impressão e não tem clique se resolve trocando título e descrição, em dias.

`paginasSemClique` (função pura) cruza a posição de cada página com o CTR
médio de mercado (Backlinko) e mostra o ganho se chegar à METADE dessa
média - meta conservadora de propósito. "Sugerir títulos" (`/api/titulos`)
lê o título atual da página (fetch com guarda de SSRF), pega as buscas reais
que a mostram e pede ao Claude três opções no idioma da página. Copiar, não
aplicar: a página costuma ser do site do cliente, que o app não toca.

**O dado desmentiu a premissa.** A DataKnow tem 18 mil impressões em 90
dias com CTR de 0,2%, e parecia caso clássico de título fraco. Não é: a
posição média é 31. Por faixa (90 dias, consulta × página):

| Posição | Impressões | Cliques |
|---|---|---|
| 1-10 | 476 | 4 |
| 11-20 | 3.321 | 0 |
| 21-50 | 13.188 | 27 |

Só uma página passa no filtro (posição ≤ 20 e 50+ impressões), com ganho de
~4 cliques. O clique baixo é problema de posição. A tela fica, porque está
certa e passa a importar quando as páginas subirem; a alavanca de curto
prazo da DataKnow é a página 2 (3.321 impressões, zero clique), quase toda
em termos comerciais do site principal ("agencia performance marketing"
16-19, "crm a medida" 12, "agencia facebook ads" 20). O blog, com 23
impressões em 90 dias, não é alavanca de curto prazo.

Lição registrada: média de CTR esconde a distribuição de posição. Antes de
prometer ganho por título, olhar a faixa.

## 83. Deixa de ser SaaS: só a equipe entra (28/12)

Decisão do dono: o Ranknow passa a ser ferramenta interna da agência.
Cliente não tem login. Isso inverte a pergunta da segurança: não é mais
"um cliente vê o outro?", é "quem não é da equipe vê alguma coisa?".

**Acesso.** Cadastro, onboarding de workspace e confirmação de cadastro
saíram do código. Uma função do banco decide tudo, `eh_admin_da_agencia()`
(migração 0026): estar em `agencia_admins` e, se a pessoa ligou as duas
etapas, ter digitado o código nesta sessão. `auth_workspace_ids()` depende
dela, então todas as policies herdaram a regra sem serem reescritas. Conta
válida fora da lista cai em `/sem-acesso`, e no banco não lê nada.

**Duas etapas.** Em Configurações → Segurança, por pessoa. Celular perdido:
apagar o fator do usuário no painel do Supabase.

**Prova.** As 26 migrações num Postgres descartável, com quatro tipos de
intruso contra as 21 tabelas: 17 furos antes da 0026, zero depois. Todas as
telas e rotas da versão final pedidas sem login, com conta de fora e com
senha certa sem o código: nenhuma abriu. `scripts/isolamento.mjs` repete a
parte do banco em produção (cria e apaga contas descartáveis).

**Outros reparos.** Next 16.5.3 e dependências (7 falhas conhecidas → 0 em
produção). O leitor de sites confere cada redirecionamento e o IP por trás
do nome. O contador de visitas recusa lixo. A CSP passou a bloquear.

**Efetividade.** O robô semanal reauditava o último endereço digitado, e
dois dos três blogs mediam o site de outra empresa. Agora audita sempre o
site do cliente, e Início e Relatórios só mostram nota desse site. Passou a
disparar todo dia, com cada cliente vencendo de sete em sete: antes ele
cortava a lista em cinco e o sexto cliente nunca seria acompanhado. Cliente
sem perguntas de Raio X ganha as dele sozinho.

Limites de quantidade por hora ficaram como estão: com só a equipe dentro,
não protegem de ninguém.
