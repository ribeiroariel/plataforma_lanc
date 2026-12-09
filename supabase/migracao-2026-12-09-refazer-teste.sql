-- ============================================================================
-- Migração 2026-12-09 — Refazer teste (nova rodada de um teste já feito)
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
