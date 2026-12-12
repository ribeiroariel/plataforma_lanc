"use client";

import { CampoAmostras, useAmostrasDoDia } from "./AmostrasDoDia";
import { ComponentesReceita } from "@/components/ComponentesReceita";
import { useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { marcarPasso, salvarLavagens } from "@/lib/actions/resultados";
import {
  procedimentoDoSlug,
  temLavagens,
  LAVAGENS_MAX,
  LAVAGENS_MIN,
  LAVAGENS_PADRAO,
} from "@/lib/procedimentos";
import { ensaioDiaDoSlug, escalarEnsaioDia } from "@/lib/reagentesDia";

export type EstadoPasso = {
  feito: boolean;
  porNome: string | null;
  em: string | null;
};

function fmtQuando(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function fmtQtd(v: number): string {
  if (!Number.isFinite(v)) return "—";
  return v.toLocaleString("pt-BR", { maximumFractionDigits: 5 });
}

function fmtVol(ul: number): string {
  if (!Number.isFinite(ul)) return "—";
  if (ul >= 1000) {
    return `${(ul / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 2 })} mL`;
  }
  return `${ul.toLocaleString("pt-BR", { maximumFractionDigits: 0 })} µL`;
}

// Receita de um reagente preparado no dia, escalada para n amostras — mostrada
// dentro do passo de preparo, para preparar sem sair da aba. Quando o reagente é
// usado na amostra E no branco de cada amostra (dobra), prepara-se para 2n tubos.
function ReceitaReagente({
  slug,
  nome,
  n,
  dobra,
  fator = 1,
}: {
  slug: string;
  nome: string;
  n: number;
  dobra?: boolean;
  /** Multiplica a receita (ex.: solução de lavagem com 4 lavagens em vez de 3). */
  fator?: number;
}) {
  const nTubos = dobra ? n * 2 : n;
  const reagente = useMemo(() => {
    const ensaio = ensaioDiaDoSlug(slug);
    if (!ensaio || !Number.isFinite(nTubos)) return null;
    const r = escalarEnsaioDia(ensaio, nTubos).find((x) => x.nome === nome) ?? null;
    if (!r || fator === 1) return r;
    return {
      ...r,
      componentesEscalados: r.componentesEscalados?.map((c) => ({ ...c, quantidade: c.quantidade * fator })),
      necessarioUl: r.necessarioUl != null ? r.necessarioUl * fator : r.necessarioUl,
    };
  }, [slug, nome, nTubos, fator]);

  if (!reagente) return null;

  return (
    <div className="mt-2 rounded border border-reagent/30 bg-reagent/[0.04] p-2">
      <p className="mb-1 text-xs text-reagent font-medium">
        Preparar para {nTubos} tubo(s)
        {dobra ? ` (${n} amostras + ${n} brancos)` : " (1 por amostra)"}
        {reagente.tipo === "escala" ? " (+10%)" : ""}
      </p>
      {reagente.tipo === "escala" && reagente.componentesEscalados && (
        <ComponentesReceita componentes={reagente.componentesEscalados} fmtQtd={fmtQtd} compacta />
      )}
      {reagente.tipo === "loteMinimo" && (
        <>
          {reagente.componentesMinimo && (
            <ComponentesReceita componentes={reagente.componentesMinimo} fmtQtd={fmtQtd} compacta />
          )}
          {reagente.solvente && (
            <p className="mt-1 text-xs text-ink-soft">Solvente: {reagente.solvente}</p>
          )}
          {reagente.necessarioUl != null && (
            <p className="mt-1 text-xs text-ink-soft">
              Necessário p/ {nTubos} tubo(s): {fmtVol(reagente.necessarioUl)} —
              prepare ao menos a receita mínima (não escala pra baixo).
            </p>
          )}
        </>
      )}
      {reagente.obs && (
        <p className="mt-1 text-xs leading-relaxed text-ink-soft">{reagente.obs}</p>
      )}
    </div>
  );
}

export default function ChecklistProcedimento({
  projetoId,
  projetoTesteId,
  slug,
  estado,
  podeMarcar,
  lavagens = null,
  podeDefinirLavagens = false,
}: {
  projetoId: string;
  projetoTesteId: string;
  slug: string;
  estado: Record<string, EstadoPasso>;
  podeMarcar: boolean;
  /** Carboniladas: nº de lavagens escolhido (null = padrão). */
  lavagens?: number | null;
  podeDefinirLavagens?: boolean;
}) {
  const router = useRouter();
  const [pend, iniciar] = useTransition();
  const [erro, setErro] = useState<string | null>(null);
  // Marcação otimista: o passo risca na hora; a gravação vai em segundo plano
  // e só desfaz se o servidor recusar. A página recarrega (cabeçalho/abas) uma
  // vez só, depois que a pessoa para de clicar.
  const [marcados, setMarcados] = useState<Record<string, boolean>>({});
  const timerRefresh = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { n } = useAmostrasDoDia();

  const [nLav, setNLav] = useState(lavagens ?? LAVAGENS_PADRAO);
  const [erroLav, setErroLav] = useState<string | null>(null);
  const comLavagens = temLavagens(slug);
  function mudarLavagens(novo: number) {
    const anterior = nLav;
    setNLav(novo);
    setErroLav(null);
    iniciar(async () => {
      const r = await salvarLavagens({ projetoId, projetoTesteId, lavagens: novo });
      if ("erro" in r) {
        setNLav(anterior);
        setErroLav(r.erro);
      } else router.refresh();
    });
  }
  const passos = procedimentoDoSlug(slug, { lavagens: nLav });
  if (!passos) {
    return (
      <div className="mt-6 rounded border border-rule bg-paper-raised p-4 text-sm text-ink-soft">
        <p className="mb-1 text-xs font-medium">
          Procedimento
        </p>
        <p>
          O passo a passo deste ensaio ainda não foi catalogado. Use o protocolo
          em{" "}
          <Link href={`/testes/${slug}`} className="text-absorbance hover:text-ink">
            /testes/{slug}
          </Link>
          .
        </p>
      </div>
    );
  }

  const temReceita = passos.some((p) => p.reagenteDia);
  const feitoDe = (id: string) => marcados[id] ?? estado[id]?.feito ?? false;
  const feitos = passos.filter((p) => feitoDe(p.id)).length;
  const nomeLavagem = passos.find((p) => p.id === "carbonil-prep-lavagem")?.reagenteDia;

  function alternar(passoId: string, feito: boolean) {
    if (!podeMarcar) return;
    setErro(null);
    setMarcados((p) => ({ ...p, [passoId]: feito }));
    void (async () => {
      let res: Awaited<ReturnType<typeof marcarPasso>>;
      try {
        res = await marcarPasso({ projetoId, projetoTesteId, passoId, feito });
      } catch {
        res = { erro: "Sem conexão — o passo não foi salvo. Tente de novo." };
      }
      if ("erro" in res) {
        setMarcados((p) => ({ ...p, [passoId]: !feito }));
        setErro(res.erro);
        return;
      }
      if (timerRefresh.current) clearTimeout(timerRefresh.current);
      timerRefresh.current = setTimeout(() => iniciar(() => router.refresh()), 1200);
    })();
  }

  return (
    <div className="mt-6 rounded border border-rule bg-paper-raised p-4">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-xs text-absorbance font-medium">
          Procedimento — passo a passo
        </p>
        <span className="font-mono text-xs text-ink-soft">
          {feitos}/{passos.length}
        </span>
      </div>

      {temReceita && (
        <div className="mb-3">
          <CampoAmostras rotulo="Nº de amostras (para as receitas de preparo abaixo)" />
        </div>
      )}

      {comLavagens && (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded border border-dashed border-rule p-2 text-xs text-ink-soft">
          <span>Lavagens com etanol + acetato de etila:</span>
          {podeDefinirLavagens ? (
            <div className="flex gap-1" role="radiogroup" aria-label="Número de lavagens">
              {Array.from({ length: LAVAGENS_MAX - LAVAGENS_MIN + 1 }, (_, i) => LAVAGENS_MIN + i).map((k) => (
                <button
                  key={k}
                  type="button"
                  role="radio"
                  aria-checked={nLav === k}
                  onClick={() => nLav !== k && mudarLavagens(k)}
                  disabled={pend}
                  className={`h-7 w-7 rounded border font-mono text-sm transition-colors ${
                    nLav === k
                      ? "border-absorbance bg-absorbance/10 text-absorbance"
                      : "border-rule text-ink hover:border-absorbance"
                  }`}
                >
                  {k}
                </button>
              ))}
            </div>
          ) : (
            <strong className="text-ink">{nLav}</strong>
          )}
          <span>
            {nLav === LAVAGENS_PADRAO ? "(padrão do manual)" : `(manual: ${LAVAGENS_PADRAO})`} — a receita da
            solução de lavagem acompanha.
          </span>
          {erroLav && <span className="w-full text-alerta">{erroLav}</span>}
        </div>
      )}

      <ol className="flex flex-col gap-2">
        {passos.map((p, i) => {
          const st = estado[p.id];
          const feito = feitoDe(p.id);
          return (
            <li
              key={p.id}
              className={`rounded border p-3 ${
                feito
                  ? "border-rule/60 bg-ink/[0.02]"
                  : p.critico
                    ? "border-alerta/40"
                    : "border-rule"
              }`}
            >
              <label className="flex cursor-pointer items-start gap-3">
                <input
                  type="checkbox"
                  checked={feito}
                  disabled={!podeMarcar}
                  onChange={(e) => alternar(p.id, e.target.checked)}
                  className="mt-1 h-4 w-4 shrink-0 accent-signal disabled:opacity-50"
                />
                <div className="min-w-0 flex-1">
                  <span
                    className={`text-sm ${feito ? "text-ink-soft line-through" : "text-ink"}`}
                  >
                    <span className="mr-1 font-mono text-xs text-ink-soft">
                      {i + 1}.
                    </span>
                    {p.critico && !feito && (
                      <span className="mr-1 text-xs text-alerta font-medium">
                        [atenção]
                      </span>
                    )}
                    {p.texto}
                  </span>
                  {p.obs && (
                    <span className="mt-0.5 block text-xs text-ink-soft">
                      {p.obs}
                    </span>
                  )}
                  {p.reagenteDia && (
                    <ReceitaReagente
                      slug={slug}
                      nome={p.reagenteDia}
                      n={n}
                      dobra={p.dobraBranco}
                      fator={p.reagenteDia === nomeLavagem ? nLav / LAVAGENS_PADRAO : 1}
                    />
                  )}
                  {feito && (st?.porNome || st?.em) && (
                    <span className="mt-0.5 block font-mono text-[11px] text-ink-soft">
                      ✓ {st?.porNome ?? "confirmado"}
                      {st?.em ? ` · ${fmtQuando(st.em)}` : ""}
                    </span>
                  )}
                </div>
              </label>
            </li>
          );
        })}
      </ol>

      {!podeMarcar && (
        <p className="mt-2 text-xs text-ink-soft">
          Só quem executa o teste (responsável e ajudantes) ou coautor marca os
          passos.
        </p>
      )}
      {erro && <p className="mt-2 text-sm text-alerta">{erro}</p>}
    </div>
  );
}
