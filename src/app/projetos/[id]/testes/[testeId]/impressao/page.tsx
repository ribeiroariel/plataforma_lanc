import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getUsuarioAtual } from "@/lib/supabase/profile";
import type { GrupoComContagem } from "@/lib/roster";
import { configDoTeste } from "@/lib/tiposTeste";
import {
  FolhaTeste,
  montarFolha,
  nomesDasPessoas,
  SELECT_TESTE_IMPRESSAO,
  type ProjetoTeste,
  type Resultado,
} from "@/components/impressao/FolhaTeste";
import BotaoImprimir from "@/components/impressao/BotaoImprimir";

export default async function PaginaImpressao({
  params,
}: {
  params: Promise<{ id: string; testeId: string }>;
}) {
  const { id: projetoId, testeId } = await params;
  const supabase = await createClient();
  const usuario = await getUsuarioAtual();

  const [{ data: projetoTeste }, { data: projeto }, { data: grupos }, { data: membros }, { data: resultados }] =
    await Promise.all([
      supabase
        .from("projeto_testes")
        .select(SELECT_TESTE_IMPRESSAO)
        .eq("id", testeId)
        .eq("projeto_id", projetoId)
        .maybeSingle()
        .returns<ProjetoTeste>(),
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
      supabase
        .from("projeto_membros")
        .select("profile_id, papel")
        .eq("projeto_id", projetoId),
      supabase
        .from("resultados_teste")
        .select("rato, grupo_id, leituras, valor_calculado, dentro_do_padrao, observacoes")
        .eq("projeto_teste_id", testeId)
        .returns<Resultado[]>(),
    ]);

  if (!projetoTeste) notFound();

  const souResponsavel = projetoTeste.responsavel_id === usuario?.id;
  const souCoautor =
    membros?.some((m) => m.papel === "coautor" && m.profile_id === usuario?.id) ??
    false;
  const souOrientador = usuario?.papel === "orientador";
  if (!souResponsavel && !souCoautor && !souOrientador) notFound();

  const config = configDoTeste(projetoTeste.teste_slug);

  const voltarHref = `/projetos/${projetoId}/testes/${projetoTeste.id}`;

  // A impressão só existe depois de encerrar (dados finais e travados).
  if (!projetoTeste.encerrado || !config) {
    return (
      <main className="mx-auto max-w-2xl px-4 py-16 sm:px-6">
        <p className="text-sm text-ink-soft">
          A tabela para impressão fica disponível depois que o teste é encerrado.
        </p>
        <Link href={voltarHref} className="mt-4 inline-block text-sm text-signal hover:underline">
          ← Voltar ao teste
        </Link>
      </main>
    );
  }

  const nomePessoa = await nomesDasPessoas(supabase, [projetoTeste]);
  const dados = montarFolha({
    projetoTeste,
    projeto: projeto ?? null,
    grupos: grupos ?? [],
    resultados: resultados ?? [],
    nomePessoa,
  });
  if (!dados) notFound();

  return (
    <main className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
      {/* Barra de ações — não sai na impressão */}
      <div
        data-noprint
        className="mb-6 flex items-center justify-between gap-3 border-b border-rule pb-4"
      >
        <Link href={voltarHref} className="text-sm text-ink-soft hover:text-signal">
          ← Voltar ao teste
        </Link>
        <BotaoImprimir />
      </div>

      <FolhaTeste dados={dados} />
    </main>
  );
}
