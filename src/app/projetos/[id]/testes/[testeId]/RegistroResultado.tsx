"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import {
  CartesianGrid,
  ComposedChart,
  Line,
  LineChart,
  Scatter,
  Tooltip,
  XAxis,
  YAxis,
  ResponsiveContainer,
} from "recharts";
import { regressaoLinear } from "@/lib/estatistica";
import type { RatoDoRoster } from "@/lib/roster";
import type { ConfigTeste } from "@/lib/tiposTeste";
import {
  confirmarCelula as confirmarCelulaServer,
  confirmarBrancoReagente,
  definirStatusTeste,
  fecharRato,
  salvarRepeticao,
} from "@/lib/actions/resultados";
import { INPUT_SM } from "@/lib/estilos";
import { useRouter } from "next/navigation";
import { registrarTempoLeitura } from "@/lib/actions/cronometro";
import { avisarCronometro } from "@/components/Cronometros";
import ImportarTecan from "./ImportarTecan";

const TEMPOS_CAT = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
const TEMPOS_SOD = [0, 30, 60, 90, 120];
const PONTOS_CURVA_LOWRY = [0, 10, 20, 40, 60, 80];
const VOLUME_AMOSTRA_LOWRY_UL = 10;

type Resultado = {
  rato: string;
  grupo_id: string;
  leituras: Record<string, unknown>;
  valor_calculado: number | null;
  dentro_do_padrao: boolean | null;
  observacoes: string | null;
  confirmado: boolean;
};

type Repeticao = {
  rato: string;
  numero: number;
  leituras: Record<string, unknown>;
  valor_calculado: number | null;
  motivo: string | null;
  created_at: string;
};

type RascunhoRepeticao = { cols: Record<string, string>; motivo: string };

type Coluna = { key: string; label: string; absorbancia: boolean };

type Props = {
  projetoId: string;
  projetoTesteId: string;
  statusAtual: "pendente" | "concluido";
  config: ConfigTeste;
  roster: RatoDoRoster[];
  resultadosExistentes: Resultado[];
  /** Branco do reagente já confirmado nesta designação ({ r1, r2, ... }). */
  brancoReagenteSalvo: Record<string, string>;
  /** Repetições (duplicatas) de amostra já gravadas. */
  repeticoesExistentes: Repeticao[];
  podeRegistrar: boolean;
  podeAlterarStatus: boolean;
};

/**
 * Converte o que o bolsista digita em absorbância real. Número inteiro
 * (sem vírgula/ponto) é dividido por 1000 — o bolsista digita "100" e vira
 * 0,100; digita "1240" e vira 1,240. Se já tiver vírgula/ponto, usa direto.
 */
function absReal(s: string): number {
  if (s === "" || s == null) return NaN;
  const t = String(s).trim().replace(",", ".");
  if (t === "") return NaN;
  if (t.includes(".")) return parseFloat(t);
  const n = parseFloat(t);
  return Number.isNaN(n) ? NaN : n / 1000;
}

// Faixa de leitura útil dos aparelhos do lab (Infinite / UV-Vis). Fora disso
// quase sempre é erro de digitação (vírgula esquecida, dígito a mais).
const ABS_MIN = -0.05;
const ABS_MAX = 3.5;

/** Aviso (não bloqueio) para um valor que parece errado; null se ok. */
function avisoDoValor(
  col: { key: string; absorbancia: boolean },
  v: number,
  linha: Record<string, string>
): string | null {
  if (!col.absorbancia) return null;
  if (v > ABS_MAX || v < ABS_MIN) {
    return `${v.toFixed(3)} está fora da faixa do aparelho. Confira a vírgula.`;
  }
  // Branco maior que a amostra dá absorbância líquida negativa.
  if (col.key === "abs_branco_amostra") {
    const amostra = absReal(linha.abs_amostra ?? "");
    if (!Number.isNaN(amostra) && v > amostra) {
      return "O branco ficou maior que a amostra. Inverteu os poços?";
    }
  }
  if (col.key === "abs_amostra") {
    const branco = absReal(linha.abs_branco_amostra ?? "");
    if (!Number.isNaN(branco) && branco > v) {
      return "A amostra ficou menor que o branco. Inverteu os poços?";
    }
  }
  return null;
}

function temposDaFamilia(familia: ConfigTeste["familia"]): number[] {
  if (familia === "cat") return TEMPOS_CAT;
  if (familia === "sod") return TEMPOS_SOD;
  return [];
}

function colunasDaFamilia(config: ConfigTeste): Coluna[] {
  if (config.familia === "cat" || config.familia === "sod") {
    return temposDaFamilia(config.familia).map((t) => ({
      key: `t${t}`,
      label: `${t}s`,
      absorbancia: true,
    }));
  }
  if (config.familia === "curva") {
    return [
      { key: "abs", label: "Absorbância", absorbancia: true },
      { key: "dil", label: "Diluição", absorbancia: false },
    ];
  }
  // Família "simples": só as absorbâncias brutas. A normalização por proteína
  // (e o fator de diluição) é feita depois, na análise no R — a plataforma não
  // guarda mais um "valor final" digitado à mão aqui.
  return (config.camposBrutos ?? []).map((c) => ({
    key: c.chave,
    label: c.rotulo,
    absorbancia: true,
  }));
}

/** slope (ΔAbs/min) a partir dos tempos de uma linha, já em absorbância real. */
function slopeMinLinha(tempos: number[], linha: Record<string, string>) {
  const pontos = tempos
    .map((t) => ({ x: t, y: absReal(linha[`t${t}`] ?? "") }))
    .filter((p) => !Number.isNaN(p.y));
  if (pontos.length < 2) return null;
  return regressaoLinear(pontos).inclinacao * 60;
}

function fmt(v: number | null, casas = 4) {
  if (v === null || Number.isNaN(v)) return "—";
  return v.toFixed(casas);
}

export default function RegistroResultado({
  projetoId,
  projetoTesteId,
  statusAtual,
  config,
  roster,
  resultadosExistentes,
  brancoReagenteSalvo,
  repeticoesExistentes,
  podeRegistrar,
  podeAlterarStatus,
}: Props) {
  const colunas = colunasDaFamilia(config);
  const router = useRouter();

  // Tempo de leitura automático: o cronômetro começa no primeiro resultado
  // gravado e para quando o último rato da tabela fecha (ou ao encerrar).
  async function atualizarTempo(ratosFechados: Set<string>) {
    const completo = roster.every((r) => ratosFechados.has(String(r.numero)));
    try {
      const r = await registrarTempoLeitura({ projetoId, projetoTesteId, completo });
      if (r.iniciou || r.parou) {
        avisarCronometro();
        router.refresh();
      }
    } catch {
      // O cronômetro é complemento: falha aqui não atrapalha o registro.
    }
  }
  const tempos = temposDaFamilia(config.familia);
  const temLevas = roster.some((r) => r.leva > 1);
  const ehCinetico = config.familia === "cat" || config.familia === "sod";

  const [linhas, setLinhas] = useState<Record<string, Record<string, string>>>(
    () => {
      const inicial: Record<string, Record<string, string>> = {};
      for (const r of resultadosExistentes) {
        const salvas = (r.leituras?.colunas ?? {}) as Record<string, unknown>;
        inicial[r.rato] = Object.fromEntries(
          Object.entries(salvas).map(([k, v]) => [k, v == null ? "" : String(v)])
        );
      }
      return inicial;
    }
  );
  const [obs, setObs] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      resultadosExistentes.map((r) => [r.rato, r.observacoes ?? ""])
    )
  );
  const [confirmados, setConfirmados] = useState<Set<string>>(
    () => new Set(resultadosExistentes.filter((r) => r.confirmado).map((r) => r.rato))
  );
  // Células já confirmadas (gravadas) por rato — reflete só o que está salvo
  // em leituras.colunas. Cada célula confirmada é imutável.
  const [confirmadas, setConfirmadas] = useState<Record<string, Set<string>>>(
    () => {
      const inicial: Record<string, Set<string>> = {};
      for (const r of resultadosExistentes) {
        const salvas = (r.leituras?.colunas ?? {}) as Record<string, unknown>;
        inicial[r.rato] = new Set(Object.keys(salvas));
      }
      return inicial;
    }
  );

  // Branco do reagente da sessão (sem amostra) — uma leitura só; trava ao confirmar.
  const [brancoReag, setBrancoReag] = useState(brancoReagenteSalvo.abs ?? "");
  const [brancoReagConf, setBrancoReagConf] = useState(
    brancoReagenteSalvo.abs !== undefined
  );
  const [brancoReagErro, setBrancoReagErro] = useState<string | null>(null);
  const [confirmandoBranco, setConfirmandoBranco] = useState(false);

  // Dados da sessão (curva do Lowry, controle do SOD, QC da CAT) vêm do que
  // já foi gravado junto das leituras. Antes começavam vazios ao reabrir a
  // página, e a última célula de cada rato não conseguia fechar o valor —
  // o rato ficava "não confirmado".
  const sessaoSalva = useMemo(() => {
    const comSessao = [...resultadosExistentes]
      .reverse()
      .map((r) => (r.leituras?.sessao ?? null) as Record<string, unknown> | null)
      .filter((x): x is Record<string, unknown> => !!x && Object.keys(x).length > 0);
    return comSessao[0] ?? {};
  }, [resultadosExistentes]);
  const paraTexto = (o: unknown): Record<string, string> =>
    o && typeof o === "object"
      ? Object.fromEntries(
          Object.entries(o as Record<string, unknown>).map(([k, v]) => [k, v == null ? "" : String(v)])
        )
      : {};
  const [qcCat, setQcCat] = useState(() =>
    typeof sessaoSalva.qc_h2o2 === "number" ? sessaoSalva.qc_h2o2.toFixed(3) : ""
  );
  const [controleSod, setControleSod] = useState<Record<string, string>>(() =>
    paraTexto(sessaoSalva.controle)
  );
  const [curva, setCurva] = useState<Record<string, string>>(() => paraTexto(sessaoSalva.curva));
  const [fechando, setFechando] = useState<string | null>(null);

  const [status, setStatus] = useState(statusAtual);
  const [confirmandoCelula, setConfirmandoCelula] = useState<string | null>(null);
  const [alterandoStatus, setAlterandoStatus] = useState(false);
  const [mensagem, setMensagem] = useState<string | null>(null);
  const [erroCelula, setErroCelula] = useState<Record<string, string>>({});
  // Aviso já mostrado para a célula: o 2º clique/Enter confirma mesmo assim.
  const [avisoCelula, setAvisoCelula] = useState<Record<string, string>>({});

  const editavel = (rato: string) => podeRegistrar && !confirmados.has(rato);
  const celulaConfirmada = (rato: string, key: string) =>
    confirmados.has(rato) || (confirmadas[rato]?.has(key) ?? false);
  const celulaEditavel = (rato: string, key: string) =>
    podeRegistrar && !celulaConfirmada(rato, key);

  // Mescla o que a planilha do Tecan preencheu na tabela, sem tocar em ratos
  // já confirmados (esses estão travados). O bolsista ainda confere e confirma.
  function aplicarImportacaoTecan(
    preenchimento: Record<string, Record<string, string>>
  ) {
    setLinhas((prev) => {
      const novo = { ...prev };
      for (const [rato, cols] of Object.entries(preenchimento)) {
        if (confirmados.has(rato)) continue;
        const alvo = { ...(novo[rato] ?? {}) };
        for (const [k, v] of Object.entries(cols)) {
          if (confirmadas[rato]?.has(k)) continue; // não sobrescreve célula confirmada
          alvo[k] = v;
        }
        novo[rato] = alvo;
      }
      return novo;
    });
    setMensagem(null);
  }

  // Branco do reagente vindo da planilha do Tecan (primeiro poço marcado como
  // "branco do reagente"). Não sobrescreve se já confirmado.
  function aplicarBrancoReagenteTecan(valores: number[]) {
    if (!brancoReagConf && valores.length > 0) setBrancoReag(valores[0].toFixed(3));
  }

  async function confirmarBranco() {
    setBrancoReagErro(null);
    const v = absReal(brancoReag);
    if (Number.isNaN(v)) {
      setBrancoReagErro("Valor inválido.");
      return;
    }
    setBrancoReag(v.toFixed(3));
    setConfirmandoBranco(true);
    const res = await confirmarBrancoReagente({
      projetoId,
      projetoTesteId,
      valor: v.toFixed(3),
    });
    setConfirmandoBranco(false);
    if ("erro" in res) {
      setBrancoReagErro(res.erro);
      return;
    }
    setBrancoReagConf(true);
  }

  function setCelula(rato: string, col: string, valor: string) {
    setLinhas((prev) => ({
      ...prev,
      [rato]: { ...(prev[rato] ?? {}), [col]: valor },
    }));
  }

  // Ao sair da célula, normaliza a absorbância digitada (100 → 0.100).
  function normalizarCelula(rato: string, col: Coluna) {
    if (!col.absorbancia) return;
    const bruto = linhas[rato]?.[col.key] ?? "";
    const v = absReal(bruto);
    if (!Number.isNaN(v)) setCelula(rato, col.key, v.toFixed(3));
  }

  function normalizarSessao(
    mapa: Record<string, string>,
    setMapa: (f: (p: Record<string, string>) => Record<string, string>) => void,
    key: string
  ) {
    const v = absReal(mapa[key] ?? "");
    if (!Number.isNaN(v)) setMapa((p) => ({ ...p, [key]: v.toFixed(3) }));
  }

  // --- QC de sessão ---
  const qcCatOk = useMemo(() => {
    if (config.familia !== "cat" || !config.qc) return null;
    const v = absReal(qcCat);
    if (Number.isNaN(v)) return null;
    return v >= config.qc.min && v <= config.qc.max;
  }, [qcCat, config]);

  const controleSodSlopeMin = useMemo(() => {
    if (config.familia !== "sod") return null;
    return slopeMinLinha(TEMPOS_SOD, controleSod);
  }, [controleSod, config.familia]);

  const qcSodOk = useMemo(() => {
    if (!config.qc || controleSodSlopeMin === null) return null;
    return (
      controleSodSlopeMin >= config.qc.min && controleSodSlopeMin <= config.qc.max
    );
  }, [controleSodSlopeMin, config.qc]);

  const regressaoCurva = useMemo(() => {
    if (config.familia !== "curva") return null;
    const pontos = PONTOS_CURVA_LOWRY.map((p) => ({
      x: p,
      y: absReal(curva[`p${p}`] ?? ""),
    })).filter((pt) => !Number.isNaN(pt.y));
    if (pontos.length < 2) return null;
    return regressaoLinear(pontos);
  }, [curva, config.familia]);

  const qcCurvaOk = useMemo(() => {
    if (!config.qc || !regressaoCurva) return null;
    return regressaoCurva.rQuadrado >= config.qc.min;
  }, [regressaoCurva, config.qc]);

  const qcSessaoOk =
    config.familia === "cat"
      ? qcCatOk
      : config.familia === "sod"
      ? qcSodOk
      : config.familia === "curva"
      ? qcCurvaOk
      : null;

  function valorDoRato(
    rato: string,
    override?: Record<string, string>
  ): number | null {
    const linha = { ...(linhas[rato] ?? {}), ...(override ?? {}) };
    if (config.familia === "cat") {
      const s = slopeMinLinha(TEMPOS_CAT, linha);
      return s === null ? null : Math.abs(s);
    }
    if (config.familia === "sod") {
      const s = slopeMinLinha(TEMPOS_SOD, linha);
      if (s === null || !controleSodSlopeMin || controleSodSlopeMin <= 0)
        return null;
      return (1 - s / controleSodSlopeMin) * 100;
    }
    if (config.familia === "curva") {
      const abs = absReal(linha.abs ?? "");
      const dil = parseFloat((linha.dil ?? "").replace(",", ".")) || 1;
      if (Number.isNaN(abs) || !regressaoCurva || regressaoCurva.inclinacao === 0)
        return null;
      const ug = (abs - regressaoCurva.intercepto) / regressaoCurva.inclinacao;
      return (ug / VOLUME_AMOSTRA_LOWRY_UL) * dil;
    }
    const v = parseFloat((linha.valor_final ?? "").replace(",", "."));
    return Number.isNaN(v) ? null : v;
  }

  // Dados da curva cinética (uma linha por rato) — só CAT/SOD.
  const dadosCinetica = useMemo(() => {
    if (!ehCinetico) return [];
    return tempos.map((t) => {
      const ponto: Record<string, number | null> = { tempo: t };
      for (const r of roster) {
        const v = absReal(linhas[String(r.numero)]?.[`t${t}`] ?? "");
        ponto[`r${r.numero}`] = Number.isNaN(v) ? null : v;
      }
      return ponto;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linhas, ehCinetico, roster]);

  const ratosComCurva = roster.filter((r) =>
    tempos.some((t) => !Number.isNaN(absReal(linhas[String(r.numero)]?.[`t${t}`] ?? "")))
  );

  function montarSessao(): Record<string, unknown> {
    const sessao: Record<string, unknown> = {};
    if (config.familia === "cat")
      sessao.qc_h2o2 = Number.isNaN(absReal(qcCat)) ? null : absReal(qcCat);
    if (config.familia === "sod") {
      sessao.controle = controleSod;
      sessao.controle_slope_min = controleSodSlopeMin;
    }
    if (config.familia === "curva") {
      sessao.curva_pontos = PONTOS_CURVA_LOWRY;
      sessao.curva = curva;
      sessao.curva_r2 = regressaoCurva?.rQuadrado ?? null;
      sessao.curva_inclinacao = regressaoCurva?.inclinacao ?? null;
      sessao.curva_intercepto = regressaoCurva?.intercepto ?? null;
    }
    return sessao;
  }

  // Confirma UMA célula: normaliza o valor, grava só ela no banco e trava.
  // Se for a última célula que faltava na linha, fecha também o valor
  // calculado e marca o rato inteiro como confirmado.
  async function confirmarCelula(rato: string, col: Coluna) {
    const chave = `${rato}:${col.key}`;
    setErroCelula((p) => ({ ...p, [chave]: "" }));

    const bruto = linhas[rato]?.[col.key] ?? "";
    let valor: string;
    if (col.absorbancia) {
      const v = absReal(bruto);
      if (Number.isNaN(v)) {
        setErroCelula((p) => ({ ...p, [chave]: "Valor inválido." }));
        return;
      }
      valor = v.toFixed(3);
      setCelula(rato, col.key, valor);
      const aviso = avisoDoValor(col, v, linhas[rato] ?? {});
      if (aviso && avisoCelula[chave] !== aviso) {
        setAvisoCelula((p) => ({ ...p, [chave]: aviso }));
        return;
      }
    } else {
      valor = bruto.trim().replace(",", ".");
      // Diluição em branco = sem diluição (1). Antes barrava a confirmação.
      if (valor === "" && col.key === "dil") valor = "1";
      if (valor === "") {
        setErroCelula((p) => ({ ...p, [chave]: "Preencha antes de confirmar." }));
        return;
      }
      if (col.key === "dil" && !(Number(valor) > 0)) {
        setErroCelula((p) => ({ ...p, [chave]: "Diluição precisa ser um número maior que zero." }));
        return;
      }
      setCelula(rato, col.key, valor);
    }

    const jaConf = new Set(confirmadas[rato] ?? []);
    jaConf.add(col.key);
    const completa = colunas.every((c) => jaConf.has(c.key));

    let valorCalc: number | null = null;
    let dentro: boolean | null = null;
    if (completa) {
      valorCalc = valorDoRato(rato, { [col.key]: valor });
      if (valorCalc === null && config.familia !== "simples") {
        setErroCelula((p) => ({
          ...p,
          [chave]:
            config.familia === "curva"
              ? "Preencha a curva padrão (BSA) acima para fechar o valor."
              : "Preencha o controle da sessão acima para fechar o valor.",
        }));
        return;
      }
      dentro = qcSessaoOk;
    }

    const r = roster.find((x) => String(x.numero) === rato);
    if (!r) return;

    setConfirmandoCelula(chave);
    const res = await confirmarCelulaServer({
      projetoId,
      projetoTesteId,
      rato,
      grupoId: r.grupoId,
      tipo: config.familia,
      colKey: col.key,
      valor,
      sessao: montarSessao(),
      completa,
      valorCalculado: valorCalc,
      dentroDoPadrao: dentro,
      observacoes: obs[rato] ?? null,
    });
    setConfirmandoCelula(null);
    if ("erro" in res) {
      setErroCelula((p) => ({ ...p, [chave]: res.erro }));
      return;
    }
    setConfirmadas((prev) => ({ ...prev, [rato]: jaConf }));
    setAvisoCelula((p) => ({ ...p, [chave]: "" }));
    const fechados = new Set(confirmados);
    if (completa) fechados.add(rato);
    if (completa) setConfirmados(fechados);
    focarProxima(rato, col.key);
    void atualizarTempo(fechados);
  }

  // Depois de confirmar, o cursor vai para a próxima célula aberta (mesma
  // linha, depois o próximo rato) — dá para registrar só com o teclado.
  function focarProxima(rato: string, key: string) {
    const ordem: string[] = [];
    for (const r of roster) for (const c of colunas) ordem.push(`${r.numero}:${c.key}`);
    const i = ordem.indexOf(`${rato}:${key}`);
    for (let k = i + 1; k < ordem.length; k++) {
      const el = document.querySelector<HTMLInputElement>(`input[data-cel="${ordem[k]}"]`);
      if (el && !el.disabled) {
        el.focus();
        el.select();
        return;
      }
    }
  }

  // Valor digitado e ainda não confirmado não é salvo: avisa antes de sair.
  const temNaoConfirmado = useMemo(
    () =>
      Object.entries(linhas).some(([rato, cols]) =>
        Object.entries(cols).some(
          ([k, v]) => String(v).trim() !== "" && !(confirmadas[rato]?.has(k) ?? false) && !confirmados.has(rato)
        )
      ),
    [linhas, confirmadas, confirmados]
  );
  useEffect(() => {
    if (!temNaoConfirmado) return;
    const aviso = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", aviso);
    return () => window.removeEventListener("beforeunload", aviso);
  }, [temNaoConfirmado]);

  // Rato com todas as leituras já gravadas mas sem o valor fechado (ficou
  // preso pelo bug da curva não recarregada): fecha agora com a sessão atual.
  const ratosPresos = roster
    .map((r) => String(r.numero))
    .filter(
      (rato) =>
        !confirmados.has(rato) && colunas.every((c) => confirmadas[rato]?.has(c.key))
    );

  async function fechar(rato: string) {
    const valorCalc = valorDoRato(rato);
    if (valorCalc === null && config.familia !== "simples") {
      setErroCelula((p) => ({
        ...p,
        [`${rato}:fechar`]:
          config.familia === "curva"
            ? "Preencha a curva padrão acima primeiro."
            : "Preencha o controle da sessão acima primeiro.",
      }));
      return;
    }
    setFechando(rato);
    const res = await fecharRato({
      projetoId,
      projetoTesteId,
      rato,
      sessao: montarSessao(),
      valorCalculado: valorCalc,
      dentroDoPadrao: qcSessaoOk,
    });
    setFechando(null);
    if ("erro" in res) {
      setErroCelula((p) => ({ ...p, [`${rato}:fechar`]: res.erro }));
      return;
    }
    const fechados = new Set(confirmados).add(rato);
    setConfirmados(fechados);
    void atualizarTempo(fechados);
  }

  // --- Repetições (duplicatas) de amostra ---
  const [repeticoes, setRepeticoes] = useState<Repeticao[]>(repeticoesExistentes);
  const [rascunhos, setRascunhos] = useState<Record<string, RascunhoRepeticao>>({});
  const [salvandoRep, setSalvandoRep] = useState<string | null>(null);
  const [erroRep, setErroRep] = useState<Record<string, string>>({});

  function abrirRepeticao(rato: string) {
    setRascunhos((p) => ({ ...p, [rato]: p[rato] ?? { cols: {}, motivo: "" } }));
    setErroRep((p) => ({ ...p, [rato]: "" }));
  }
  function fecharRascunho(rato: string) {
    setRascunhos((p) => {
      const novo = { ...p };
      delete novo[rato];
      return novo;
    });
  }
  function setCelulaRep(rato: string, key: string, valor: string) {
    setRascunhos((p) => ({
      ...p,
      [rato]: { ...p[rato], cols: { ...p[rato].cols, [key]: valor } },
    }));
  }

  async function gravarRepeticao(rato: string) {
    const rasc = rascunhos[rato];
    if (!rasc) return;
    const cols: Record<string, string> = {};
    for (const c of colunas) {
      const bruto = rasc.cols[c.key] ?? "";
      if (c.absorbancia) {
        const v = absReal(bruto);
        if (Number.isNaN(v)) {
          setErroRep((p) => ({ ...p, [rato]: `Preencha "${c.label}" com um número.` }));
          return;
        }
        cols[c.key] = v.toFixed(3);
      } else {
        const v = bruto.trim().replace(",", ".") || (c.key === "dil" ? "1" : "");
        if (v === "" || (c.key === "dil" && !(Number(v) > 0))) {
          setErroRep((p) => ({ ...p, [rato]: `Preencha "${c.label}".` }));
          return;
        }
        cols[c.key] = v;
      }
    }
    const valorCalc = config.familia === "simples" ? null : valorDoRato(rato, cols);
    if (valorCalc === null && config.familia !== "simples") {
      setErroRep((p) => ({
        ...p,
        [rato]: "Faltam dados da sessão (curva/controle) para calcular o valor.",
      }));
      return;
    }
    const r = roster.find((x) => String(x.numero) === rato);
    if (!r) return;

    setSalvandoRep(rato);
    const res = await salvarRepeticao({
      projetoId,
      projetoTesteId,
      rato,
      grupoId: r.grupoId,
      tipo: config.familia,
      colunas: cols,
      sessao: montarSessao(),
      valorCalculado: valorCalc,
      motivo: rasc.motivo,
    });
    setSalvandoRep(null);
    if ("erro" in res) {
      setErroRep((p) => ({ ...p, [rato]: res.erro }));
      return;
    }
    setRepeticoes((p) => [
      ...p,
      {
        rato,
        numero: res.numero,
        leituras: { colunas: cols },
        valor_calculado: valorCalc,
        motivo: rasc.motivo.trim() || null,
        created_at: res.criadoEm,
      },
    ]);
    fecharRascunho(rato);
  }

  async function alternarStatus() {
    const novo = status === "concluido" ? "pendente" : "concluido";
    setAlterandoStatus(true);
    const r = await definirStatusTeste(projetoId, projetoTesteId, novo);
    setAlterandoStatus(false);
    if (!("erro" in r)) setStatus(novo);
  }

  if (roster.length === 0) {
    return (
      <div className="mt-6 rounded border border-dashed border-rule p-6 text-sm text-ink-soft">
        Este projeto ainda não tem ratos cadastrados nos grupos. Peça a um
        coautor para definir a quantidade de ratos por grupo/leva no projeto.
      </div>
    );
  }

  return (
    <div className="mt-6">
      <div className="mb-6 flex items-center gap-3">
        <span
          className={`rounded-full px-2 py-0.5 text-xs font-medium ${
            status === "concluido"
              ? "bg-sucesso/12 text-sucesso"
              : "bg-reagent/12 text-reagent"
          }`}
        >
          {status === "concluido" ? "concluído" : "pendente"}
        </span>
        {podeAlterarStatus && (
          <button
            type="button"
            onClick={alternarStatus}
            disabled={alterandoStatus}
            className="text-xs text-signal underline-offset-4 hover:underline disabled:opacity-50"
          >
            {status === "concluido" ? "Reabrir" : "Marcar como concluído"}
          </button>
        )}
        <span className="ml-auto text-xs text-ink-soft">
          Digite a absorbância como número inteiro — 100 vira 0,100; 1240 vira
          1,240.
        </span>
      </div>

      {podeRegistrar && (
        <ImportarTecan
          familia={config.familia}
          tempos={tempos}
          camposBrutos={config.camposBrutos ?? []}
          temBrancoReagente={!!config.brancoReagente}
          roster={roster}
          onAplicar={aplicarImportacaoTecan}
          onAplicarBrancoReagente={aplicarBrancoReagenteTecan}
        />
      )}

      {config.brancoReagente && (
        <PainelBrancos
          config={config}
          valor={brancoReag}
          confirmado={brancoReagConf}
          erro={brancoReagErro}
          confirmando={confirmandoBranco}
          podeRegistrar={podeRegistrar}
          onChange={setBrancoReag}
          onBlur={() => {
            const v = absReal(brancoReag);
            if (!Number.isNaN(v)) setBrancoReag(v.toFixed(3));
          }}
          onConfirmar={confirmarBranco}
        />
      )}

      {config.familia === "cat" && config.qc && (
        <PainelSessao titulo="Controle de qualidade da sessão">
          <label className="flex max-w-xs flex-col gap-1 text-xs text-ink-soft">
            {config.qc.rotulo} ({config.qc.unidade})
            <input
              type="text"
              inputMode="decimal"
              value={qcCat}
              onChange={(e) => setQcCat(e.target.value)}
              onBlur={() => {
                const v = absReal(qcCat);
                if (!Number.isNaN(v)) setQcCat(v.toFixed(3));
              }}
              disabled={!podeRegistrar}
              className={INPUT_SM}
            />
          </label>
          {qcCatOk !== null && <AvisoQC ok={qcCatOk} config={config} />}
        </PainelSessao>
      )}

      {config.familia === "sod" && config.qc && (
        <PainelSessao titulo={`Controle da sessão — ${config.qc.rotulo}`}>
          <div className="flex flex-wrap gap-2">
            {TEMPOS_SOD.map((t) => (
              <label key={t} className="flex flex-col gap-1 text-xs text-ink-soft">
                {t}s
                <input
                  type="text"
                  inputMode="decimal"
                  value={controleSod[`t${t}`] ?? ""}
                  onChange={(e) =>
                    setControleSod((p) => ({ ...p, [`t${t}`]: e.target.value }))
                  }
                  onBlur={() => normalizarSessao(controleSod, setControleSod, `t${t}`)}
                  disabled={!podeRegistrar}
                  className={`${INPUT_SM} w-20`}
                />
              </label>
            ))}
          </div>
          {controleSodSlopeMin !== null && (
            <p className="mt-2 text-xs">
              Taxa do controle:{" "}
              <span className="font-mono">{fmt(controleSodSlopeMin)}</span>{" "}
              {config.qc.unidade}
              {qcSodOk === false && (
                <span className="text-alerta"> — fora do padrão. {config.qc.dica}</span>
              )}
              {qcSodOk === true && (
                <span className="text-sucesso"> — dentro do padrão.</span>
              )}
            </p>
          )}
        </PainelSessao>
      )}

      {config.familia === "curva" && config.qc && (
        <PainelSessao titulo="Curva padrão da sessão (BSA)">
          <div className="flex flex-wrap gap-2">
            {PONTOS_CURVA_LOWRY.map((p) => (
              <label key={p} className="flex flex-col gap-1 text-xs text-ink-soft">
                {p === 0 ? "Branco" : `${p} µg`}
                <input
                  type="text"
                  inputMode="decimal"
                  value={curva[`p${p}`] ?? ""}
                  onChange={(e) =>
                    setCurva((prev) => ({ ...prev, [`p${p}`]: e.target.value }))
                  }
                  onBlur={() => normalizarSessao(curva, setCurva, `p${p}`)}
                  disabled={!podeRegistrar}
                  className={`${INPUT_SM} w-20`}
                />
              </label>
            ))}
          </div>
          {regressaoCurva && (
            <p className="mt-2 text-xs">
              R² = <span className="font-mono">{regressaoCurva.rQuadrado.toFixed(4)}</span>
              {qcCurvaOk === false && (
                <span className="text-alerta"> — abaixo de 0,99. {config.qc.dica}</span>
              )}
              {qcCurvaOk === true && (
                <span className="text-sucesso"> — dentro do padrão.</span>
              )}
            </p>
          )}
        </PainelSessao>
      )}

      {podeRegistrar && ratosPresos.length > 0 && (
        <div className="mb-4 rounded border border-reagent/40 bg-reagent/[0.07] p-3 text-sm">
          <p className="text-ink">
            {ratosPresos.length === 1 ? "1 rato tem" : `${ratosPresos.length} ratos têm`} todas as
            leituras gravadas, mas o valor não fechou
            {config.familia === "curva" ? " (faltava a curva padrão)" : config.familia !== "simples" ? " (faltava o controle da sessão)" : ""}.
            {config.familia !== "simples" && " Confira os dados da sessão acima e feche:"}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {ratosPresos.map((rato) => (
              <span key={rato} className="flex flex-col">
                <button
                  type="button"
                  onClick={() => fechar(rato)}
                  disabled={fechando === rato}
                  className="rounded border border-rule bg-paper px-2 py-1 text-xs text-ink hover:border-signal disabled:opacity-50"
                >
                  {fechando === rato ? "Fechando..." : `Fechar rato ${rato}`}
                </button>
                {erroCelula[`${rato}:fechar`] && (
                  <span className="mt-0.5 max-w-[10rem] text-[11px] text-alerta">
                    {erroCelula[`${rato}:fechar`]}
                  </span>
                )}
              </span>
            ))}
          </div>
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="border-b border-rule text-left text-xs text-ink-soft font-medium">
              <th className="py-2 pr-3 font-normal">Nº</th>
              {temLevas && <th className="py-2 pr-3 font-normal">Leva</th>}
              <th className="py-2 pr-3 font-normal">Grupo</th>
              {colunas.map((c) => (
                <th key={c.key} className="py-2 pr-2 font-normal">
                  {c.label}
                </th>
              ))}
              {config.familia !== "simples" && (
                <th className="py-2 pr-2 font-normal">
                  Valor{config.unidadeResultado ? ` (${config.unidadeResultado})` : ""}
                </th>
              )}
              <th className="py-2 pl-2 font-normal">Observação</th>
            </tr>
          </thead>
          <tbody>
            {roster.map((r) => {
              const rato = String(r.numero);
              const valor = valorDoRato(rato);
              const travado = confirmados.has(rato);
              const repsDoRato = repeticoes.filter((x) => x.rato === rato);
              const rascunho = rascunhos[rato];
              // Só faz sentido repetir uma amostra que já tem leitura gravada.
              const podeRepetir =
                podeRegistrar && !rascunho && (confirmadas[rato]?.size ?? 0) > 0;
              return (
                <Fragment key={rato}>
                <tr className="border-b border-rule/60">
                  <td className="py-1.5 pr-3 font-mono text-ink">
                    {r.numero}
                    {travado && <span className="ml-1 text-xs text-sucesso">✓</span>}
                  </td>
                  {temLevas && (
                    <td className="py-1.5 pr-3 font-mono text-ink-soft">{r.leva}</td>
                  )}
                  <td className="py-1.5 pr-3 whitespace-nowrap text-ink-soft">
                    {r.grupoNome}
                  </td>
                  {colunas.map((c) => {
                    const chaveCel = `${rato}:${c.key}`;
                    const conf = celulaConfirmada(rato, c.key);
                    return (
                      <td key={c.key} className="py-1.5 pr-2 align-top">
                        <div className="flex items-center gap-1">
                          <input
                            type="text"
                            inputMode="decimal"
                            data-cel={chaveCel}
                            placeholder={c.key === "dil" ? "1" : undefined}
                            aria-label={`Rato ${rato}, ${c.label}`}
                            value={linhas[rato]?.[c.key] ?? ""}
                            onChange={(e) => {
                              setCelula(rato, c.key, e.target.value);
                              if (avisoCelula[chaveCel]) setAvisoCelula((p) => ({ ...p, [chaveCel]: "" }));
                            }}
                            onBlur={() => normalizarCelula(rato, c)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && podeRegistrar) {
                                e.preventDefault();
                                confirmarCelula(rato, c);
                              }
                            }}
                            disabled={!celulaEditavel(rato, c.key)}
                            className={`${INPUT_SM} w-20 ${
                              avisoCelula[chaveCel] ? "border-reagent" : ""
                            } ${conf ? "bg-sucesso/[0.06]" : ""}`}
                          />
                          {podeRegistrar &&
                            (conf ? (
                              <span
                                title="célula confirmada"
                                className="text-sucesso"
                              >
                                ✓
                              </span>
                            ) : (
                              <button
                                type="button"
                                title="confirmar célula"
                                onClick={() => confirmarCelula(rato, c)}
                                disabled={confirmandoCelula === chaveCel}
                                className="rounded border border-rule px-1 text-xs leading-none text-ink-soft transition-colors hover:border-signal hover:text-signal disabled:opacity-50"
                              >
                                ✓
                              </button>
                            ))}
                        </div>
                        {erroCelula[chaveCel] && (
                          <span className="mt-0.5 block max-w-[9rem] text-[11px] leading-tight text-alerta">
                            {erroCelula[chaveCel]}
                          </span>
                        )}
                        {avisoCelula[chaveCel] && (
                          <span className="mt-0.5 block max-w-[10rem] text-[11px] leading-tight text-reagent">
                            {avisoCelula[chaveCel]} Enter de novo grava assim mesmo.
                          </span>
                        )}
                      </td>
                    );
                  })}
                  {config.familia !== "simples" && (
                    <td className="py-1.5 pr-2 font-mono tabular-nums text-ink">
                      {fmt(valor, config.familia === "curva" ? 3 : 4)}
                      {travado && <span className="ml-1 text-xs text-ink-soft">(travado)</span>}
                    </td>
                  )}
                  <td className="py-1.5 pl-2">
                    <input
                      type="text"
                      value={obs[rato] ?? ""}
                      onChange={(e) =>
                        setObs((p) => ({ ...p, [rato]: e.target.value }))
                      }
                      disabled={!editavel(rato)}
                      placeholder="—"
                      className={`${INPUT_SM} w-40`}
                    />
                    {podeRepetir && (
                      <button
                        type="button"
                        onClick={() => abrirRepeticao(rato)}
                        title="Ler esta amostra de novo e registrar uma repetição (duplicata)"
                        className="ml-2 whitespace-nowrap text-xs text-signal underline-offset-4 hover:underline"
                      >
                        Repetir
                      </button>
                    )}
                  </td>
                </tr>
                {repsDoRato.map((rep) => {
                  const cols = (rep.leituras?.colunas ?? {}) as Record<string, unknown>;
                  return (
                    <tr
                      key={`${rato}-rep${rep.numero}`}
                      className="border-b border-rule/40 bg-paper-raised text-ink-soft"
                    >
                      <td className="py-1 pr-3 font-mono text-xs whitespace-nowrap">
                        ↳ {rato} · rep. {rep.numero}
                      </td>
                      {temLevas && <td />}
                      <td className="py-1 pr-3 text-xs">repetição</td>
                      {colunas.map((c) => (
                        <td key={c.key} className="py-1 pr-2 font-mono text-xs tabular-nums">
                          {cols[c.key] == null ? "—" : String(cols[c.key])}
                        </td>
                      ))}
                      {config.familia !== "simples" && (
                        <td className="py-1 pr-2 font-mono text-xs tabular-nums">
                          {fmt(rep.valor_calculado, config.familia === "curva" ? 3 : 4)}
                        </td>
                      )}
                      <td className="py-1 pl-2 text-xs">{rep.motivo ?? "—"}</td>
                    </tr>
                  );
                })}
                {rascunho && (
                  <tr className="border-b border-signal/30 bg-signal/[0.04]">
                    <td className="py-1.5 pr-3 font-mono text-xs whitespace-nowrap text-signal">
                      ↳ {rato} · rep. {Math.max(1, ...repsDoRato.map((x) => x.numero)) + 1}
                    </td>
                    {temLevas && <td />}
                    <td className="py-1.5 pr-3 text-xs text-ink-soft">nova repetição</td>
                    {colunas.map((c) => (
                      <td key={c.key} className="py-1.5 pr-2 align-top">
                        <input
                          type="text"
                          inputMode="decimal"
                          aria-label={`Repetição do rato ${rato}, ${c.label}`}
                          placeholder={c.key === "dil" ? "1" : undefined}
                          value={rascunho.cols[c.key] ?? ""}
                          onChange={(e) => setCelulaRep(rato, c.key, e.target.value)}
                          onBlur={() => {
                            if (!c.absorbancia) return;
                            const v = absReal(rascunho.cols[c.key] ?? "");
                            if (!Number.isNaN(v)) setCelulaRep(rato, c.key, v.toFixed(3));
                          }}
                          className={`${INPUT_SM} w-20`}
                        />
                      </td>
                    ))}
                    {config.familia !== "simples" && (
                      <td className="py-1.5 pr-2 font-mono text-xs tabular-nums text-ink">
                        {colunas.every((c) => (rascunho.cols[c.key] ?? "").trim() !== "" || c.key === "dil")
                          ? fmt(valorDoRato(rato, rascunho.cols), config.familia === "curva" ? 3 : 4)
                          : "—"}
                      </td>
                    )}
                    <td className="py-1.5 pl-2 align-top">
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          value={rascunho.motivo}
                          onChange={(e) =>
                            setRascunhos((p) => ({
                              ...p,
                              [rato]: { ...p[rato], motivo: e.target.value },
                            }))
                          }
                          placeholder="motivo (ex.: leitura instável)"
                          className={`${INPUT_SM} w-44`}
                        />
                        <button
                          type="button"
                          onClick={() => gravarRepeticao(rato)}
                          disabled={salvandoRep === rato}
                          className="rounded border border-signal px-2 py-0.5 text-xs text-signal hover:bg-signal/10 disabled:opacity-50"
                        >
                          {salvandoRep === rato ? "Salvando..." : "Gravar repetição"}
                        </button>
                        <button
                          type="button"
                          onClick={() => fecharRascunho(rato)}
                          className="text-xs text-ink-soft hover:underline"
                        >
                          Cancelar
                        </button>
                      </div>
                      {erroRep[rato] && (
                        <span className="mt-0.5 block text-[11px] text-alerta">{erroRep[rato]}</span>
                      )}
                    </td>
                  </tr>
                )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      {config.familia === "simples" && (
        <p className="mt-3 max-w-2xl text-xs leading-relaxed text-ink-soft">
          Registre apenas as absorbâncias brutas (amostra e brancos, sem
          subtrair). A subtração dos brancos, a normalização por proteína e o
          fator de diluição são aplicados depois, na análise dos dados (R) — a
          plataforma não fecha um valor final aqui.
        </p>
      )}

      {podeRegistrar && (
        <div className="mt-4 space-y-1">
          <p className="max-w-2xl text-xs leading-relaxed text-ink-soft">
            Digite a leitura e aperte Enter (ou o ✓): a célula é gravada,
            travada, e o cursor vai para a próxima. Só o que foi confirmado fica
            salvo, e depois de gravado não dá para alterar.
          </p>
          {mensagem && <p className="text-sm text-alerta">{mensagem}</p>}
        </div>
      )}

      {/* Curva cinética por rato (CAT/SOD) — pra ver o decaimento */}
      {ehCinetico && ratosComCurva.length > 0 && (
        <div className="mt-10">
          <p className="mb-2 text-xs text-ink-soft font-medium">
            Curva cinética por rato (absorbância × tempo)
          </p>
          <p className="mb-3 text-xs text-ink-soft">
            Cada linha é um rato. Serve para ver se a reação está{" "}
            {config.familia === "cat" ? "decaindo" : "variando"} de forma
            consistente — uma linha muito fora do padrão indica amostra a
            refazer.
          </p>
          <div className="h-72 w-full rounded border border-rule bg-paper-raised p-2">
            <ResponsiveContainer>
              <LineChart data={dadosCinetica}>
                <CartesianGrid stroke="var(--color-rule)" />
                <XAxis
                  dataKey="tempo"
                  type="number"
                  stroke="var(--color-ink-soft)"
                  tick={{ fontSize: 11 }}
                  label={{ value: "segundos", position: "insideBottom", offset: -4, fontSize: 11 }}
                />
                <YAxis stroke="var(--color-ink-soft)" tick={{ fontSize: 11 }} />
                <Tooltip
                  contentStyle={{
                    background: "var(--color-paper-raised)",
                    border: "1px solid var(--color-rule)",
                    borderRadius: 4,
                    fontSize: 12,
                  }}
                />
                {ratosComCurva.map((r) => (
                  <Line
                    key={r.numero}
                    type="monotone"
                    dataKey={`r${r.numero}`}
                    name={`Rato ${r.numero}`}
                    stroke="var(--color-absorbance)"
                    strokeOpacity={0.5}
                    dot={false}
                    connectNulls
                  />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

      {/* Visão geral por grupo */}
      <GraficoGrupos roster={roster} valorDoRato={valorDoRato} />
    </div>
  );
}

function GraficoGrupos({
  roster,
  valorDoRato,
}: {
  roster: RatoDoRoster[];
  valorDoRato: (rato: string) => number | null;
}) {
  const dados = roster
    .map((r) => {
      const v = valorDoRato(String(r.numero));
      return v === null ? null : { grupo: r.grupoNome, valor: v };
    })
    .filter((d): d is { grupo: string; valor: number } => d !== null);

  if (dados.length < 2) return null;

  return (
    <div className="mt-10">
      <p className="mb-2 text-xs text-ink-soft font-medium">
        Valores por grupo (visão geral)
      </p>
      <div className="h-64 w-full rounded border border-rule bg-paper-raised p-2">
        <ResponsiveContainer>
          <ComposedChart data={dados}>
            <CartesianGrid stroke="var(--color-rule)" />
            <XAxis
              dataKey="grupo"
              type="category"
              allowDuplicatedCategory={true}
              stroke="var(--color-ink-soft)"
              tick={{ fontSize: 11 }}
            />
            <YAxis dataKey="valor" type="number" stroke="var(--color-ink-soft)" tick={{ fontSize: 11 }} />
            <Tooltip
              contentStyle={{
                background: "var(--color-paper-raised)",
                border: "1px solid var(--color-rule)",
                borderRadius: 4,
                fontSize: 12,
              }}
            />
            <Scatter dataKey="valor" fill="var(--color-absorbance)" />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

function PainelSessao({
  titulo,
  children,
}: {
  titulo: string;
  children: React.ReactNode;
}) {
  return (
    <div className="mb-6 rounded border border-rule bg-paper-raised p-4">
      <p className="mb-2 text-xs text-ink-soft font-medium">
        {titulo}
      </p>
      {children}
    </div>
  );
}

function AvisoQC({ ok, config }: { ok: boolean; config: ConfigTeste }) {
  if (!config.qc) return null;
  return (
    <p
      className={`mt-2 text-xs ${
        ok ? "text-sucesso" : "text-alerta"
      }`}
    >
      {ok
        ? "Dentro do padrão do manual."
        : `Fora do padrão (esperado ${config.qc.min}–${config.qc.max}). ${config.qc.dica}`}
    </p>
  );
}

// Branco do reagente da sessão (tubo/poço sem amostra): uma leitura só. O
// branco DA AMOSTRA é por rato e fica na tabela principal.
function PainelBrancos({
  config,
  valor,
  confirmado,
  erro,
  confirmando,
  podeRegistrar,
  onChange,
  onBlur,
  onConfirmar,
}: {
  config: ConfigTeste;
  valor: string;
  confirmado: boolean;
  erro: string | null;
  confirmando: boolean;
  podeRegistrar: boolean;
  onChange: (v: string) => void;
  onBlur: () => void;
  onConfirmar: () => void;
}) {
  const br = config.brancoReagente;
  if (!br) return null;
  const temBrancoAmostra = (config.camposBrutos ?? []).some(
    (c) => c.chave === "abs_branco_amostra"
  );
  const v = absReal(valor);
  return (
    <PainelSessao titulo="Brancos da sessão">
      <p className="mb-2 text-xs text-ink-soft">
        <span className="text-ink">{br.rotulo}</span>. Uma leitura por rodada,
        vale para todos os ratos.
        {temBrancoAmostra &&
          " O branco da amostra é um por rato — fica na coluna própria da tabela abaixo."}
      </p>
      <div className="flex items-center gap-1 text-xs text-ink-soft">
        <input
          type="text"
          inputMode="decimal"
          aria-label={br.rotulo}
          value={valor}
          onChange={(e) => onChange(e.target.value)}
          onBlur={onBlur}
          disabled={!podeRegistrar || confirmado}
          className={`${INPUT_SM} w-20`}
        />
        {confirmado ? (
          <span title="confirmado" className="text-sucesso">
            ✓
          </span>
        ) : (
          podeRegistrar && (
            <button
              type="button"
              title="confirmar branco do reagente"
              onClick={onConfirmar}
              disabled={confirmando}
              className="rounded border border-rule px-1 text-xs leading-none text-ink-soft transition-colors hover:border-signal hover:text-signal disabled:opacity-50"
            >
              ✓
            </button>
          )
        )}
      </div>
      {erro && <p className="mt-1 text-[10px] text-alerta">{erro}</p>}
      {br.max !== undefined && !Number.isNaN(v) && (
        <p className="mt-2 text-xs">
          {v <= br.max ? (
            <span className="text-sucesso">
              Dentro do padrão (≤ {br.max.toFixed(3).replace(".", ",")}).
            </span>
          ) : (
            <span className="text-alerta">
              Acima de {br.max.toFixed(3).replace(".", ",")}. {br.dica}
            </span>
          )}
        </p>
      )}
    </PainelSessao>
  );
}
