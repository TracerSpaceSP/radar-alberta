# Radar Alberta

Vagas com LMIA em Alberta, tiradas do Job Bank do governo do Canadá, ordenadas pela situação de imigração de quem procura (permissão aberta, precisa de LMIA, busca o AAIP, cidadão ou PR). Quem tem currículo recebe as vagas compatíveis, com o que combina e o que falta em cada uma.

O site mostra sinais públicos (LMIA solicitada, histórico de LMIA aprovada do empregador, ocupação NOC, salário). **Não é aconselhamento de imigração.**

## Arquitetura

```
GitHub Pages (index.html estático)  ──POST /profile, /match──▶  Cloudflare Worker (api/)  ──▶  Claude Sonnet 5.5
        │                                                              │
        └── data/jobs.json, data/details.json ◀── lidos pelo Worker ───┘
```

| Peça | Onde | O que faz |
|---|---|---|
| `src/template.html` | repositório | Página única; `tools/build_site.py` injeta vagas, fotos e exemplos e gera `index.html` |
| `data/jobs.json` | Pages | 1.166 vagas com LMIA em AB (Job Bank, coletadas em 01/12/2026) cruzadas com 4.401 LMIAs aprovadas (2025T3–2026T2) |
| `data/details.json` | Pages | NOC 2021 e requisitos de cada vaga, da página de detalhe do Job Bank |
| `data/samples.json` | repositório | 3 currículos fictícios processados pelo Claude Sonnet 5.5 sobre vagas reais (exemplos do site) |
| `api/` | Cloudflare Workers | Os dois agentes: **AnalistaCurriculo** (PDF → perfil anônimo) e **ParserJob** (perfil + até 20 vagas → notas de 0 a 100) |
| `.github/workflows/pages.yml` | GitHub Actions | Testa a API, monta o site e publica no Pages a cada push em `main` |

### Por que um Worker

Uma página estática não guarda segredo: a chave da API do Claude no navegador seria roubada no primeiro dia. O Worker guarda a chave como *secret*, aceita só a origem do site, limita 10 análises por minuto por IP e só avalia vagas que existem em `data/jobs.json`, então não serve como proxy genérico de LLM.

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

O site funciona sem a API (mostra os exemplos). Para analisar currículos de verdade:

```bash
cd api
npm ci
npx wrangler login
npx wrangler secret put ANTHROPIC_API_KEY   # cole a chave quando pedir; nunca a coloque no código
npx wrangler deploy                          # imprime a URL, ex.: https://radar-alberta-api.<conta>.workers.dev
```

Depois, no GitHub: **Settings → Secrets and variables → Actions → Variables → New variable** `RADAR_API_URL` = URL do Worker, e rode o workflow *Testar e publicar* de novo.

Custo estimado [Palpite]: cerca de 25 mil tokens de entrada e 6 mil de saída por currículo (perfil + 20 vagas), entre US$ 0,10 e 0,15 por análise no Sonnet 5.5 (US$ 2 / US$ 10 por milhão de tokens).

## Atualizar os dados

```bash
python -I tools/scrape_jobbank.py data/jobbank_ab_lmia.json        # busca do Job Bank, 5 s entre páginas (robots.txt)
python -I tools/parse_lmia.py <pasta-com-xlsx> data/lmia_ab.json    # listas de LMIA aprovadas (URLs em tools/lmia_urls.txt)
python -I tools/build_data.py data/jobbank_ab_lmia.json data/lmia_ab.json data/jobs.json
python -I tools/crawl_details.py data/jobs.json data/details.json  # NOC e requisitos; retoma de onde parou
python tools/build_site.py                                         # gera index.html localmente
```

## Limites conhecidos

- Os dados são uma foto de 01/12/2026; a coleta diária ainda não está automatizada.
- O pré-filtro do currículo usa NOC e palavras do título; ocupações com títulos muito diferentes podem ficar de fora.
- O teste com 3 currículos fictícios não prova qualidade. Para isso é preciso um conjunto de ~30 currículos reais com a ordem "correta" definida por alguém da área.

## Créditos

Fotos: [Pixabay](https://pixabay.com), sob a licença de conteúdo do Pixabay; ilustram a região da vaga, não o empregador. Vagas: [Job Bank](https://www.jobbank.gc.ca). Listas de LMIA: [Open Government Canada](https://open.canada.ca).
