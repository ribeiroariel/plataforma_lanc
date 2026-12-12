-- Migração 2026-12-11 — carboniladas: nº de lavagens com etanol + acetato de
-- etila escolhido por teste (1 a 4; null = padrão do manual, 3). Quem pode
-- mudar segue a policy de update de projeto_testes (responsável/coautor).
-- Seguro rodar mais de uma vez.
alter table public.projeto_testes add column if not exists n_lavagens smallint;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'projeto_testes_n_lavagens_check') then
    alter table public.projeto_testes
      add constraint projeto_testes_n_lavagens_check
      check (n_lavagens is null or n_lavagens between 1 and 4);
  end if;
end $$;
