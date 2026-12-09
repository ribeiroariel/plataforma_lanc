"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { refazerTeste } from "@/lib/actions/refacao";
import { resumirRatos } from "@/lib/refacao";
import { BOTAO_PRIMARIO, BOTAO_SECUNDARIO_SM, INPUT_SM } from "@/lib/estilos";

export type AmostraRefazer = {
  rato: string;
  grupoId: string;
  grupoNome: string;
  /** Valor final registrado (null = sem resultado). */
  valor: number | null;
  /** false = marcado fora do padrão (QC). */
  dentroDoPadrao: boolean | null;
  observacoes: string | null;
};

const MOTIVOS_SUGERIDOS = [
  "Controle fora da faixa do manual",
  "Reagente degradado durante a leitura",
  "Valores muito fora do padrão",
  "Erro de pipetagem",
  "Amostras não zeradas / absorbância alta",
];

function fmtValor(v: number | null) {
  if (v === null || !Number.isFinite(v)) return "—";
  return v.toLocaleString("pt-BR", { maximumFractionDigits: 2 });
}

// "Refazer teste": cria uma nova rodada deste teste (inteiro ou só algumas
// amostras), ligada a ele. O teste atual não é alterado.
export default function RefazerTeste({
  projetoId,
  origemId,
  tituloTeste,
  unidade,
  amostras,
  pessoas,
  usuarioId,
  temPreparo,
  abertoInicial = false,
}: {
  projetoId: string;
  origemId: string;
  tituloTeste: string;
  unidade: string;
  amostras: AmostraRefazer[];
  pessoas: { id: string; nome: string }[];
  usuarioId: string;
  temPreparo: boolean;
  abertoInicial?: boolean;
}) {
  const router = useRouter();
  const [aberto, setAberto] = useState(abertoInicial);
  const [modo, setModo] = useState<"inteiro" | "parcial">("parcial");
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [motivo, setMotivo] = useState("");
  const [responsavel, setResponsavel] = useState(usuarioId);
  const [ajudantes, setAjudantes] = useState<Set<string>>(new Set());
  const [copiarPreparo, setCopiarPreparo] = useState(true);
  const [de, setDe] = useState("");
  const [ate, setAte] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [pend, iniciar] = useTransition();

  const grupos = useMemo(() => {
    const m = new Map<string, { nome: string; ratos: AmostraRefazer[] }>();
    for (const a of amostras) {
      if (!m.has(a.grupoId)) m.set(a.grupoId, { nome: a.grupoNome, ratos: [] });
      m.get(a.grupoId)!.ratos.push(a);
    }
    return Array.from(m.entries());
  }, [amostras]);

  const foraDoPadrao = amostras.filter((a) => a.dentroDoPadrao === false).map((a) => a.rato);
  const semResultado = amostras.filter((a) => a.valor === null).map((a) => a.rato);
  const negativos = amostras.filter((a) => a.valor !== null && a.valor < 0).map((a) => a.rato);

  function alternar(rato: string) {
    setSel((p) => {
      const n = new Set(p);
      if (n.has(rato)) n.delete(rato);
      else n.add(rato);
      return n;
    });
  }
  function marcar(ratos: string[], valor = true) {
    setSel((p) => {
      const n = new Set(p);
      for (const r of ratos) {
        if (valor) n.add(r);
        else n.delete(r);
      }
      return n;
    });
  }
  function aplicarIntervalo() {
    const a = Number(de);
    const b = Number(ate || de);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return;
    const [lo, hi] = a <= b ? [a, b] : [b, a];
    marcar(amostras.filter((x) => Number(x.rato) >= lo && Number(x.rato) <= hi).map((x) => x.rato));
    setDe("");
    setAte("");
  }

  const escolhidos =
    modo === "inteiro" ? amostras.map((a) => a.rato) : amostras.map((a) => a.rato).filter((r) => sel.has(r));
  const nomeResp = pessoas.find((p) => p.id === responsavel)?.nome ?? "você";
  const podeCriar = escolhidos.length > 0 && motivo.trim().length >= 3 && !pend;

  function criar() {
    setErro(null);
    iniciar(async () => {
      const r = await refazerTeste({
        projetoId,
        origemId,
        ratos: modo === "inteiro" ? null : escolhidos,
        motivo,
        responsavelId: responsavel,
        ajudantes: Array.from(ajudantes),
        copiarPreparo: temPreparo && copiarPreparo,
      });
      if ("erro" in r) {
        setErro(r.erro);
        return;
      }
      router.push(`/projetos/${projetoId}/testes/${r.id}`);
    });
  }

  if (!aberto) {
    return (
      <button type="button" onClick={() => setAberto(true)} className={BOTAO_SECUNDARIO_SM}>
        ↻ Refazer teste
      </button>
    );
  }

  const chip = (ativo: boolean) =>
    `rounded-full border px-2.5 py-1 text-xs transition-colors ${
      ativo
        ? "border-absorbance bg-absorbance/10 text-absorbance"
        : "border-rule text-ink-soft hover:border-absorbance hover:text-absorbance"
    }`;

  return (
    <section className="mt-5 rounded-lg border border-absorbance/40 bg-paper-raised p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-xl text-ink">Refazer teste</h2>
          <p className="mt-1 max-w-2xl text-sm leading-relaxed text-ink-soft">
            Cria uma nova rodada de <strong className="text-ink">{tituloTeste}</strong>, ligada a
            este teste. Nada aqui é apagado nem alterado: o registro original fica guardado do jeito
            que foi feito.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setAberto(false)}
          className="text-xs text-ink-soft hover:text-alerta"
        >
          Fechar
        </button>
      </div>

      {/* 1. O que refazer */}
      <h3 className="mt-5 text-xs font-medium text-ink-soft">1. O que refazer</h3>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        {(
          [
            ["parcial", "Só algumas amostras", "Escolha abaixo quais ratos voltam para a bancada."],
            ["inteiro", `Teste inteiro (${amostras.length} amostras)`, "Todas as amostras são lidas de novo, numa sessão nova."],
          ] as const
        ).map(([v, titulo, desc]) => (
          <label
            key={v}
            className={`cursor-pointer rounded border p-3 text-sm transition-colors ${
              modo === v ? "border-absorbance bg-absorbance/[0.06]" : "border-rule hover:border-absorbance/60"
            }`}
          >
            <span className="flex items-center gap-2 font-medium text-ink">
              <input type="radio" name="modo-refacao" checked={modo === v} onChange={() => setModo(v)} />
              {titulo}
            </span>
            <span className="mt-1 block text-xs text-ink-soft">{desc}</span>
          </label>
        ))}
      </div>

      {modo === "parcial" && (
        <div className="mt-3 rounded border border-dashed border-rule p-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-xs text-ink-soft">Seleção rápida:</span>
            <button type="button" className={chip(false)} onClick={() => marcar(amostras.map((a) => a.rato))}>
              Todas
            </button>
            <button type="button" className={chip(false)} onClick={() => setSel(new Set())}>
              Nenhuma
            </button>
            {foraDoPadrao.length > 0 && foraDoPadrao.length < amostras.length && (
              <button type="button" className={chip(false)} onClick={() => marcar(foraDoPadrao)}>
                Fora do padrão ({foraDoPadrao.length})
              </button>
            )}
            {negativos.length > 0 && (
              <button type="button" className={chip(false)} onClick={() => marcar(negativos)}>
                Valor negativo ({negativos.length})
              </button>
            )}
            {semResultado.length > 0 && (
              <button type="button" className={chip(false)} onClick={() => marcar(semResultado)}>
                Sem resultado ({semResultado.length})
              </button>
            )}
            <span className="ml-2 flex items-center gap-1 text-xs text-ink-soft">
              do rato
              <input
                value={de}
                onChange={(e) => setDe(e.target.value.replace(/\D/g, ""))}
                inputMode="numeric"
                className={`${INPUT_SM} w-14 text-center`}
                aria-label="Do rato"
              />
              ao
              <input
                value={ate}
                onChange={(e) => setAte(e.target.value.replace(/\D/g, ""))}
                onKeyDown={(e) => e.key === "Enter" && aplicarIntervalo()}
                inputMode="numeric"
                className={`${INPUT_SM} w-14 text-center`}
                aria-label="Ao rato"
              />
              <button type="button" className={chip(false)} onClick={aplicarIntervalo} disabled={!de}>
                Marcar
              </button>
            </span>
          </div>

          <div className="mt-3 space-y-3">
            {grupos.map(([gid, g]) => {
              const todos = g.ratos.every((r) => sel.has(r.rato));
              return (
                <div key={gid}>
                  <button
                    type="button"
                    onClick={() => marcar(g.ratos.map((r) => r.rato), !todos)}
                    className="text-xs font-medium text-signal hover:underline"
                    title={todos ? "Desmarcar o grupo" : "Marcar o grupo inteiro"}
                  >
                    {g.nome} {todos ? "✓" : ""}
                  </button>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {g.ratos.map((a) => {
                      const ativo = sel.has(a.rato);
                      return (
                        <button
                          key={a.rato}
                          type="button"
                          onClick={() => alternar(a.rato)}
                          title={a.observacoes ?? undefined}
                          className={`min-w-[4.5rem] rounded border px-2 py-1 text-left transition-colors ${
                            ativo
                              ? "border-absorbance bg-absorbance/10"
                              : "border-rule hover:border-absorbance/60"
                          }`}
                        >
                          <span className={`block font-mono text-sm ${ativo ? "text-absorbance" : "text-ink"}`}>
                            {ativo ? "☑" : "☐"} {a.rato}
                          </span>
                          <span
                            className={`block font-mono text-[11px] ${
                              a.valor !== null && a.valor < 0 ? "text-alerta" : "text-ink-soft"
                            }`}
                          >
                            {fmtValor(a.valor)}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
          {unidade && <p className="mt-2 text-[11px] text-ink-soft">Valores registrados neste teste, em {unidade}.</p>}
        </div>
      )}

      {/* 2. Motivo */}
      <h3 className="mt-5 text-xs font-medium text-ink-soft">2. Por que refazer</h3>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {MOTIVOS_SUGERIDOS.map((m) => (
          <button
            key={m}
            type="button"
            className={chip(motivo.includes(m))}
            onClick={() => setMotivo((p) => (p.includes(m) ? p : p.trim() ? `${p.trim()}; ${m}` : m))}
          >
            {m}
          </button>
        ))}
      </div>
      <textarea
        value={motivo}
        onChange={(e) => setMotivo(e.target.value)}
        rows={2}
        placeholder="Ex.: controle do pirogalol deu 0,114 (fora de 0,030–0,070) e a inclinação caiu a partir do rato 55."
        className={`${INPUT_SM} mt-2 w-full`}
      />
      <p className="mt-1 text-[11px] text-ink-soft">
        Fica registrado na refação e aparece na exportação — é a justificativa para quem revisar os dados.
      </p>

      {/* 3. Quem faz */}
      <h3 className="mt-5 text-xs font-medium text-ink-soft">3. Quem faz</h3>
      <div className="mt-2 flex flex-wrap items-start gap-4">
        <label className="flex flex-col gap-1 text-xs text-ink-soft">
          Responsável
          <select value={responsavel} onChange={(e) => setResponsavel(e.target.value)} className={INPUT_SM}>
            {pessoas.map((p) => (
              <option key={p.id} value={p.id}>
                {p.nome}
                {p.id === usuarioId ? " (você)" : ""}
              </option>
            ))}
          </select>
        </label>
        {pessoas.length > 1 && (
          <fieldset className="text-xs text-ink-soft">
            <legend className="mb-1">Ajudantes (opcional)</legend>
            <div className="flex flex-wrap gap-x-3 gap-y-1">
              {pessoas
                .filter((p) => p.id !== responsavel)
                .map((p) => (
                  <label key={p.id} className="flex items-center gap-1 text-ink">
                    <input
                      type="checkbox"
                      checked={ajudantes.has(p.id)}
                      onChange={(e) =>
                        setAjudantes((prev) => {
                          const n = new Set(prev);
                          if (e.target.checked) n.add(p.id);
                          else n.delete(p.id);
                          return n;
                        })
                      }
                    />
                    {p.nome}
                  </label>
                ))}
            </div>
          </fieldset>
        )}
      </div>
      {temPreparo && (
        <label className="mt-3 flex items-center gap-2 text-xs text-ink">
          <input type="checkbox" checked={copiarPreparo} onChange={(e) => setCopiarPreparo(e.target.checked)} />
          Usar o mesmo aparelho e recipiente deste teste (a preparação já vem pronta)
        </label>
      )}

      {/* Resumo */}
      <div className="mt-5 rounded border border-rule bg-paper p-3 text-sm leading-relaxed text-ink-soft">
        <p className="font-medium text-ink">Como vai funcionar</p>
        <ul className="mt-1 list-disc space-y-0.5 pl-5">
          <li>
            Cria uma nova designação: <span className="text-ink">{tituloTeste}</span> ·{" "}
            <span className="text-ink">
              {modo === "inteiro"
                ? `teste inteiro (${amostras.length} amostras)`
                : escolhidos.length > 0
                ? `${escolhidos.length} amostra${escolhidos.length === 1 ? "" : "s"}: ${resumirRatos(escolhidos)}`
                : "nenhuma amostra escolhida ainda"}
            </span>
            , com responsável <span className="text-ink">{nomeResp}</span>.
          </li>
          <li>
            A refação tem o próprio procedimento, controle de sessão, registro, cronômetro e
            encerramento — é uma rodada de bancada nova, do começo ao fim.
          </li>
          <li>Este teste fica como está e passa a mostrar um aviso com o link para a refação.</li>
          <li>
            Na exportação para o R, o valor da refação substitui o deste teste nas amostras refeitas
            (as outras continuam com o valor daqui). As leituras originais continuam numa aba própria.
          </li>
        </ul>
      </div>

      {erro && <p className="mt-3 text-sm text-alerta">{erro}</p>}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button type="button" onClick={criar} disabled={!podeCriar} className={BOTAO_PRIMARIO}>
          {pend ? "Criando..." : "Criar refação"}
        </button>
        {!podeCriar && !pend && (
          <span className="text-xs text-ink-soft">
            {escolhidos.length === 0 ? "Escolha as amostras" : "Escreva o motivo"} para continuar.
          </span>
        )}
      </div>
    </section>
  );
}
