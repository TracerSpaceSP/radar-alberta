# Radar Alberta: guia para sessões do Claude Code

Site de vagas em Alberta (Canadá) para quem vem de fora: vagas com LMIA do Job Bank, análise de currículo
por IA e um agregador de outros portais. Página estática no GitHub Pages, backend no Supabase.
O README explica o produto para humanos; este arquivo explica como mexer no código sem quebrar nada.
Decisões e seus porquês: `docs/decisoes/`.

## Regras que não se quebram

- **Nenhuma chave no código, no chat ou em comando.** Segredos só como *secrets* do Supabase, cadastrados
  pelo dono do projeto: `GEMINI_API_KEY`, `ADZUNA_APP_ID`, `ADZUNA_APP_KEY`, `JOOBLE_API_KEY`.
  `.env.example` lista só nomes. O Claude nunca digita nem imprime chaves.
- **O projeto Supabase é compartilhado** ("Person DataBase", ref `scmqntgxetacfnyqgwbr`). Tudo do Radar fica
  no schema `radar`; as RPCs públicas começam com `public.radar_`. Nunca tocar em `portfolio_*` nem em `"Pluggy API"`.
- **Sem scraping de LinkedIn, Indeed ou Glassdoor.** Fontes só por API oficial, dados abertos do governo
  ou APIs públicas de vagas de ATS (Ashby, Greenhouse, Lever).
- **Termos das fontes**: cada vaga da Adzuna leva o selo "Adzuna" (≥ 116×23 px) com link para adzuna.ca;
  `redirect_url` sem alteração; a página mostra só título e resumo de ~250 caracteres; dados de
  Adzuna e Jooble ficam só no banco, nunca no repositório (ele é público). Jooble só liga com permissão escrita.
- **Currículo é dado pessoal**: só o plano pago do Gemini (o gratuito proíbe dados pessoais), `store: false`,
  e o banco guarda no máximo o perfil anônimo.
- **IA paga só nos agentes de currículo.** O agregador é custo zero: classificação por palavras-chave.
- **O repositório precisa ficar público**: na conta gratuita do GitHub, o Pages só funciona assim.
  Ele já ficou privado uma vez e o site caiu com 404 no deploy.
- Commit ou push só quando o usuário pedir.

## Mapa

| Caminho | O que é |
|---|---|
| `src/template.html` | Página principal (vagas LMIA). `tools/build_site.py` embute `data/` como reserva e gera `index.html` |
| `src/vagas.html` | Página do agregador; lê `public.radar_listings()` |
| `tools/build_site.py` | Gera `index.html` e `vagas.html` (troca `__SUPABASE_URL__` / `__SUPABASE_KEY__`). As duas saídas são git-ignoradas |
| `supabase/migrations/` | Schema `radar`, crons e RPCs, em ordem de data |
| `supabase/functions/ingest` | Coleta do Job Bank em fatias de 75 s (busca → detalhes/NOC → histórico LMIA) |
| `supabase/functions/agents` | AnalistaCurriculo e ParserJob no Gemini 4 Hydrogen; `GET /status` → `{"live":bool}` |
| `supabase/functions/aggregate` | Agregador: Adzuna, Jooble, páginas de carreira; `GET /status` mostra as fontes ligadas |
| `supabase/functions/seed` | Carga inicial (já rodada); a cópia no ar responde 410 |
| `data/` | Retrato de 01/12/2026 (1.166 vagas, 4.401 LMIAs aprovadas) e exemplos de currículo fictícios |
| `tools/` | Scripts Python de coleta local, LMIA, ranking e avaliação dos agentes |

Fluxo de dados:
```
pg_cron */2 min  → radar.kick()          → ingest    → radar.jobs, radar.ingest_runs
pg_cron */10 min → radar.kick_listings() → aggregate → radar.listings, radar.listing_runs
Página → public.radar_jobs() / radar_listings() / radar_status()  (chave publishable, só leitura)
Página → POST agents/profile, agents/match → Gemini   (limite por IP e teto diário em radar.api_hits)
```
Os crons só chamam a função quando há trabalho (`tick_needed()`, `listings_due()`: 7 h desde a última
coleta boa, 1 h após uma falha). Os *leases* em `claim_tick()` e `claim_listing_run()` impedem execuções em paralelo.

## Comandos

```sh
# testes (o CI roda os dois antes de publicar)
cd supabase/functions/aggregate && npm test
cd supabase/functions/agents && npm ci --omit=dev && npm test

# montar e ver o site localmente
python tools/build_site.py
python -m http.server 8765 --bind 127.0.0.1     # .claude/launch.json: "radar-site"
```

Saúde em produção:
- `GET https://scmqntgxetacfnyqgwbr.supabase.co/functions/v1/aggregate/status`
- `GET .../functions/v1/agents/status`
- SQL: `select * from radar.ingest_runs order by id desc limit 5;` e o mesmo em `radar.listing_runs`.

## Deploy

- **Site**: push em `main` → `.github/workflows/pages.yml` (test-api + test-aggregate → build → deploy).
- **Edge Functions**: não são publicadas pelo CI. Esta máquina não tem Supabase CLI nem token de acesso,
  então o deploy é feito pelo MCP do Supabase (`deploy_edge_function`), enviando **o conteúdo exato de todos
  os arquivos** da função (entrypoint `index.ts`, `verify_jwt` conforme `supabase/config.toml`).
  Depois de publicar, confira com `get_edge_function` que o código no ar é igual ao do repositório.
  Isso já divergiu uma vez. O próximo passo planejado é um job de deploy no CI com o secret `SUPABASE_ACCESS_TOKEN`.
- **Migrations**: crie o arquivo em `supabase/migrations/AAAAMMDDHHMMSS_nome.sql` e aplique o mesmo conteúdo
  com `apply_migration`. Depois rode `get_advisors`. Os avisos de RPC `security definer` liberada para anon
  e de RLS sem policy são intencionais: o acesso é só pelas funções `public.radar_*`.
- Forçar uma coleta do agregador: recue `started_at` da última execução `done` de `radar.listing_runs` em
  8 h e rode `select radar.kick_listings();`.

## Armadilhas já encontradas

- **Jooble**: a chave e o endpoint precisam ser de `ca.jooble.org`; a chave de jooble.org cobre só os EUA.
  A API não tem filtro de data, e `updated` vem sem fuso (tratado como UTC). Plano gratuito: 100 requisições por dia.
- **Adzuna**: sem chave, todo endpoint responde 401 AUTH_FAIL, então não dá para testar o formato antes.
  Salário com `salary_is_predicted` é estimativa da própria Adzuna e é descartado.
- **Regex com acentos**: escreva `/[̀-ͯ]/`. Caracteres combinantes literais se perdem no deploy pelo MCP.
- **Greenhouse** escapa o HTML duas vezes (`cleanText` decodifica duas vezes).
- **Job Bank**: às vezes leva 25–30 s para responder a partir dos IPs do Supabase; `robots.txt` pede 5 s entre requisições.
- **"Basic security clearance"** no Job Bank é checagem de antecedentes, não exigência de cidadania.
- **Cabeçalho do `index.html`** entre 981 e 1200 px: a busca tem `width: 44vw` para não estourar;
  ao acrescentar um campo na busca, confira 1024 px, 1440 px e 375 px (sem rolagem horizontal).
- **Classificador**: depois de mexer em `config/palavras-chave.json`, rode os testes. Um deles mede a
  fração de "Outros" nos 1.166 títulos reais e exige menos de 10% (hoje 3,5%).
- **Supabase gratuito** pausa o projeto após inatividade; se tudo responder erro, verifique isso primeiro.

## Convenções

- Interface e README em português do Brasil; código, comentários e mensagens de log em inglês.
- Código enxuto, funções puras testáveis em Node (`core.js` recebe o banco injetado); I/O só em `index.ts`.
- Configuração editável em JSON (`config/`), validada na inicialização.
- Datas absolutas nos documentos (ex.: "03/12/2026"), nunca "ontem".
- Mudou uma decisão ou achou uma armadilha nova: atualize este arquivo ou `docs/decisoes/` no mesmo commit.
