import Link from "next/link";
import { redirect } from "next/navigation";
import { getUsuarioAtual } from "@/lib/supabase/profile";
import { carregarMeusTestes, type MeuTeste } from "@/lib/meusTestes";
import { PageHeader } from "@/components/ui/PageHeader";
import { EmptyState } from "@/components/ui/EmptyState";
import { Abas } from "@/components/ui/Abas";
import { CartaoTeste } from "@/components/testes/CartaoTeste";
import { createClient } from "@/lib/supabase/server";
import TrocasTeste, { type TrocaLinha } from "./TrocasTeste";

function Grade({ itens, vazio }: { itens: MeuTeste[]; vazio: string }) {
  if (itens.length === 0) {
    return <EmptyState className="mt-6" titulo={vazio} />;
  }
  // Agrupa por projeto: o bolsista costuma pensar "o que falta no TCC X".
  const porProjeto = new Map<string, MeuTeste[]>();
  for (const t of itens) {
    const lista = porProjeto.get(t.projetoId) ?? [];
    lista.push(t);
    porProjeto.set(t.projetoId, lista);
  }
  return (
    <div className="mt-6 flex flex-col gap-8">
      {Array.from(porProjeto.entries()).map(([projetoId, lista]) => (
        <section key={projetoId}>
          <div className="mb-3 flex items-baseline justify-between gap-3">
            <h2 className="font-display text-lg text-ink">{lista[0].projetoNome}</h2>
            <Link
              href={`/projetos/${projetoId}?aba=testes`}
              className="shrink-0 text-xs text-absorbance hover:underline"
            >
              Abrir projeto
            </Link>
          </div>
          {/* Dentro do projeto, separados por leva. */}
          <div className="flex flex-col gap-4">
            {Array.from(new Set(lista.map((t) => t.leva ?? null)))
              .sort((x, y) => (x ?? 999) - (y ?? 999))
              .map((l) => (
                <div key={String(l)}>
                  <p className="mb-1.5 text-xs font-medium text-ink-soft">
                    {l !== null ? `Leva ${l}` : "Sem leva definida"}
                  </p>
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {lista
                      .filter((t) => (t.leva ?? null) === l)
                      .map((t) => (
                        <CartaoTeste key={t.id} t={t} />
                      ))}
                  </div>
                </div>
              ))}
          </div>
        </section>
      ))}
    </div>
  );
}

export default async function MeusTestes({
  searchParams,
}: {
  searchParams: Promise<{ aba?: string }>;
}) {
  const usuario = await getUsuarioAtual();
  if (!usuario) redirect("/login");
  const { aba } = await searchParams;

  const supabase = await createClient();
  const [itens, { data: trocasRaw }] = await Promise.all([
    carregarMeusTestes(usuario.id),
    supabase.rpc("minhas_trocas"),
  ]);
  const trocas = (trocasRaw ?? []) as TrocaLinha[];
  const abertos = itens.filter((t) => !t.encerrado && t.status !== "concluido");
  const concluidos = itens.filter((t) => t.encerrado || t.status === "concluido");
  const recebidas = (trocas ?? []).filter((t) => !t.enviada && t.status === "pendente").length;

  return (
    <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
      <PageHeader
        eyebrow="Bancada"
        titulo="Meus testes"
        descricao="Testes designados a você (como responsável ou ajudante), de todos os projetos, com quem faz cada um com você e quantos ratos já foram confirmados. Na aba Trocas, dá para trocar um teste com outra pessoa do projeto."
      />

      {itens.length === 0 ? (
        <EmptyState
          className="mt-8"
          titulo="Nenhum teste designado a você por enquanto"
          descricao="Quando um coautor designar um ensaio a você, ele aparece aqui — pendente ou concluído."
        />
      ) : (
        <Abas
          className="mt-6"
          inicial={aba ?? (recebidas > 0 ? "trocas" : abertos.length > 0 ? "abertos" : "concluidos")}
          abas={[
            {
              id: "abertos",
              rotulo: "Em aberto",
              indicador: abertos.length,
              conteudo: <Grade itens={abertos} vazio="Nenhum teste em aberto — tudo em dia." />,
            },
            {
              id: "concluidos",
              rotulo: "Concluídos",
              indicador: concluidos.length,
              conteudo: <Grade itens={concluidos} vazio="Nenhum teste concluído ainda." />,
            },
            {
              id: "trocas",
              rotulo: "Trocas",
              indicador: recebidas > 0 ? recebidas : undefined,
              conteudo: (
                <TrocasTeste
                  meusTestes={abertos
                    .filter((t) => !t.encerrado)
                    .map((t) => ({
                      id: t.id,
                      rotulo: `${t.titulo} — ${t.tecido}${t.leva ? ` · Leva ${t.leva}` : ""}`,
                      projetoNome: t.projetoNome,
                    }))}
                  trocas={trocas ?? []}
                />
              ),
            },
            {
              id: "todos",
              rotulo: "Todos",
              indicador: itens.length,
              conteudo: <Grade itens={itens} vazio="Nenhum teste." />,
            },
          ]}
        />
      )}
    </main>
  );
}
