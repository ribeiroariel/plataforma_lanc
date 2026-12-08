-- Migração avulsa (2026-12-08) — o mesmo bloco já está no fim de schema.sql,
-- isolado aqui para rodar sozinho no SQL Editor do Supabase. Idempotente.
--
--  1) Registro de resultado: além do responsável, ajudantes e coautores do
--     projeto também podem registrar (antes só o responsável).
--  2) Repetição (duplicata) de amostra: tabela resultados_teste_repeticoes.
--  3) "Meus testes": quem faz o teste comigo + trocas de teste entre pessoas.

-- ── 1) Quem registra resultado ───────────────────────────────────────────────
drop policy if exists "Responsável registra resultado" on public.resultados_teste;
drop policy if exists "Executor ou coautor registra resultado" on public.resultados_teste;
create policy "Executor ou coautor registra resultado"
  on public.resultados_teste
  for insert
  with check (
    registrado_por = auth.uid()
    and (
      public.eh_executor_teste(projeto_teste_id)
      or public.eh_coautor_do_teste(projeto_teste_id)
    )
  );

drop policy if exists "Responsável atualiza o próprio resultado" on public.resultados_teste;
drop policy if exists "Executor ou coautor atualiza resultado" on public.resultados_teste;
create policy "Executor ou coautor atualiza resultado"
  on public.resultados_teste
  for update
  using (
    public.eh_executor_teste(projeto_teste_id)
    or public.eh_coautor_do_teste(projeto_teste_id)
  )
  with check (
    public.eh_executor_teste(projeto_teste_id)
    or public.eh_coautor_do_teste(projeto_teste_id)
  );

-- ── 2) Repetições (duplicatas) de amostra ────────────────────────────────────
-- Quando a leitura de um rato dá muito errado, a amostra é lida de novo. A
-- leitura original continua em resultados_teste (é o valor principal, usado
-- por padrão na análise) e cada repetição fica aqui, numerada (2, 3, ...),
-- com o motivo. Gravada de uma vez e imutável (sem update/delete pelo site).
create table if not exists public.resultados_teste_repeticoes (
  id uuid primary key default gen_random_uuid(),
  projeto_teste_id uuid not null references public.projeto_testes (id) on delete cascade,
  rato text not null,
  grupo_id uuid not null references public.projeto_grupos (id),
  numero smallint not null check (numero >= 2),
  leituras jsonb not null default '{}'::jsonb,
  valor_calculado numeric,
  motivo text,
  registrado_por uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  unique (projeto_teste_id, rato, numero)
);

alter table public.resultados_teste_repeticoes enable row level security;
alter table public.resultados_teste_repeticoes force row level security;

drop policy if exists "Quem vê o resultado vê as repetições" on public.resultados_teste_repeticoes;
create policy "Quem vê o resultado vê as repetições"
  on public.resultados_teste_repeticoes
  for select
  using (
    public.eh_executor_teste(projeto_teste_id)
    or public.eh_coautor_do_teste(projeto_teste_id)
    or public.is_orientador()
    or public.pode_exportar_dados()
  );

drop policy if exists "Executor ou coautor registra repetição" on public.resultados_teste_repeticoes;
create policy "Executor ou coautor registra repetição"
  on public.resultados_teste_repeticoes
  for insert
  with check (
    registrado_por = auth.uid()
    and (
      public.eh_executor_teste(projeto_teste_id)
      or public.eh_coautor_do_teste(projeto_teste_id)
    )
  );

drop trigger if exists bloquear_encerrado_repeticoes on public.resultados_teste_repeticoes;
create trigger bloquear_encerrado_repeticoes
  before insert or update on public.resultados_teste_repeticoes
  for each row execute function public.bloquear_se_teste_encerrado();

-- ── 3) Quem faz o teste comigo ───────────────────────────────────────────────
-- Para cada teste em que o usuário é responsável ou ajudante, lista as OUTRAS
-- pessoas que executam o mesmo teste. Security definer porque o RLS de
-- projeto_teste_ajudantes só deixa o ajudante ver a própria linha.
create or replace function public.colegas_dos_meus_testes()
returns table (projeto_teste_id uuid, profile_id uuid, nome text, papel text)
language sql
security definer
set search_path = public
stable
as $$
  with meus as (
    select pt.id from public.projeto_testes pt where pt.responsavel_id = auth.uid()
    union
    select a.projeto_teste_id from public.projeto_teste_ajudantes a where a.profile_id = auth.uid()
  )
  select pt.id, p.id, p.nome, 'responsavel'::text
  from public.projeto_testes pt
  join meus m on m.id = pt.id
  join public.profiles p on p.id = pt.responsavel_id
  where pt.responsavel_id <> auth.uid()
  union all
  select a.projeto_teste_id, p.id, p.nome, 'ajudante'::text
  from public.projeto_teste_ajudantes a
  join meus m on m.id = a.projeto_teste_id
  join public.profiles p on p.id = a.profile_id
  where a.profile_id <> auth.uid();
$$;

grant execute on function public.colegas_dos_meus_testes() to authenticated;

-- ── 3b) Trocas de teste ──────────────────────────────────────────────────────
-- Quem executa um teste (responsável ou ajudante) pede para trocar com outro
-- membro do mesmo projeto: ou troca pelo teste da outra pessoa, ou só passa o
-- teste para ela (projeto_teste_destino = null). Ao aceitar, cada um assume o
-- lugar do outro (responsável vira responsável, ajudante vira ajudante).
-- Tudo passa pelas funções abaixo; a tabela em si só é lida.
create table if not exists public.trocas_teste (
  id uuid primary key default gen_random_uuid(),
  projeto_teste_origem uuid not null references public.projeto_testes (id) on delete cascade,
  projeto_teste_destino uuid references public.projeto_testes (id) on delete cascade,
  solicitante_id uuid not null references public.profiles (id) on delete cascade,
  destinatario_id uuid not null references public.profiles (id) on delete cascade,
  mensagem text,
  status text not null default 'pendente'
    check (status in ('pendente', 'aceita', 'recusada', 'cancelada')),
  created_at timestamptz not null default now(),
  respondida_em timestamptz
);

alter table public.trocas_teste enable row level security;
alter table public.trocas_teste force row level security;

drop policy if exists "Envolvidos veem a troca" on public.trocas_teste;
create policy "Envolvidos veem a troca"
  on public.trocas_teste
  for select
  using (
    solicitante_id = auth.uid()
    or destinatario_id = auth.uid()
    or public.is_orientador()
  );

-- Posição de uma pessoa num teste: 'responsavel', 'ajudante' ou null.
create or replace function public.posicao_no_teste(p_projeto_teste_id uuid, p_profile_id uuid)
returns text
language sql
security definer
set search_path = public
stable
as $$
  select case
    when exists (select 1 from public.projeto_testes
                 where id = p_projeto_teste_id and responsavel_id = p_profile_id)
      then 'responsavel'
    when exists (select 1 from public.projeto_teste_ajudantes
                 where projeto_teste_id = p_projeto_teste_id and profile_id = p_profile_id)
      then 'ajudante'
    else null
  end;
$$;

-- Opções de troca para um teste meu: cada outro membro do projeto, com os
-- testes abertos que ele executa no mesmo projeto (uma linha com teste nulo
-- quando ele não tem nenhum — aí só dá para "passar" o teste).
create or replace function public.opcoes_troca(p_projeto_teste_id uuid)
returns table (
  profile_id uuid,
  nome text,
  projeto_teste_id uuid,
  teste_slug text,
  leva integer,
  papel text
)
language plpgsql
security definer
set search_path = public
stable
as $$
declare
  v_projeto uuid;
begin
  if public.posicao_no_teste(p_projeto_teste_id, auth.uid()) is null then
    raise exception 'Você não executa este teste.';
  end if;
  select pt.projeto_id into v_projeto from public.projeto_testes pt where pt.id = p_projeto_teste_id;

  return query
  with membros as (
    select pm.profile_id, p.nome
    from public.projeto_membros pm
    join public.profiles p on p.id = pm.profile_id
    where pm.projeto_id = v_projeto
      and pm.profile_id <> auth.uid()
      and public.posicao_no_teste(p_projeto_teste_id, pm.profile_id) is null
  ),
  testes as (
    select m.profile_id, pt.id, pt.teste_slug, pt.leva,
           public.posicao_no_teste(pt.id, m.profile_id) as papel
    from membros m
    join public.projeto_testes pt on pt.projeto_id = v_projeto
    where pt.id <> p_projeto_teste_id
      and not pt.encerrado
      and public.posicao_no_teste(pt.id, m.profile_id) is not null
      and public.posicao_no_teste(pt.id, auth.uid()) is null
  )
  select m.profile_id, m.nome, t.id, t.teste_slug, t.leva, t.papel
  from membros m
  left join testes t on t.profile_id = m.profile_id
  order by m.nome, t.teste_slug, t.leva;
end;
$$;

create or replace function public.solicitar_troca(
  p_origem uuid,
  p_destinatario uuid,
  p_destino uuid,
  p_mensagem text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_projeto uuid;
  v_id uuid;
begin
  if public.posicao_no_teste(p_origem, auth.uid()) is null then
    raise exception 'Você não executa este teste.';
  end if;
  select projeto_id into v_projeto from public.projeto_testes
  where id = p_origem and not encerrado;
  if v_projeto is null then
    raise exception 'Teste encerrado ou inexistente.';
  end if;
  if not exists (select 1 from public.projeto_membros
                 where projeto_id = v_projeto and profile_id = p_destinatario) then
    raise exception 'A pessoa precisa ser membro do mesmo projeto.';
  end if;
  if public.posicao_no_teste(p_origem, p_destinatario) is not null then
    raise exception 'Essa pessoa já faz este teste.';
  end if;
  if p_destino is not null then
    if not exists (select 1 from public.projeto_testes
                   where id = p_destino and projeto_id = v_projeto and not encerrado) then
      raise exception 'O teste escolhido não está aberto neste projeto.';
    end if;
    if public.posicao_no_teste(p_destino, p_destinatario) is null then
      raise exception 'Essa pessoa não executa o teste escolhido.';
    end if;
    if public.posicao_no_teste(p_destino, auth.uid()) is not null then
      raise exception 'Você já faz o teste escolhido.';
    end if;
  end if;
  if exists (select 1 from public.trocas_teste
             where projeto_teste_origem = p_origem and solicitante_id = auth.uid()
               and status = 'pendente') then
    raise exception 'Já existe um pedido de troca pendente para este teste.';
  end if;

  insert into public.trocas_teste
    (projeto_teste_origem, projeto_teste_destino, solicitante_id, destinatario_id, mensagem)
  values (p_origem, p_destino, auth.uid(), p_destinatario, nullif(trim(p_mensagem), ''))
  returning id into v_id;
  return v_id;
end;
$$;

-- Move uma pessoa da posição dela num teste para outra pessoa.
create or replace function public.passar_posicao_teste(
  p_projeto_teste_id uuid,
  p_de uuid,
  p_para uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pos text := public.posicao_no_teste(p_projeto_teste_id, p_de);
begin
  if v_pos is null then
    raise exception 'A pessoa não executa mais esse teste — o pedido ficou desatualizado.';
  end if;
  if public.posicao_no_teste(p_projeto_teste_id, p_para) is not null then
    raise exception 'A outra pessoa já faz esse teste.';
  end if;
  if v_pos = 'responsavel' then
    update public.projeto_testes set responsavel_id = p_para where id = p_projeto_teste_id;
  else
    update public.projeto_teste_ajudantes set profile_id = p_para
    where projeto_teste_id = p_projeto_teste_id and profile_id = p_de;
  end if;
end;
$$;

revoke execute on function public.passar_posicao_teste(uuid, uuid, uuid) from public, anon, authenticated;

create or replace function public.responder_troca(p_troca uuid, p_aceitar boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  t public.trocas_teste;
begin
  select * into t from public.trocas_teste where id = p_troca for update;
  if t.id is null or t.status <> 'pendente' then
    raise exception 'Pedido não encontrado ou já respondido.';
  end if;
  if t.destinatario_id <> auth.uid() then
    raise exception 'Só quem recebeu o pedido pode responder.';
  end if;

  if p_aceitar then
    if exists (select 1 from public.projeto_testes
               where id in (t.projeto_teste_origem, t.projeto_teste_destino) and encerrado) then
      raise exception 'Um dos testes já foi encerrado.';
    end if;
    perform public.passar_posicao_teste(t.projeto_teste_origem, t.solicitante_id, t.destinatario_id);
    if t.projeto_teste_destino is not null then
      perform public.passar_posicao_teste(t.projeto_teste_destino, t.destinatario_id, t.solicitante_id);
    end if;
  end if;

  update public.trocas_teste
  set status = case when p_aceitar then 'aceita' else 'recusada' end,
      respondida_em = now()
  where id = p_troca;
end;
$$;

create or replace function public.cancelar_troca(p_troca uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.trocas_teste
  set status = 'cancelada', respondida_em = now()
  where id = p_troca and solicitante_id = auth.uid() and status = 'pendente';
  if not found then
    raise exception 'Pedido não encontrado ou já respondido.';
  end if;
end;
$$;

-- Pedidos de troca em que o usuário está envolvido, já com nomes e testes
-- (o destinatário não teria RLS para ler o teste de origem).
create or replace function public.minhas_trocas()
returns table (
  id uuid,
  status text,
  mensagem text,
  created_at timestamptz,
  respondida_em timestamptz,
  enviada boolean,
  outra_pessoa text,
  projeto_nome text,
  origem_slug text,
  origem_leva integer,
  destino_slug text,
  destino_leva integer
)
language sql
security definer
set search_path = public
stable
as $$
  select t.id, t.status, t.mensagem, t.created_at, t.respondida_em,
         t.solicitante_id = auth.uid(),
         case when t.solicitante_id = auth.uid() then pd.nome else ps.nome end,
         pr.nome,
         o.teste_slug, o.leva, d.teste_slug, d.leva
  from public.trocas_teste t
  join public.projeto_testes o on o.id = t.projeto_teste_origem
  left join public.projeto_testes d on d.id = t.projeto_teste_destino
  join public.projetos pr on pr.id = o.projeto_id
  join public.profiles ps on ps.id = t.solicitante_id
  join public.profiles pd on pd.id = t.destinatario_id
  where t.solicitante_id = auth.uid() or t.destinatario_id = auth.uid()
  order by (t.status = 'pendente') desc, t.created_at desc
  limit 50;
$$;

grant execute on function public.opcoes_troca(uuid) to authenticated;
grant execute on function public.solicitar_troca(uuid, uuid, uuid, text) to authenticated;
grant execute on function public.responder_troca(uuid, boolean) to authenticated;
grant execute on function public.cancelar_troca(uuid) to authenticated;
grant execute on function public.minhas_trocas() to authenticated;
