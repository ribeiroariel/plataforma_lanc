import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getUsuarioAtual } from "@/lib/supabase/profile";
import type { GrupoComContagem } from "@/lib/roster";
import { testes as catalogoTestes, nomeTecido, tituloSemTecido } from "@/lib/testes";
import {
  FolhaTeste,
  montarFolha,
  nomesDasPessoas,
  SELECT_TESTE_IMPRESSAO,
  type DadosFolha,
  type ProjetoTeste,
  type Resultado,
} from "@/components/impressao/FolhaTeste";
import BotaoImprimir from "@/components/impressao/BotaoImprimir";

// PDF único do projeto: todas as folhas dos testes encerrados de uma leva
// (?leva=2) ou do projeto inteiro (sem ?leva), uma por página. Cada pessoa vê
// os testes que poderia imprimir um a um: coautor/orientadora todos, o
// responsável só os seus.
export default async function ImpressaoProjeto({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ leva?: string }>;
}) {
  const { id: projetoId } = await params;
  const { leva: levaParam } = await searchParams;
  const leva = levaParam && /^\d+$/.test(levaParam) ? Number(levaParam) : null;

  const supabase = await createClient();
  const usuario = await getUsuarioAtual();
  if (!usuario) notFound();

  let consultaTestes = supabase
    .from("projeto_testes")
    .select(SELECT_TESTE_IMPRESSAO)
    .eq("projeto_id", projetoId)
    .order("leva", { ascending: true, nullsFirst: false })
    .order("created_at", { ascending: true });
  if (leva !== null) consultaTestes = consultaTestes.eq("leva", leva);

  const [{ data: projeto }, { data: grupos }, { data: membros }, { data: testesRaw }] =
    await Promise.all([
      supabase
        .from("projetos")
        .select("nome, numero_levas, especie, linhagem")
        .eq("id", projetoId)
        .maybeSingle(),
      supabase
        .from("projeto_grupos")
        .select("id, nome, numero_ratos, ratos_por_leva")
        .eq("projeto_id", projetoId)
        .order("created_at", { ascending: true })
        .returns<GrupoComContagem[]>(),
      supabase.from("projeto_membros").select("profile_id, papel").eq("projeto_id", projetoId),
      consultaTestes.returns<ProjetoTeste[]>(),
    ]);
  if (!projeto) notFound();

  const souCoautor =
    membros?.some((m) => m.papel === "coautor" && m.profile_id === usuario.id) ?? false;
  const veTudo = souCoautor || usuario.papel === "orientador";
  const meus = (testesRaw ?? []).filter((t) => veTudo || t.responsavel_id === usuario.id);
  if (meus.length === 0 && !veTudo) notFound();

  // Ordem: leva → tecido → ensaio (fica igual ao caderno, tecido por tecido).
  const chaveOrdem = (t: ProjetoTeste) => {
    const cat = catalogoTestes.find((c) => c.slug === t.teste_slug);
    return `${String(t.leva ?? 99).padStart(2, "0")}|${cat?.tecido ?? ""}|${cat?.titulo ?? t.teste_slug}`;
  };
  const ordenados = [...meus].sort((a, b) => chaveOrdem(a).localeCompare(chaveOrdem(b)));
  const encerrados = ordenados.filter((t) => t.encerrado);
  const abertos = ordenados.filter((t) => !t.encerrado);

  const { data: resultados } = encerrados.length
    ? await supabase
        .from("resultados_teste")
        .select("projeto_teste_id, rato, grupo_id, leituras, valor_calculado, dentro_do_padrao, observacoes")
        .in(
          "projeto_teste_id",
          encerrados.map((t) => t.id)
        )
        .returns<(Resultado & { projeto_teste_id: string })[]>()
    : { data: [] as (Resultado & { projeto_teste_id: string })[] };

  const nomePessoa = await nomesDasPessoas(supabase, encerrados);
  const folhas = encerrados
    .map((t) =>
      montarFolha({
        projetoTeste: t,
        projeto,
        grupos: grupos ?? [],
        resultados: (resultados ?? []).filter((r) => r.projeto_teste_id === t.id),
        nomePessoa,
      })
    )
    .filter((d): d is DadosFolha => d !== null);

  const titulo = leva !== null ? `Leva ${leva}` : "Todas as levas";
  const nomeTeste = (t: ProjetoTeste) => {
    const cat = catalogoTestes.find((c) => c.slug === t.teste_slug);
    return cat ? `${tituloSemTecido(cat.titulo, cat.tecido)} — ${nomeTecido(cat.tecido)}` : t.teste_slug;
  };

  return (
    <main className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
      <div
        data-noprint
        className="mb-6 flex flex-wrap items-center justify-between gap-3 border-b border-rule pb-4"
      >
        <Link href={`/projetos/${projetoId}?aba=testes`} className="text-sm text-ink-soft hover:text-signal">
          ← Voltar ao projeto
        </Link>
        <div className="flex items-center gap-3">
          <span className="text-sm text-ink-soft">
            {titulo} · {folhas.length} teste(s) encerrado(s)
          </span>
          {folhas.length > 0 && <BotaoImprimir />}
        </div>
      </div>

      {abertos.length > 0 && (
        <div data-noprint className="mb-6 rounded border border-reagent/40 bg-reagent/5 p-3 text-sm text-ink">
          <p className="font-medium">Fora do PDF (ainda não encerrados):</p>
          <ul className="mt-1 list-disc pl-5 text-ink-soft">
            {abertos.map((t) => (
              <li key={t.id}>
                {nomeTeste(t)}
                {t.leva ? ` · Leva ${t.leva}` : ""}
              </li>
            ))}
          </ul>
        </div>
      )}

      {folhas.length === 0 ? (
        <p className="text-sm text-ink-soft">Nenhum teste encerrado {leva !== null ? "nesta leva" : "neste projeto"} ainda.</p>
      ) : (
        folhas.map((d, i) => <FolhaTeste key={d.projetoTeste.id} dados={d} quebraAntes={i > 0} />)
      )}
    </main>
  );
}
