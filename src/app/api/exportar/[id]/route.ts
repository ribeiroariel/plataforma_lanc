import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import * as XLSX from "xlsx";
import { createClient } from "@/lib/supabase/server";
import { testes as catalogoTestes } from "@/lib/testes";
import { gerarRoster, type GrupoComContagem } from "@/lib/roster";
import { carregarRefacoes } from "@/lib/refacao";

type ProjetoTeste = {
  id: string;
  teste_slug: string;
  leva: number | null;
  branco_reagente: Record<string, string> | null;
};
type Resultado = {
  projeto_teste_id: string;
  rato: string;
  grupo_id: string;
  leituras: Record<string, unknown>;
  valor_calculado: number | null;
};

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: projetoId } = await params;
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ erro: "Não autenticado." }, { status: 401 });
  }

  const { data: perfil } = await supabase
    .from("profiles")
    .select("pode_exportar_dados")
    .eq("id", user.id)
    .single();

  if (!perfil?.pode_exportar_dados) {
    return NextResponse.json({ erro: "Sem permissão." }, { status: 403 });
  }

  const [{ data: projeto }, { data: grupos }, { data: projetoTestes }] =
    await Promise.all([
      supabase
        .from("projetos")
        .select("nome, numero_levas")
        .eq("id", projetoId)
        .maybeSingle(),
      supabase
        .from("projeto_grupos")
        .select("id, nome, numero_ratos, ratos_por_leva")
        .eq("projeto_id", projetoId)
        .order("ordem", { ascending: true, nullsFirst: false })
        .order("created_at", { ascending: true })
        .returns<GrupoComContagem[]>(),
      supabase
        .from("projeto_testes")
        .select("id, teste_slug, leva, branco_reagente")
        .eq("projeto_id", projetoId)
        .returns<ProjetoTeste[]>(),
    ]);

  if (!projeto || !projetoTestes || projetoTestes.length === 0) {
    return NextResponse.json(
      { erro: "Projeto não encontrado ou sem testes designados." },
      { status: 404 }
    );
  }

  const { data: resultados } = await supabase
    .from("resultados_teste")
    .select("projeto_teste_id, rato, grupo_id, leituras, valor_calculado")
    .in(
      "projeto_teste_id",
      projetoTestes.map((t) => t.id)
    )
    .returns<Resultado[]>();

  const nomeGrupo = new Map((grupos ?? []).map((g) => [g.id, g.nome]));
  // Reconstrói o roster para mapear cada rato à sua leva (o resultado
  // guarda o número do rato, e a leva vem da ordem do roster).
  const roster = gerarRoster(grupos ?? [], projeto.numero_levas ?? 1);
  const levaDoRato = new Map(roster.map((r) => [String(r.numero), r.leva]));
  const tituloTeste = (slug: string) =>
    catalogoTestes.find((t) => t.slug === slug)?.titulo ?? slug;

  // Refações (nova rodada de um teste): a aba de cada uma leva "R1", "R2"...
  // e, no R_Tidy, o valor da refação mais recente substitui o do original.
  const refacoes = await carregarRefacoes(
    supabase,
    projetoTestes.map((t) => t.id)
  );
  const nomesUsados = new Set<string>();
  function nomeUnico(base: string) {
    const limpo = base.replace(/[[\]*/\\?:]/g, "").slice(0, 31) || "Teste";
    let nome = limpo;
    for (let i = 2; nomesUsados.has(nome.toLowerCase()); i++) {
      const suf = ` (${i})`;
      nome = limpo.slice(0, 31 - suf.length) + suf;
    }
    nomesUsados.add(nome.toLowerCase());
    return nome;
  }

  const workbook = XLSX.utils.book_new();

  // Uma aba "Dados_Brutos" por teste designado, igual ao formato que o
  // Ariel já usa fora do site (ver Para análise estatísica/*_organizado_*.xlsx).
  for (const pt of projetoTestes) {
    // Branco do reagente da sessão (sem amostra): repetido em toda linha, para
    // a subtração ficar na mão no R (abs_amostra − branco_reagente ...).
    const brAbs = Number(pt.branco_reagente?.abs);
    const colunasBranco: Record<string, number> = Number.isFinite(brAbs)
      ? { branco_reagente: brAbs }
      : {};

    const linhas = (resultados ?? [])
      .filter((r) => r.projeto_teste_id === pt.id)
      .sort((a, b) => Number(a.rato) - Number(b.rato))
      .map((r) => {
        // leituras = { tipo, colunas: {t0, t10, ...}, sessao }. Achata as
        // colunas (as absorbâncias brutas) direto na linha da planilha.
        const colunas = (r.leituras?.colunas ?? {}) as Record<string, unknown>;
        return {
          rato: r.rato,
          grupo: nomeGrupo.get(r.grupo_id) ?? "",
          leva: levaDoRato.get(r.rato) ?? "",
          ...colunas,
          ...colunasBranco,
          valor_calculado: r.valor_calculado,
        };
      });

    if (linhas.length === 0) continue;

    const rf = refacoes.get(pt.id);
    const sufixo = (pt.leva ? ` L${pt.leva}` : "") + (rf ? ` R${rf.numero}` : "");
    const nomeAba = nomeUnico(tituloTeste(pt.teste_slug).slice(0, 31 - sufixo.length) + sufixo);
    const planilha = XLSX.utils.json_to_sheet(linhas);
    XLSX.utils.book_append_sheet(workbook, planilha, nomeAba);
  }

  // Aba "R_Tidy": formato longo (rato, grupo, teste, valor) — pronto pra
  // ler no R, juntando todos os testes do projeto numa tabela só.
  // Amostra refeita: fica só o valor da rodada mais recente (coluna
  // "rodada": 0 = teste original, 1 = refação 1, ...).
  const escolhido = new Map<string, { r: Resultado; rodada: number }>();
  for (const r of resultados ?? []) {
    if (r.valor_calculado === null) continue;
    const rf = refacoes.get(r.projeto_teste_id);
    const raiz = rf?.refazTesteId ?? r.projeto_teste_id;
    const rodada = rf?.numero ?? 0;
    const k = `${raiz}|${r.rato}`;
    const atual = escolhido.get(k);
    if (!atual || rodada > atual.rodada) escolhido.set(k, { r, rodada });
  }
  const linhasTidy = Array.from(escolhido.values())
    .map(({ r, rodada }) => {
      const teste = projetoTestes.find((t) => t.id === r.projeto_teste_id);
      return {
        rato: r.rato,
        grupo: nomeGrupo.get(r.grupo_id) ?? "",
        leva: levaDoRato.get(r.rato) ?? "",
        teste: teste ? tituloTeste(teste.teste_slug) : "",
        valor: r.valor_calculado,
        rodada,
      };
    })
    .sort((a, b) => Number(a.rato) - Number(b.rato));

  const planilhaTidy = XLSX.utils.json_to_sheet(linhasTidy);
  XLSX.utils.book_append_sheet(workbook, planilhaTidy, "R_Tidy");

  // Aba "Repeticoes": amostras lidas de novo (duplicatas). A leitura original
  // continua nas abas acima; aqui ficam as repetições, numeradas (2, 3, ...),
  // com o motivo — a decisão de qual usar é feita na análise.
  const { data: repeticoes } = await supabase
    .from("resultados_teste_repeticoes")
    .select("projeto_teste_id, rato, grupo_id, numero, leituras, valor_calculado, motivo")
    .in(
      "projeto_teste_id",
      projetoTestes.map((t) => t.id)
    );
  const linhasRep = (repeticoes ?? [])
    .map((r) => {
      const teste = projetoTestes.find((t) => t.id === r.projeto_teste_id);
      const colunas = ((r.leituras as Record<string, unknown> | null)?.colunas ?? {}) as Record<
        string,
        unknown
      >;
      return {
        rato: r.rato as string,
        grupo: nomeGrupo.get(r.grupo_id as string) ?? "",
        leva: levaDoRato.get(r.rato as string) ?? "",
        teste: teste ? tituloTeste(teste.teste_slug) : "",
        repeticao: r.numero as number,
        ...colunas,
        valor_calculado: r.valor_calculado as number | null,
        motivo: (r.motivo as string | null) ?? "",
      };
    })
    .sort((a, b) => a.teste.localeCompare(b.teste) || Number(a.rato) - Number(b.rato) || a.repeticao - b.repeticao);
  if (linhasRep.length > 0) {
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(linhasRep), "Repeticoes");
  }

  const buffer = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });

  const nomeArquivo = `${projeto.nome.replace(/[^a-zA-Z0-9-_]+/g, "_")}.xlsx`;

  return new NextResponse(buffer, {
    headers: {
      "Content-Type":
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${nomeArquivo}"`,
    },
  });
}
