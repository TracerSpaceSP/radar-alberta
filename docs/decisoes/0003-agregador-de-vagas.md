# 0003. Agregador de vagas (`vagas.html`): dados no banco, classificação sem IA

- **Data**: 03/12/2026
- **Status**: aceita

## Contexto
A especificação pedia reunir vagas de Alberta de outros portais (Adzuna, Jooble), classificar por área,
remover duplicatas, atualizar sozinho e mostrar numa página com filtros, a custo zero.
Ela sugeria GitHub Actions gravando um `vagas.json` no repositório.

## Decisão
- **Edge Function `aggregate` no Supabase**, no mesmo esquema de agendamento do Job Bank (cron a cada 10 min,
  coleta quando passaram 7 h), em vez de Actions + `vagas.json`. Os termos da Adzuna e da Jooble restringem
  redistribuição, e o repositório é público: um JSON commitado fica no histórico mesmo se o acesso for encerrado.
- **Classificação por palavras-chave** (`config/palavras-chave.json`) e pelo mapa de categorias da fonte;
  nenhuma IA paga. A regra de custo zero vale só para o agregador; os agentes de currículo continuam no Gemini pago.
- **Página separada**, sem filtro de LMIA, com selo de histórico de LMIA do empregador.
- **Adzuna primeiro**; Jooble implementada mas desligada até haver chave de `ca.jooble.org` e permissão escrita.
- Páginas de carreira de empresas (APIs públicas de Ashby, Greenhouse, Lever) como fonte sem chave.

## Regras do pipeline
- Uma fonte que falha mantém as vagas anteriores; se todas falharem, nada é gravado.
- Dedup por título + empresa (sem Inc., Ltd. etc.) + cidade; fica a versão mais nova, os outros links vão para
  `fontes_extras`.
- Expiração: publicada há mais de 30 dias e não vista há 2. Fontes de ATS são completas: a vaga que some é
  removida na hora.
- Orçamento mensal de chamadas por fonte, registrado em `radar.listing_runs`.

## Consequências
- Sem as chaves da Adzuna, a página mostra só as empresas de `config/empresas.json`.
- A chave gratuita da Adzuna é "para avaliar a API"; uso comercial exige licença.
- Trocar o classificador por um modelo depois é isolado: `createClassifier()` tem um contrato de uma função.
