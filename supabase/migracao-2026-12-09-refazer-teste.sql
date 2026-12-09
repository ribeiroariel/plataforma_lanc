-- ============================================================================
-- Migração 2026-12-09 — Refazer teste + controles repetidos na sessão (SOD/CAT)
-- ============================================================================
-- Quando um teste inteiro (ou parte das amostras) dá errado, cria-se uma
-- REFAÇÃO: uma nova designação do mesmo teste, na mesma leva, ligada ao teste
-- original. O original não é tocado (continua encerrado, com os dados como
-- foram registrados — transparência). A refação pode ser do teste inteiro
-- (refacao_ratos = null) ou só de algumas amostras (lista de números de rato).
-- Na exportação para o R, o valor da refação mais recente substitui o do
-- original para as amostras refeitas.
--
-- Idempotente: pode rodar mais de uma vez. Também está no fim do schema.sql.

alter table public.projeto_testes
  add column if not exists refaz_teste_id uuid references public.projeto_testes (id) on delete set null;
alter table public.projeto_testes add column if not exists refacao_numero smallint;
alter table public.projeto_testes add column if not exists refacao_ratos text[];
alter table public.projeto_testes add column if not exists refacao_motivo text;
alter table public.projeto_testes
  add column if not exists refacao_criada_por uuid references public.profiles (id);

create index if not exists projeto_testes_refaz_idx
  on public.projeto_testes (refaz_teste_id) where refaz_teste_id is not null;

-- Cria a refação. Pode refazer: coautor do projeto, responsável ou ajudante do
-- teste original, ou a orientadora. Responsável e ajudantes da refação têm de
-- ser membros do projeto (ou a própria pessoa que está criando).
-- p_ratos vazio/null = teste inteiro. p_copiar_preparo = reaproveita aparelho
-- e recipiente do original. Devolve o id da nova designação.
create or replace function public.refazer_teste(
  p_origem uuid,
  p_ratos text[],
  p_motivo text,
  p_responsavel uuid,
  p_ajudantes uuid[],
  p_copiar_preparo boolean
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  o public.projeto_testes;
  raiz uuid;
  num smallint;
  novo uuid;
  aj uuid;
  ratos text[];
begin
  if auth.uid() is null then
    raise exception 'Você precisa estar logado.';
  end if;

  select * into o from public.projeto_testes where id = p_origem;
  if not found then
    raise exception 'Teste não encontrado.';
  end if;

  if not (
    public.eh_coautor_projeto(o.projeto_id)
    or public.eh_executor_teste(o.id)
    or public.is_orientador()
  ) then
    raise exception 'Só coautores do projeto e quem fez o teste podem refazê-lo.';
  end if;

  if coalesce(length(trim(p_motivo)), 0) < 3 then
    raise exception 'Explique o motivo da refação.';
  end if;

  if p_responsavel is null or not (
    p_responsavel = auth.uid()
    or exists (select 1 from public.projeto_membros m
               where m.projeto_id = o.projeto_id and m.profile_id = p_responsavel)
  ) then
    raise exception 'O responsável precisa ser membro do projeto.';
  end if;

  -- Lista limpa e sem repetição; vazia vira null (= teste inteiro).
  select array_agg(distinct r order by r) into ratos
  from unnest(coalesce(p_ratos, '{}'::text[])) as r
  where trim(r) <> '';

  -- Toda refação aponta para o teste ORIGINAL (refação de refação também).
  raiz := coalesce(o.refaz_teste_id, o.id);
  select coalesce(max(refacao_numero), 0) + 1 into num
  from public.projeto_testes where refaz_teste_id = raiz;

  insert into public.projeto_testes (
    projeto_id, teste_slug, responsavel_id, leva, status,
    aparelho, recipiente,
    refaz_teste_id, refacao_numero, refacao_ratos, refacao_motivo, refacao_criada_por
  ) values (
    o.projeto_id, o.teste_slug, p_responsavel, o.leva, 'pendente',
    case when p_copiar_preparo then o.aparelho end,
    case when p_copiar_preparo then o.recipiente end,
    raiz, num, ratos, trim(p_motivo), auth.uid()
  )
  returning id into novo;

  foreach aj in array coalesce(p_ajudantes, '{}'::uuid[]) loop
    if aj <> p_responsavel and exists (
      select 1 from public.projeto_membros m
      where m.projeto_id = o.projeto_id and m.profile_id = aj
    ) then
      insert into public.projeto_teste_ajudantes (projeto_teste_id, profile_id)
      values (novo, aj)
      on conflict do nothing;
    end if;
  end loop;

  return novo;
end;
$$;

revoke all on function public.refazer_teste(uuid, text[], text, uuid, uuid[], boolean) from public;
grant execute on function public.refazer_teste(uuid, text[], text, uuid, uuid[], boolean) to authenticated;

-- ----------------------------------------------------------------------------
-- Controles repetidos ao longo da sessão (SOD: pirogalol sem amostra; CAT:
-- meio de reação com H2O2 sem amostra). Boa metodologia: ler um controle no
-- início e repetir a cada ~10 amostras. Cada rato é calculado com o controle
-- que estava valendo quando foi registrado (o número do controle fica em
-- resultados_teste.leituras.sessao.controle_n / qc_n).
-- Lista: [{"n": 1, "leituras": {...}, "valor": 0.051, "ok": true, "lido_em": "..."}]
alter table public.projeto_testes
  add column if not exists controles_sessao jsonb not null default '[]'::jsonb;

-- Grava a lista de controles. Pode: responsável, ajudante ou coautor, com o
-- teste aberto. Só é permitido ACRESCENTAR controles ou retirar o último
-- (os anteriores não mudam — transparência).
create or replace function public.salvar_controles_sessao(p_teste uuid, p_controles jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  atual jsonb;
  enc boolean;
  n_atual int;
  n_novo int;
  i int;
begin
  if auth.uid() is null then
    raise exception 'Você precisa estar logado.';
  end if;
  if not (public.eh_executor_teste(p_teste) or public.eh_coautor_do_teste(p_teste)) then
    raise exception 'Só quem faz o teste (ou coautor do projeto) registra controles.';
  end if;
  select controles_sessao, encerrado into atual, enc
  from public.projeto_testes where id = p_teste;
  if not found then
    raise exception 'Teste não encontrado.';
  end if;
  if enc then
    raise exception 'Teste encerrado: os controles não podem mais mudar.';
  end if;
  if jsonb_typeof(p_controles) <> 'array' then
    raise exception 'Lista de controles inválida.';
  end if;

  atual := coalesce(atual, '[]'::jsonb);
  n_atual := jsonb_array_length(atual);
  n_novo := jsonb_array_length(p_controles);
  if n_novo < n_atual - 1 then
    raise exception 'Só dá para retirar o último controle.';
  end if;
  for i in 0 .. least(n_atual, n_novo) - 1 loop
    -- Os controles já gravados ficam iguais (o último pode sair, não mudar).
    if i < n_atual - 1 or (i = n_atual - 1 and n_novo >= n_atual) then
      if atual -> i <> p_controles -> i then
        raise exception 'Controles já gravados não podem ser alterados.';
      end if;
    end if;
  end loop;

  update public.projeto_testes set controles_sessao = p_controles where id = p_teste;
end;
$$;

revoke all on function public.salvar_controles_sessao(uuid, jsonb) from public;
grant execute on function public.salvar_controles_sessao(uuid, jsonb) to authenticated;

-- A cada quantas amostras o controle é repetido: decisão do dono do teste
-- (responsável ou coautor — a policy de update de projeto_testes garante).
alter table public.projeto_testes add column if not exists controle_intervalo smallint;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'projeto_testes_controle_intervalo_check') then
    alter table public.projeto_testes
      add constraint projeto_testes_controle_intervalo_check
      check (controle_intervalo is null or controle_intervalo between 1 and 100);
  end if;
end $$;
