# Radar Alberta

Vagas com LMIA em Alberta, tiradas do Job Bank do governo do Canadá, ordenadas pela situação de imigração de quem procura (permissão aberta, precisa de LMIA, busca o AAIP, cidadão ou PR). Quem tem currículo recebe as vagas compatíveis, com o que combina e o que falta em cada uma.

O site mostra sinais públicos (LMIA solicitada, histórico de LMIA aprovada do empregador, ocupação NOC, salário). **Não é aconselhamento de imigração.**

## Arquitetura

```
GitHub Pages (index.html)  ──RPC radar_jobs()──────────▶  Supabase Postgres (schema radar)
        │                                                     ▲            │ pg_cron a cada 2 min:
        └──POST /agents/profile, /match ──▶ Edge Function     │            │ "tem coleta pendente?"
                                            agents ──▶ Gemini 4 Hydrogen   ▼
                                                              Edge Function ingest ──▶ Job Bank
```

| Peça | Onde | O que faz |
|---|---|---|
| `src/template.html` | repositório | Página única; `tools/build_site.py` embute um retrato dos dados (reserva) e gera `index.html` |
| `supabase/migrations/` | Supabase | Schema `radar` (vagas, listas de LMIA, execuções, limites) e o agendamento |
| `supabase/functions/ingest` | Supabase | Coleta do Job Bank em fatias de 75 s: busca → detalhes (NOC e requisitos) → histórico LMIA |
| `supabase/functions/agents` | Supabase | Os dois agentes: **AnalistaCurriculo** (PDF → perfil anônimo) e **ParserJob** (perfil + até 20 vagas → notas de 0 a 100) |
| `supabase/functions/seed` | repositório | Carga inicial a partir de `data/` (já rodada em 02/12/2026; a cópia no ar é um stub) |
| `data/` | repositório | Retrato de 01/12/2026: 1.166 vagas, 4.401 LMIAs aprovadas (2025T3–2026T2), exemplos |
| `.github/workflows/pages.yml` | GitHub Actions | Testa os agentes, monta o site e publica no Pages a cada push em `main` |

### Atualização a cada 7 horas

1. O pg_cron roda `radar.kick()` a cada 2 minutos. A função só chama a Edge Function `ingest` quando `radar.tick_needed()` diz que há trabalho: a última coleta começou há mais de 7 horas, ou há uma coleta em andamento com fatias pendentes. Horas ociosas não geram nenhuma invocação.
2. Cada fatia dura até 75 s, espera 5 s entre requisições (o `robots.txt` do Job Bank pede isso) e guarda o progresso em `radar.ingest_runs`. Um *lease* de 160 s impede duas fatias em paralelo.
3. Fases: **busca** (todas as páginas; vagas novas entram, as que sumiram são fechadas) → **detalhes** (NOC e requisitos das vagas novas, até 400 por coleta) → **finalização** (recalcula o histórico de LMIA do empregador).
4. Proteções: vagas só são fechadas se a coleta viu pelo menos metade das ativas (um bloqueio não apaga a base); três fatias seguidas com erro marcam a coleta como `failed`, e outra começa 1 hora depois.
5. O site lê `public.radar_jobs()` com a chave *publishable* (só leitura dessa função). Se o Supabase falhar, mostra o retrato embutido.

Saúde da coleta: `select * from radar.ingest_runs order by id desc limit 5;` no SQL Editor, ou a RPC pública `radar_status()`.

### Por que Edge Functions

Uma página estática não guarda segredo: a chave da API do Gemini no navegador seria roubada no primeiro dia. A função `agents` guarda a chave como *secret*, aceita só a origem do site, limita 10 análises por minuto por IP e 300 chamadas por dia no total (teto da conta do Gemini), e só avalia vagas que existem no banco, então não serve como proxy genérico de LLM.

## Ranking

O modelo só dá notas de aderência. A ordem é calculada no navegador, para que um currículo manipulado não controle o resultado.

```
aderência = 0,30 habilidades + 0,25 experiência + 0,15 senioridade + 0,15 credenciais + 0,05 idioma + 0,10 preferências
nota      = 0,50 aderência + 0,25 sinais + 0,15 salário + 0,10 recência
salário   = salário-hora / 36 × 75   (36 $/h ≈ mediana de AB = 75 pontos; × 0,6 se abaixo do mínimo pedido)
recência  = 100 × 0,5^(dias / 45)
```

- Requisito obrigatório ausente (credenciais = 0): nota limitada a 40.
- Vaga só para cidadãos ou PR, quando a situação é outra: nota × 0,2.
- Sinais para quem busca o AAIP: LMIA no anúncio (+25), empregador já aprovado (+15), NOC TEER 0–3 (+10), mesma ocupação do currículo (+20), salário baixo em Calgary ou Edmonton (−20).

`tools/rank.py` reproduz a fórmula em Python para testes.

## Ligar a análise de currículo

Os agentes rodam no **Gemini 4 Hydrogen** (`gemini-4-hydrogen`, estável desde 12/11/2026; Interactions API, `store: false`). Raciocínio `low` na leitura do currículo e `medium` na avaliação das vagas. O site funciona sem a chave: mostra os exemplos e deixa o envio desligado.

**Só o plano pago do Gemini serve.** Os termos do plano gratuito proíbem enviar informação pessoal (*"Do not submit sensitive, confidential, or personal information to the Unpaid Services"*), e um currículo é informação pessoal. No plano pago, o Google não usa os dados para treinar modelos. A assinatura Google AI Pro / Gemini Pro não inclui a API.

1. Em [aistudio.google.com](https://aistudio.google.com), crie uma chave num projeto do Google Cloud **com faturamento ativo**. Defina um orçamento com alerta no Cloud Billing.
2. Cadastre a chave no Supabase como *secret*, nunca no código: Supabase → projeto *Person DataBase* → Edge Functions → Secrets → `GEMINI_API_KEY`.
3. Em até 5 minutos, `GET /functions/v1/agents/status` responde `{"live":true}` e o site libera o envio.

Configurações opcionais, também como *secrets*:
- `GEMINI_MODEL` troca o modelo (padrão `gemini-4-hydrogen`; `gemini-3.5-flash-lite` custa cerca de um terço).
- `GEMINI_THINKING_PROFILE` e `GEMINI_THINKING_MATCH` mudam o raciocínio (`low`, `medium`, `high`, `xhigh`; o Gemini 4 não aceita `minimal`). Tokens de raciocínio são cobrados como saída.
- `RADAR_PER_MINUTE` e `RADAR_PER_DAY` ajustam os limites (padrão 10 por IP por minuto e 300 por dia no total).

Custo estimado [Palpite]: cerca de 20 mil tokens de entrada e 10 a 14 mil de saída, contando o raciocínio, por currículo (perfil + 20 vagas). Isso dá entre US$ 0,10 e 0,14 por análise no Hydrogen (US$ 1,50 / US$ 7,50 por milhão de tokens). Com o teto padrão de 300 chamadas por dia (uns 150 currículos), o gasto máximo fica em torno de US$ 20 por dia; baixe `RADAR_PER_DAY` se quiser um teto menor. Cada chamada registra os tokens usados no log da função (`gemini usage`).

Para comparar com o Claude: `python tools/eval_agents.py saida.json` roda os 3 currículos fictícios de `data/cv/` pela função no ar (6 chamadas pagas) e compara com as saídas do Sonnet em `data/samples.json`.

Os 3 exemplos do site (`data/samples.json`) foram gerados antes, com o Claude Sonnet 5.5, e continuam identificados assim.

## Agregador: todas as vagas de Alberta (`vagas.html`)

Uma segunda página, sem filtro de LMIA, reúne vagas de portais (Adzuna, Jooble) e das páginas de carreira de empresas de Alberta. Custo zero: nenhuma IA na coleta ou na classificação, e roda no mesmo Supabase gratuito.

```
pg_cron a cada 10 min ─▶ radar.kick_listings() ─(se passaram 7 h)─▶ Edge Function aggregate
   aggregate: adaptadores ─▶ normalizar ─▶ classificar área ─▶ deduplicar ─▶ radar.listings
vagas.html ──RPC radar_listings(filtros, página)──▶ radar.listings
```

| Peça | Onde |
|---|---|
| Adaptadores (`fetchJobs()` → `Vaga[]`) | `supabase/functions/aggregate/adapters/`: `adzuna.js`, `jooble.js`, `empresas.js` (Ashby, Greenhouse, Lever) |
| Normalização, classificador, dedup, retry | `supabase/functions/aggregate/lib/` (funções puras, testadas em Node) |
| Configuração | `supabase/functions/aggregate/config/`: `mapa-categorias.json`, `palavras-chave.json`, `empresas.json` |
| Banco | `supabase/migrations/20261203120000_radar_listings.sql`: `radar.listings`, `radar.listing_runs`, RPC `radar_listings` |
| Página | `src/vagas.html` → `vagas.html` (gerada por `tools/build_site.py`) |
| Testes | `supabase/functions/aggregate/test/pipeline.mjs` (`npm test`, sem rede) |

Regras da coleta:
- **Retry**: até 3 tentativas com espera de 1 s e 2 s em erro de rede, 408, 429 e 5xx. Outros 4xx falham na hora.
- **Falha parcial**: a fonte que falhar mantém as vagas anteriores. Se todas falharem, nada é gravado e a coleta é refeita em 1 hora.
- **Dedup**: chave = título + empresa (sem Inc., Ltd. etc.) + cidade, sem acento. Fica a versão mais nova; os links das outras fontes vão para `fontes_extras` ("Também em Jooble").
- **Expiração**: sai da lista a vaga publicada há mais de 30 dias que não foi vista de novo nos últimos 2 dias. As páginas de carreira devolvem a lista completa da empresa, então a vaga que some de lá sai na hora.
- **Áreas**: primeiro a categoria da fonte (`mapa-categorias.json`), depois palavras-chave no título (peso 3) e no resumo (peso 1). Termo com mais palavras pesa mais, e `*` no fim casa como prefixo. Sem acerto, a vaga vai para "Outros", e os títulos ficam em `radar.listing_runs.outros` para você ampliar as palavras. Nos 1.166 títulos reais do Job Bank, 3,5% caem em "Outros" (salões, tatuagem, lava-jato: não há área para serviços pessoais). O classificador é um módulo isolado (`classify(vaga) → área`) e pode virar Gemini gratuito ou Ollama sem mexer no resto. Títulos de vaga não são dado pessoal.
- **Selo de LMIA**: a empresa é cruzada com `radar.lmia_employers`, a mesma regra do Job Bank. O selo indica histórico do empregador, não que a vaga ofereça LMIA.

### Ligar as fontes

As chaves ficam nos *secrets* do Supabase (Edge Functions → Secrets), nunca no código. `.env.example` lista os nomes.

1. **Adzuna**: crie a conta em [developer.adzuna.com](https://developer.adzuna.com) e cadastre `ADZUNA_APP_ID` e `ADZUNA_APP_KEY`. A coleta seguinte já usa as duas. Por padrão são 15 páginas de 50 vagas por coleta, no máximo 2.000 chamadas em 30 dias; ajuste com `ADZUNA_PAGES_PER_RUN` e `ADZUNA_MONTHLY_CALLS` conforme o limite que aparece na sua conta.
2. **Jooble**: peça a chave em [ca.jooble.org/api/about](https://ca.jooble.org/api/about) (a chave de jooble.org cobre só os EUA) e cadastre `JOOBLE_API_KEY`. O plano gratuito dá 100 requisições por dia; o padrão usa 5 por coleta (`JOOBLE_PAGES_PER_RUN`), cerca de 17 por dia. A API não tem filtro de data, então vagas com mais de 30 dias são descartadas na coleta. O adaptador segue a documentação oficial (help.jooble.org, "REST API Documentation"). Os termos da Jooble proíbem republicar o conteúdo sem permissão por escrito, então só ligue com a aprovação em mãos.
3. **Empresas**: inclua em `config/empresas.json` (`{"nome", "ats": "ashby" | "greenhouse" | "lever", "slug"}`) e reimplante a função `aggregate`. Já estão ligadas Jobber, Neo Financial e Benevity (Ashby).

Termos que a página cumpre:
- **Adzuna**: cada vaga exibida leva o selo "Adzuna" (≥ 116×23 px) com link para adzuna.ca, e o `redirect_url` é usado sem alteração. A chave gratuita é "para avaliar a API". Uso comercial, ou com receita, exige licença.
- **Todas as fontes**: a página mostra só título e um resumo de até ~250 caracteres, e o botão "Ver vaga" abre o anúncio original (`target="_blank" rel="noopener noreferrer nofollow"`).
- **Armazenamento**: os dados ficam só no banco. Nada vai para o repositório público, porque o histórico do git não se apaga se o acesso for encerrado.

Conferir quais fontes estão ligadas (só nomes, nunca valores de chave): `GET https://<projeto>.supabase.co/functions/v1/aggregate/status`.

Saúde da coleta: `select id, status, fontes, novas, removidas, outros from radar.listing_runs order by id desc limit 5;`

## Atualizar os dados

Automático (ver acima). Os scripts em `tools/` continuam servindo para regenerar o retrato em `data/` ou testar o parser localmente. As listas de LMIA aprovadas são trimestrais e ainda são carregadas à mão: baixe os novos xlsx (URLs em `tools/lmia_urls.txt`), rode `tools/parse_lmia.py`, faça commit de `data/lmia_ab.json` e reimplante a função `seed` uma vez.

## Limites conhecidos

- Na lista de LMIA, só o Job Bank está ligado. As outras fontes do MVP (New Canadian Jobs, jobpostings.alberta.ca, Randstad, Robert Half, Communitech) ainda não. O agregador (`vagas.html`) tem as próprias fontes; Careerjet e os dados abertos do Job Bank ficaram de fora (o Careerjet exige ID de afiliado, e o Job Bank já é coletado direto).
- No plano gratuito, o Supabase pausa projetos parados por 7 dias. A coleta a cada 7 horas gera atividade no banco, mas isso não é garantia documentada de que a pausa não acontece.
- O pré-filtro do currículo usa NOC e palavras do título; ocupações com títulos muito diferentes podem ficar de fora.
- O teste com 3 currículos fictícios não prova qualidade. Para isso é preciso um conjunto de ~30 currículos reais com a ordem "correta" definida por alguém da área.

## Créditos

Fotos: [Pixabay](https://pixabay.com), sob a licença de conteúdo do Pixabay; ilustram a região da vaga, não o empregador. Vagas: [Job Bank](https://www.jobbank.gc.ca); na página do agregador, [Adzuna](https://www.adzuna.ca) (quando ligado) e páginas de carreira das empresas. Listas de LMIA: [Open Government Canada](https://open.canada.ca).
