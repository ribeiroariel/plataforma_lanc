-- Correção avulsa (2026-12-08) — SOD eritrócitos, leva 1, projeto Eryngium
-- horridum (projeto_testes 29e27da2-f924-47c6-b4da-273b451d4041).
--
-- O teste já está encerrado, então as travas do banco (travar_confirmado e
-- bloquear_encerrado_resultados) impedem qualquer alteração pelo site. Esta
-- correção desliga as duas travas só durante a transação, aplica as
-- correções que o Ariel deixou nas observações e liga de novo.
--
-- Correções (anotadas nas observações de cada rato):
--   * Rato 21 ("esse é o 25") e rato 25 ("esse é o 21"): as leituras foram
--     digitadas trocadas. Troca as leituras e o valor calculado entre os dois.
--   * Rato 29 ("698 é primeiro"): o 0,698 digitado em 120 s é a leitura de
--     0 s; as demais andam uma posição.
--     Antes: 0,811 / 0,928 / 0,991 / 1,052 / 0,698
--     Depois: 0,698 / 0,811 / 0,928 / 0,991 / 1,052
--     % de inibição recalculado com a mesma fórmula da tela:
--     (1 − inclinação/controle) × 100, controle = 0,114 ΔAbs/min → −55,79.
--   * Rato 25 (depois da troca): leitura de 60 s 0,145 → 1,045.
--
-- As observações antigas ficam registradas junto da nota de correção.
-- Rodar uma vez no SQL Editor do Supabase.

begin;

alter table public.resultados_teste disable trigger travar_confirmado;
alter table public.resultados_teste disable trigger bloquear_encerrado_resultados;

-- 1) Troca 21 <-> 25
with par as (
  select
    max(case when rato = '21' then leituras::text end)::jsonb as l21,
    max(case when rato = '21' then valor_calculado end) as v21,
    max(case when rato = '25' then leituras::text end)::jsonb as l25,
    max(case when rato = '25' then valor_calculado end) as v25
  from public.resultados_teste
  where projeto_teste_id = '29e27da2-f924-47c6-b4da-273b451d4041'
    and rato in ('21', '25')
)
update public.resultados_teste r
set leituras = case r.rato when '21' then par.l25 else par.l21 end,
    valor_calculado = case r.rato when '21' then par.v25 else par.v21 end,
    observacoes = case r.rato
      when '21' then 'Correção 08/12/2026: leituras trocadas com o rato 25 (digitadas na linha errada). Obs. original: "esse é o 25, era"'
      else 'Correção 08/12/2026: leituras trocadas com o rato 21 (digitadas na linha errada). Obs. original: "esse é o 21"'
    end
from par
where r.projeto_teste_id = '29e27da2-f924-47c6-b4da-273b451d4041'
  and r.rato in ('21', '25');

-- 1b) Rato 25 (leituras que estavam no 21): 60 s foi digitado 0,145, era 1,045
--     (confirmado pelo Ariel). O % de inibição não muda (−42,98): o ponto de
--     60 s é o centro da regressão e não altera a inclinação.
update public.resultados_teste
set leituras = jsonb_set(leituras, '{colunas,t60}', '"1.045"'::jsonb),
    observacoes = observacoes || ' | 60 s digitado 0,145, corrigido para 1,045.'
where projeto_teste_id = '29e27da2-f924-47c6-b4da-273b451d4041'
  and rato = '25'
  and leituras->'colunas'->>'t60' = '0.145';  -- só depois da troca, uma vez

-- 2) Rato 29: 0,698 é a primeira leitura
update public.resultados_teste
set leituras = jsonb_set(
      leituras, '{colunas}',
      '{"t0":"0.698","t30":"0.811","t60":"0.928","t90":"0.991","t120":"1.052"}'::jsonb
    ),
    valor_calculado = -55.78947368421056,
    observacoes = 'Correção 08/12/2026: 0,698 era a leitura de 0 s, digitada em 120 s; leituras reordenadas e % de inibição recalculado. Obs. original: "698 é primeiro"'
where projeto_teste_id = '29e27da2-f924-47c6-b4da-273b451d4041'
  and rato = '29'
  and leituras->'colunas'->>'t120' = '0.698';  -- só aplica uma vez

alter table public.resultados_teste enable trigger bloquear_encerrado_resultados;
alter table public.resultados_teste enable trigger travar_confirmado;

-- Conferência: 21 deve começar em 0.967, 25 em 0.826 e 29 em 0.698.
select rato, leituras->'colunas' as leituras, round(valor_calculado::numeric, 2) as inibicao, observacoes
from public.resultados_teste
where projeto_teste_id = '29e27da2-f924-47c6-b4da-273b451d4041'
  and rato in ('21', '25', '29')
order by rato::int;

commit;
