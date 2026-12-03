# 0004. Fontes de dados e o sinal de elegibilidade para estrangeiros

- **Data**: 01/12/2026
- **Status**: aceita

## Contexto
O público é quem vem de fora e quer trabalhar em Alberta, com foco inicial em TI. A primeira ideia era
filtrar só vagas com LMIA.

## O que os dados mostraram
- A busca de LMIA de Alberta no Job Bank trouxe 1.166 vagas, todas "LMIA solicitada". As ocupações dominantes
  são cozinheiro, supervisor de alimentação, motorista de caminhão, gerente de restaurante e cuidador. TI quase
  não aparece.
- Só 16% dos empregadores (189 de 1.166) bateram com as listas de LMIA aprovadas por normalização de nome.

## Decisão
- **Ordenar pela situação de quem procura** (permissão aberta, precisa de LMIA, busca o AAIP, cidadão ou PR),
  em vez de um filtro só de LMIA. Para TI, o caminho realista é a permissão aberta ou o AAIP Accelerated Tech
  Pathway, não a LMIA.
- O selo de LMIA indica **histórico do empregador**, não que a vaga ofereça LMIA.
- Fontes permitidas: Job Bank (respeitando o `crawl-delay` de 5 s), dados abertos do governo (listas de LMIA),
  APIs oficiais (Adzuna, Jooble) e APIs públicas de ATS.
- **Fontes proibidas**: scraping de LinkedIn, Indeed, Glassdoor e Wellfound.

## Consequências
- A busca por nome de empregador perde casos; *fuzzy matching* é uma melhoria conhecida.
- As listas de LMIA aprovadas são trimestrais e carregadas à mão (`tools/parse_lmia.py`).
- O site precisa deixar claro que não é aconselhamento de imigração.
