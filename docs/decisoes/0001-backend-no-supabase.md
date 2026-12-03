# 0001. Backend no Supabase

- **Data**: 02/12/2026
- **Status**: aceita

## Contexto
O site é estático (GitHub Pages) e precisa de três coisas que uma página sozinha não faz: coletar o Job Bank
de tempos em tempos, guardar as vagas e chamar um LLM sem expor a chave no navegador. O plano anterior era um
Cloudflare Worker para os agentes, que nunca chegou a ser publicado.

## Decisão
Usar o projeto Supabase que o dono já tinha ("Person DataBase", plano gratuito):
- Postgres no schema `radar`, lido pela página por RPCs `public.radar_*` com a chave *publishable*;
- pg_cron + pg_net chamam as Edge Functions (`ingest`, `aggregate`) só quando há trabalho;
- Edge Function `agents` guarda a chave do LLM como *secret*.

## Alternativas
| Opção | Por que não |
|---|---|
| GitHub Actions agendado + JSON no repositório | Repositório público: os dados de terceiros ficariam no histórico do git para sempre; agendamento do Actions atrasa e pode ser desligado por inatividade |
| Cloudflare Worker + D1 | Mais uma conta e outro banco; o Supabase já existia e traz cron e Postgres |
| Servidor próprio (VPS) | Custo e operação sem retorno nesta escala |

## Consequências
- Custo zero, mas o projeto é **compartilhado** com tabelas de outros projetos (`portfolio_*`, `"Pluggy API"`):
  tudo do Radar fica no schema `radar`, e nada fora dele é tocado.
- O plano gratuito pausa o projeto após inatividade e limita o tempo de execução das funções; por isso a coleta
  roda em fatias curtas com *lease* e progresso salvo no banco.
- Avisos de segurança de RPC `security definer` liberada para anon são esperados: é a única porta de leitura.
- As Edge Functions ainda são publicadas manualmente (MCP), não pelo CI. Ver `CLAUDE.md`, seção Deploy.
