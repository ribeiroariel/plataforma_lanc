"use client";

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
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
  salvarControlesSessao,
  salvarIntervaloControle,
  type ControleSessao,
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

/** Uma célula confirmada na tela e ainda não aceita pelo servidor. */
type Envio = Parameters<typeof confirmarCelulaServer>[0] & {
  /** Controle usado no cálculo (SOD/CAT), para mostrar no rato fechado. */
  controle: { n: number; valor: number | null } | null;
};

/** O que fica guardado no aparelho (localStorage) enquanto não vai ao banco. */
type Guardado = {
  fila?: Envio[];
  linhas?: Record<string, Record<string, string>>;
  obs?: Record<string, string>;
  curva?: Record<string, string>;
  controleSod?: Record<string, string>;
  qcCat?: string;
  brancoReag?: string;
  repeticoes?: Record<string, RascunhoRepeticao>;
};

const SEM_CONEXAO = "Sem conexão com o servidor — não foi salvo. Tente de novo.";

/** Server action que não chega ao servidor lança; vira um erro comum da tela. */
function semConexao(): { erro: string } {
  return { erro: SEM_CONEXAO };
}

const preenchidos = (o: Record<string, string>) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v.trim() !== ""));

type Props = {
  projetoId: string;
  projetoTesteId: string;
  /** Dono do rascunho local: computador do lab é compartilhado. */
  usuarioId: string;
  statusAtual: "pendente" | "concluido";
  config: ConfigTeste;
  roster: RatoDoRoster[];
  resultadosExistentes: Resultado[];
  /** Branco do reagente já confirmado nesta designação ({ r1, r2, ... }). */
  brancoReagenteSalvo: Record<string, string>;
  /** Repetições (duplicatas) de amostra já gravadas. */
  repeticoesExistentes: Repeticao[];
  /** Controles da sessão já gravados (SOD/CAT), na ordem em que foram lidos. */
  controlesSalvos?: ControleSessao[];
  /** A cada quantas amostras repetir o controle (definido pelo dono do teste). */
  intervaloControleSalvo?: number | null;
  podeDefinirIntervalo?: boolean;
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

/** Fator de diluição: "1" → 1, "10" → 10, "1:50" → 50, vazio → 1. */
function fatorDiluicao(bruto: string | undefined): number {
  const t = (bruto ?? "").trim().replace(",", ".");
  const razao = t.match(/^(\d+(?:\.\d+)?)\s*[:/]\s*(\d+(?:\.\d+)?)$/);
  if (razao) {
    const a = Number(razao[1]);
    const b = Number(razao[2]);
    return a > 0 && b > 0 ? b / a : 1;
  }
  const v = parseFloat(t);
  return Number.isFinite(v) && v > 0 ? v : 1;
}

function fmt(v: number | null, casas = 4) {
  if (v === null || Number.isNaN(v)) return "—";
  return v.toFixed(casas);
}

export default function RegistroResultado({
  projetoId,
  projetoTesteId,
  usuarioId,
  statusAtual,
  config,
  roster,
  resultadosExistentes,
  brancoReagenteSalvo,
  repeticoesExistentes,
  controlesSalvos = [],
  intervaloControleSalvo = null,
  podeDefinirIntervalo = false,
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
  // Controles repetidos ao longo da sessão (SOD/CAT): lista gravada em
  // projeto_testes.controles_sessao. O último é o que está valendo; cada rato
  // guarda o número do controle com que foi calculado. Testes antigos (antes
  // da lista) têm o controle só dentro da sessão dos ratos: vira o controle 1.
  const usaControles = config.familia === "sod" || config.familia === "cat";
  const [controles, setControles] = useState<ControleSessao[]>(() => {
    if (controlesSalvos.length > 0) return controlesSalvos;
    if (config.familia === "sod" && sessaoSalva.controle) {
      const leit = paraTexto(sessaoSalva.controle);
      const v = typeof sessaoSalva.controle_slope_min === "number" ? sessaoSalva.controle_slope_min : null;
      return [{ n: 1, leituras: leit, valor: v, ok: v === null || !config.qc ? null : v >= config.qc.min && v <= config.qc.max, lido_em: "" }];
    }
    if (config.familia === "cat" && typeof sessaoSalva.qc_h2o2 === "number") {
      const v = sessaoSalva.qc_h2o2;
      return [{ n: 1, leituras: { abs: v.toFixed(3) }, valor: v, ok: !config.qc ? null : v >= config.qc.min && v <= config.qc.max, lido_em: "" }];
    }
    return [];
  });
  const ativo = controles.length > 0 ? controles[controles.length - 1] : null;
  // Rascunho do PRÓXIMO controle (ainda não gravado).
  const [qcCat, setQcCat] = useState("");
  const [controleSod, setControleSod] = useState<Record<string, string>>({});
  const [gravandoCtrl, setGravandoCtrl] = useState(false);
  const [erroCtrl, setErroCtrl] = useState<string | null>(null);
  const [intervaloCtrl, setIntervaloCtrl] = useState(intervaloControleSalvo ?? 10);
  const [intervaloMsg, setIntervaloMsg] = useState<string | null>(null);
  async function mudarIntervalo(n: number) {
    const anterior = intervaloCtrl;
    setIntervaloCtrl(n);
    setIntervaloMsg(null);
    const r = await salvarIntervaloControle({ projetoId, projetoTesteId, intervalo: n });
    if ("erro" in r) {
      setIntervaloCtrl(anterior);
      setIntervaloMsg(r.erro);
    } else setIntervaloMsg("Salvo — vale para todos que registram este teste.");
  }
  // Controle usado por cada rato já fechado: número e valor.
  const [ctrlDoRato, setCtrlDoRato] = useState<Record<string, { n: number; valor: number | null }>>(() => {
    const m: Record<string, { n: number; valor: number | null }> = {};
    for (const r of resultadosExistentes) {
      if (!r.confirmado) continue;
      const se = (r.leituras?.sessao ?? {}) as Record<string, unknown>;
      const n = typeof se.controle_n === "number" ? se.controle_n : typeof se.qc_n === "number" ? se.qc_n : 1;
      const valor =
        typeof se.controle_slope_min === "number" ? se.controle_slope_min : typeof se.qc_h2o2 === "number" ? se.qc_h2o2 : null;
      if (valor !== null || usaControles) m[r.rato] = { n, valor };
    }
    return m;
  });
  const [curva, setCurva] = useState<Record<string, string>>(() => paraTexto(sessaoSalva.curva));
  const [fechando, setFechando] = useState<string | null>(null);

  const [status, setStatus] = useState(statusAtual);
  // Fila de envio: confirmar põe a célula aqui (travada, com ⏳) e o envio roda
  // em segundo plano, uma de cada vez e na ordem. Sem internet, a fila espera.
  const [fila, setFila] = useState<Envio[]>([]);
  const filaRef = useRef<Envio[]>([]);
  const enviandoRef = useRef(false);
  const [semServidor, setSemServidor] = useState(false);
  // Espelhos do que já foi gravado, para o envio não depender da tela antiga.
  const confirmadasRef = useRef(confirmadas);
  const confirmadosRef = useRef(confirmados);
  // Rascunho no aparelho: só começa a gravar depois de ler o que havia lá.
  const chaveLocal = `lanc:registro:${projetoTesteId}:${usuarioId}`;
  const [restaurado, setRestaurado] = useState(false);
  const [falhaLocal, setFalhaLocal] = useState(false);
  const [alterandoStatus, setAlterandoStatus] = useState(false);
  const [mensagem, setMensagem] = useState<string | null>(null);
  const [erroCelula, setErroCelula] = useState<Record<string, string>>({});
  // Aviso já mostrado para a célula: o 2º clique/Enter confirma mesmo assim.
  const [avisoCelula, setAvisoCelula] = useState<Record<string, string>>({});

  const editavel = (rato: string) => podeRegistrar && !confirmados.has(rato);
  const celulaConfirmada = (rato: string, key: string) =>
    confirmados.has(rato) || (confirmadas[rato]?.has(key) ?? false);
  const celulaNaFila = (rato: string, key: string) =>
    fila.some((e) => e.rato === rato && e.colKey === key);
  const celulaEditavel = (rato: string, key: string) =>
    podeRegistrar && !celulaConfirmada(rato, key) && !celulaNaFila(rato, key);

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
          // não sobrescreve célula confirmada nem a que está sendo enviada
          if (confirmadas[rato]?.has(k) || celulaNaFila(rato, k)) continue;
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
    }).catch(semConexao);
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
  const qcCatOk = config.familia === "cat" ? ativo?.ok ?? null : null;
  const controleSodSlopeMin = config.familia === "sod" ? ativo?.valor ?? null : null;
  const qcSodOk = config.familia === "sod" ? ativo?.ok ?? null : null;

  // Prévia do controle que está sendo digitado (rascunho).
  const valorRascunhoCtrl = useMemo(() => {
    if (config.familia === "sod") return slopeMinLinha(TEMPOS_SOD, controleSod);
    if (config.familia === "cat") {
      const v = absReal(qcCat);
      return Number.isNaN(v) ? null : v;
    }
    return null;
  }, [config.familia, controleSod, qcCat]);
  const okRascunhoCtrl =
    valorRascunhoCtrl === null || !config.qc
      ? null
      : valorRascunhoCtrl >= config.qc.min && valorRascunhoCtrl <= config.qc.max;

  const usadosPorControle = useMemo(() => {
    const m = new Map<number, number>();
    for (const c of Object.values(ctrlDoRato)) m.set(c.n, (m.get(c.n) ?? 0) + 1);
    return m;
  }, [ctrlDoRato]);
  const usadosComAtivo = ativo ? usadosPorControle.get(ativo.n) ?? 0 : 0;
  const pendentesTabela = roster.filter((r) => !confirmados.has(String(r.numero))).length;
  const hora = (iso: string) =>
    iso ? new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) : "";

  async function gravarControle() {
    setErroCtrl(null);
    if (valorRascunhoCtrl === null) {
      setErroCtrl(config.familia === "sod" ? "Preencha as 5 leituras do controle." : "Preencha a absorbância do meio.");
      return;
    }
    const leituras =
      config.familia === "sod"
        ? Object.fromEntries(TEMPOS_SOD.map((t) => [`t${t}`, absReal(controleSod[`t${t}`] ?? "").toFixed(3)]))
        : { abs: valorRascunhoCtrl.toFixed(3) };
    const novo: ControleSessao = {
      n: (ativo?.n ?? 0) + 1,
      leituras,
      valor: valorRascunhoCtrl,
      ok: okRascunhoCtrl,
      lido_em: new Date().toISOString(),
    };
    const lista = [...controles, novo];
    setGravandoCtrl(true);
    const r = await salvarControlesSessao({ projetoId, projetoTesteId, controles: lista }).catch(semConexao);
    setGravandoCtrl(false);
    if ("erro" in r && !r.erro.startsWith("Falta rodar")) {
      setErroCtrl(r.erro);
      return;
    }
    // Sem a migração, o controle vale só nesta tela (cada rato ainda guarda o
    // controle usado na própria sessão) — avisa, mas não trava o registro.
    if ("erro" in r) setErroCtrl(r.erro + " O controle vale nesta tela, mas a lista não fica salva.");
    setControles(lista);
    setControleSod({});
    setQcCat("");
  }

  async function removerUltimoControle() {
    if (!ativo || usadosComAtivo > 0) return;
    setErroCtrl(null);
    const lista = controles.slice(0, -1);
    setGravandoCtrl(true);
    const r = await salvarControlesSessao({ projetoId, projetoTesteId, controles: lista }).catch(semConexao);
    setGravandoCtrl(false);
    if ("erro" in r) {
      setErroCtrl(r.erro);
      return;
    }
    setControleSod(config.familia === "sod" ? ativo.leituras : {});
    setQcCat(config.familia === "cat" ? ativo.leituras.abs ?? "" : "");
    setControles(lista);
  }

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
      // Rato já fechado: usa o controle do bloco dele, não o mais novo.
      const ctrl = ctrlDoRato[rato]?.valor ?? controleSodSlopeMin;
      if (s === null || !ctrl || ctrl <= 0) return null;
      return (1 - s / ctrl) * 100;
    }
    if (config.familia === "curva") {
      const abs = absReal(linha.abs ?? "");
      const dil = fatorDiluicao(linha.dil);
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
    if (config.familia === "cat") {
      sessao.qc_h2o2 = ativo?.valor ?? null;
      sessao.qc_n = ativo?.n ?? null;
    }
    if (config.familia === "sod") {
      sessao.controle = ativo?.leituras ?? {};
      sessao.controle_slope_min = controleSodSlopeMin;
      sessao.controle_n = ativo?.n ?? null;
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

  function mudarFila(f: (p: Envio[]) => Envio[]) {
    filaRef.current = f(filaRef.current);
    setFila(filaRef.current);
  }

  function marcarGravada(rato: string, key: string) {
    confirmadasRef.current = {
      ...confirmadasRef.current,
      [rato]: new Set(confirmadasRef.current[rato]).add(key),
    };
    setConfirmadas(confirmadasRef.current);
  }

  function marcarFechado(rato: string) {
    confirmadosRef.current = new Set(confirmadosRef.current).add(rato);
    setConfirmados(confirmadosRef.current);
  }

  // Envia a fila, uma célula por vez. Se o servidor não responder, para e
  // deixa tudo na fila (tenta de novo ao voltar a internet e a cada 20 s).
  async function enviarFila() {
    if (enviandoRef.current || !podeRegistrar) return;
    enviandoRef.current = true;
    let gravou = false;
    try {
      while (filaRef.current.length > 0) {
        const { controle, ...dados } = filaRef.current[0];
        const { rato, colKey } = dados;
        const chave = `${rato}:${colKey}`;
        // Só fecha o rato se as outras células dele chegaram mesmo ao banco
        // (uma anterior pode ter sido recusada).
        const gravadas = confirmadasRef.current[rato];
        const completa =
          dados.completa &&
          colunas.every((c) => c.key === colKey || gravadas?.has(c.key));
        let res: Awaited<ReturnType<typeof confirmarCelulaServer>>;
        try {
          res = await confirmarCelulaServer({ ...dados, completa });
        } catch {
          setSemServidor(true);
          break;
        }
        setSemServidor(false);
        mudarFila((p) => p.slice(1));
        if ("erro" in res) {
          const { erro, salvo } = res;
          setErroCelula((p) => ({ ...p, [chave]: erro }));
          if (salvo !== undefined) {
            // Vale o que já está no banco. O valor calculado dos envios deste
            // rato usou o número antigo: não fecha sozinho, a pessoa confere.
            setCelula(rato, colKey, salvo);
            marcarGravada(rato, colKey);
            mudarFila((p) => p.map((e) => (e.rato === rato ? { ...e, completa: false } : e)));
          }
          if (res.ratoFechado) marcarFechado(rato);
          continue;
        }
        gravou = true;
        marcarGravada(rato, colKey);
        if (completa || res.ratoFechado) {
          marcarFechado(rato);
          if (controle) setCtrlDoRato((p) => ({ ...p, [rato]: controle }));
        }
      }
    } finally {
      enviandoRef.current = false;
    }
    if (gravou) void atualizarTempo(confirmadosRef.current);
  }

  // Confirma UMA célula: normaliza o valor, trava e põe na fila de envio.
  // Se for a última célula que faltava na linha, fecha também o valor
  // calculado e marca o rato inteiro como confirmado.
  function confirmarCelula(rato: string, col: Coluna) {
    const chave = `${rato}:${col.key}`;
    // Enter duas vezes, ou Enter + clique: a célula já foi.
    if (
      confirmadosRef.current.has(rato) ||
      confirmadasRef.current[rato]?.has(col.key) ||
      filaRef.current.some((e) => e.rato === rato && e.colKey === col.key)
    )
      return;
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

    const jaConf = new Set(confirmadasRef.current[rato]).add(col.key);
    for (const e of filaRef.current) if (e.rato === rato) jaConf.add(e.colKey);
    // A diluição também precisa de confirmação (Enter em branco = 1): fechar só
    // com a absorbância travava o rato com diluição 1 antes de a pessoa digitar
    // a dela. Quem pula a diluição vê o rato no aviso "Fechar rato" acima.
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
              : "Grave o controle da sessão (acima) para fechar o valor.",
        }));
        return;
      }
      dentro = qcSessaoOk;
    }

    const r = roster.find((x) => String(x.numero) === rato);
    if (!r) return;

    mudarFila((p) => [
      ...p,
      {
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
        controle: usaControles && ativo ? { n: ativo.n, valor: ativo.valor } : null,
      },
    ]);
    setAvisoCelula((p) => ({ ...p, [chave]: "" }));
    focarProxima(rato, col.key);
    void enviarFila();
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

  // Digitado e ainda não confirmado: fica só no rascunho deste aparelho.
  const temNaoConfirmado = useMemo(
    () =>
      Object.entries(linhas).some(([rato, cols]) =>
        Object.entries(cols).some(
          ([k, v]) => String(v).trim() !== "" && !(confirmadas[rato]?.has(k) ?? false) && !confirmados.has(rato)
        )
      ),
    [linhas, confirmadas, confirmados]
  );
  // Avisa antes de sair só quando há leitura a caminho do banco (ou quando o
  // navegador não deixa guardar o rascunho e sair perderia o que foi digitado).
  const avisarSaida = fila.length > 0 || (falhaLocal && temNaoConfirmado);
  useEffect(() => {
    if (!avisarSaida) return;
    const aviso = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", aviso);
    return () => window.removeEventListener("beforeunload", aviso);
  }, [avisarSaida]);

  // Rato com todas as leituras já gravadas mas sem o valor fechado (ficou
  // preso pelo bug da curva não recarregada): fecha agora com a sessão atual.
  const ratosPresos = roster
    .map((r) => String(r.numero))
    .filter(
      (rato) =>
        !confirmados.has(rato) &&
        !fila.some((e) => e.rato === rato) &&
        colunas.every(
          (c) =>
            confirmadas[rato]?.has(c.key) ||
            (c.key === "dil" && (linhas[rato]?.dil ?? "").trim() === "")
        )
    );

  async function fechar(rato: string) {
    const valorCalc = valorDoRato(rato);
    if (valorCalc === null && config.familia !== "simples") {
      setErroCelula((p) => ({
        ...p,
        [`${rato}:fechar`]:
          config.familia === "curva"
            ? "Preencha a curva padrão acima primeiro."
            : "Grave o controle da sessão (acima) primeiro.",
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
    }).catch(semConexao);
    setFechando(null);
    if ("erro" in res) {
      setErroCelula((p) => ({ ...p, [`${rato}:fechar`]: res.erro }));
      return;
    }
    marcarFechado(rato);
    if (usaControles && ativo) {
      setCtrlDoRato((p) => ({ ...p, [rato]: { n: ativo.n, valor: ativo.valor } }));
    }
    void atualizarTempo(confirmadosRef.current);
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
    }).catch(semConexao);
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

  // --- Rascunho no aparelho ---
  // Ao abrir: devolve o que ficou digitado (só onde o banco ainda não tem
  // valor) e retoma a fila de envio.
  function restaurarLocal() {
    let g: Guardado = {};
    try {
      g = JSON.parse(localStorage.getItem(chaveLocal) ?? "{}") ?? {};
    } catch {
      setFalhaLocal(true);
    }
    const gravada = (rato: string, key: string) =>
      confirmadosRef.current.has(rato) || (confirmadasRef.current[rato]?.has(key) ?? false);
    // O que o banco já tem sai da fila: o envio chegou, só a resposta se perdeu.
    const filaSalva = (g.fila ?? []).filter((e) => !gravada(e.rato, e.colKey));
    if (filaSalva.length > 0) mudarFila(() => filaSalva);
    const celulas: [string, string, string][] = filaSalva.map((e) => [e.rato, e.colKey, e.valor]);
    if (podeRegistrar) {
      for (const [rato, cols] of Object.entries(g.linhas ?? {}))
        for (const [k, v] of Object.entries(cols)) if (!gravada(rato, k)) celulas.push([rato, k, v]);
      const soVazios = (salvo?: Record<string, string>) => (p: Record<string, string>) => ({
        ...(salvo ?? {}),
        ...preenchidos(p),
      });
      setObs(soVazios(g.obs));
      setCurva(soVazios(g.curva));
      setControleSod(soVazios(g.controleSod));
      setQcCat((p) => p || (g.qcCat ?? ""));
      setBrancoReag((p) => p || (g.brancoReag ?? ""));
      setRascunhos((p) => ({ ...(g.repeticoes ?? {}), ...p }));
    }
    for (const [rato, k, v] of celulas) setCelula(rato, k, v);
    setRestaurado(true);
    void enviarFila();
  }
  useEffect(() => {
    const t = setTimeout(restaurarLocal, 0);
    return () => clearTimeout(t);
    // Só na montagem.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A cada mudança: guarda o que ainda não está no banco. Quem só consulta o
  // teste (ou um teste encerrado) não mexe no que está guardado.
  useEffect(() => {
    if (!restaurado || !podeRegistrar) return;
    const naoGravadas: Record<string, Record<string, string>> = {};
    for (const [rato, cols] of Object.entries(linhas)) {
      if (confirmados.has(rato)) continue;
      const faltam = Object.fromEntries(
        Object.entries(preenchidos(cols)).filter(([k]) => !confirmadas[rato]?.has(k))
      );
      if (Object.keys(faltam).length > 0) naoGravadas[rato] = faltam;
    }
    const g: Guardado = {
      fila,
      linhas: naoGravadas,
      obs: Object.fromEntries(Object.entries(preenchidos(obs)).filter(([rato]) => !confirmados.has(rato))),
      curva: preenchidos(curva),
      controleSod: preenchidos(controleSod),
      qcCat,
      brancoReag: brancoReagConf ? "" : brancoReag,
      repeticoes: rascunhos,
    };
    const vazio = Object.values(g).every((v) => Object.keys(v).length === 0);
    let falhou = false;
    try {
      if (vazio) localStorage.removeItem(chaveLocal);
      else localStorage.setItem(chaveLocal, JSON.stringify(g));
    } catch {
      falhou = true;
    }
    if (falhou !== falhaLocal) setTimeout(() => setFalhaLocal(falhou), 0);
  }, [
    restaurado, podeRegistrar, chaveLocal, falhaLocal, linhas, confirmados, confirmadas, fila, obs,
    curva, controleSod, qcCat, brancoReag, brancoReagConf, rascunhos,
  ]);

  // Reenvio: quando a internet volta e, por garantia, a cada 20 s.
  const enviarFilaRef = useRef(enviarFila);
  useEffect(() => {
    enviarFilaRef.current = enviarFila;
  });
  const temFila = fila.length > 0;
  useEffect(() => {
    if (!temFila) return;
    const tentar = () => void enviarFilaRef.current();
    window.addEventListener("online", tentar);
    const t = setInterval(tentar, 20_000);
    return () => {
      window.removeEventListener("online", tentar);
      clearInterval(t);
    };
  }, [temFila]);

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

      <div aria-live="polite" className="mb-4 text-xs empty:hidden">
        {fila.length > 0 && !podeRegistrar ? (
          <p className="rounded border border-alerta/40 bg-alerta/[0.06] p-3 text-alerta">
            Este teste não aceita mais registro, e estas leituras confirmadas neste aparelho não
            chegaram ao site:{" "}
            {fila
              .map((e) => `rato ${e.rato}, ${colunas.find((c) => c.key === e.colKey)?.label ?? e.colKey}: ${e.valor}`)
              .join("; ")}
            . Anote antes de limpar o navegador.
          </p>
        ) : fila.length > 0 && semServidor ? (
          <p className="rounded border border-reagent/40 bg-reagent/[0.07] p-3 text-ink">
            {fila.length === 1 ? "1 leitura aguardando" : `${fila.length} leituras aguardando`} conexão.
            Está tudo guardado neste aparelho e será enviado sozinho. Se a internet já voltou e o
            aviso continua, recarregue a página.{" "}
            <button
              type="button"
              onClick={() => void enviarFila()}
              className="text-signal underline-offset-4 hover:underline"
            >
              Enviar agora
            </button>
          </p>
        ) : falhaLocal && podeRegistrar ? (
          <p className="text-alerta">
            Este navegador não deixa guardar rascunho: o que não for confirmado se perde ao sair.
          </p>
        ) : temNaoConfirmado && restaurado && podeRegistrar && fila.length === 0 ? (
          <p className="text-ink-soft">
            Rascunho salvo neste aparelho. Confirme com ✓ ou Enter para gravar no site.
          </p>
        ) : null}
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

      {usaControles && config.qc && (
        <PainelControles
          familia={config.familia as "sod" | "cat"}
          qc={config.qc}
          controles={controles}
          usados={usadosPorControle}
          usadosComAtivo={usadosComAtivo}
          pendentes={pendentesTabela}
          intervalo={intervaloCtrl}
          onIntervalo={mudarIntervalo}
          podeDefinirIntervalo={podeDefinirIntervalo}
          intervaloDefinido={intervaloControleSalvo !== null}
          intervaloMsg={intervaloMsg}
          podeRegistrar={podeRegistrar}
          rascunhoSod={controleSod}
          onRascunhoSod={(k, v) => setControleSod((p) => ({ ...p, [k]: v }))}
          onBlurSod={(k) => normalizarSessao(controleSod, setControleSod, k)}
          rascunhoCat={qcCat}
          onRascunhoCat={setQcCat}
          onBlurCat={() => {
            const v = absReal(qcCat);
            if (!Number.isNaN(v)) setQcCat(v.toFixed(3));
          }}
          valorRascunho={valorRascunhoCtrl}
          okRascunho={okRascunhoCtrl}
          gravando={gravandoCtrl}
          erro={erroCtrl}
          onGravar={gravarControle}
          onRemoverUltimo={removerUltimoControle}
          hora={hora}
        />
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
            {config.familia === "curva" ? " (falta a curva padrão ou a diluição; em branco, a diluição conta como 1)" : config.familia !== "simples" ? " (faltava o controle da sessão)" : ""}.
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
                            ) : celulaNaFila(rato, c.key) ? (
                              <span
                                title={semServidor ? "aguardando internet" : "salvando"}
                                className="text-xs text-reagent"
                              >
                                ⏳
                              </span>
                            ) : (
                              <button
                                type="button"
                                title="confirmar célula"
                                onClick={() => confirmarCelula(rato, c)}
                                className="rounded border border-rule px-1 text-xs leading-none text-ink-soft transition-colors hover:border-signal hover:text-signal"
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
                      {travado && usaControles && controles.length > 1 && ctrlDoRato[rato] && (
                        <span
                          className="ml-1 rounded bg-ink/5 px-1 text-[10px] text-ink-soft"
                          title={`Calculado com o controle ${ctrlDoRato[rato].n}`}
                        >
                          C{ctrlDoRato[rato].n}
                        </span>
                      )}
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
            travada, e o cursor vai para a próxima. Depois de gravado não dá para
            alterar. O que ainda não foi confirmado fica guardado só neste aparelho.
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

// Controles da sessão (SOD: pirogalol sem amostra; CAT: meio com H₂O₂ sem
// amostra), lidos no início e repetidos a cada N amostras. Cada amostra é
// calculada com o controle que estava valendo quando foi registrada.
function PainelControles(p: {
  familia: "sod" | "cat";
  qc: NonNullable<ConfigTeste["qc"]>;
  controles: ControleSessao[];
  usados: Map<number, number>;
  usadosComAtivo: number;
  pendentes: number;
  intervalo: number;
  onIntervalo: (n: number) => void;
  podeDefinirIntervalo: boolean;
  intervaloDefinido: boolean;
  intervaloMsg: string | null;
  podeRegistrar: boolean;
  rascunhoSod: Record<string, string>;
  onRascunhoSod: (k: string, v: string) => void;
  onBlurSod: (k: string) => void;
  rascunhoCat: string;
  onRascunhoCat: (v: string) => void;
  onBlurCat: () => void;
  valorRascunho: number | null;
  okRascunho: boolean | null;
  gravando: boolean;
  erro: string | null;
  onGravar: () => void;
  onRemoverUltimo: () => void;
  hora: (iso: string) => string;
}) {
  const { qc, controles } = p;
  const ativo = controles.length > 0 ? controles[controles.length - 1] : null;
  const anterior = controles.length > 1 ? controles[controles.length - 2] : null;
  const nome = p.familia === "sod" ? "controle (pirogalol sem amostra)" : "controle do meio (H₂O₂ sem amostra)";
  const precisaNovo = ativo !== null && p.usadosComAtivo >= p.intervalo && p.pendentes > 0;
  const casas = p.familia === "sod" ? 4 : 3;
  const variacao =
    ativo?.valor && anterior?.valor ? ((ativo.valor - anterior.valor) / anterior.valor) * 100 : null;
  const variacaoRasc =
    p.valorRascunho !== null && ativo?.valor ? ((p.valorRascunho - ativo.valor) / ativo.valor) * 100 : null;

  return (
    <div className="mb-6 rounded border border-rule bg-paper-raised p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-xs font-medium text-ink-soft">
          Controles da sessão — {qc.rotulo}
        </p>
        {p.podeDefinirIntervalo ? (
          <label className="flex items-center gap-1 text-xs text-ink-soft">
            Controle a cada
            <input
              type="number"
              min={1}
              max={100}
              defaultValue={p.intervalo}
              key={p.intervalo}
              onBlur={(e) => {
                const n = Math.round(Number(e.target.value));
                if (n >= 1 && n <= 100 && n !== p.intervalo) p.onIntervalo(n);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              }}
              className={`${INPUT_SM} w-16 py-0.5 text-center`}
              aria-label="A cada quantas amostras repetir o controle"
            />
            amostras
          </label>
        ) : (
          <p className="text-xs text-ink-soft">
            Controle a cada <strong className="text-ink">{p.intervalo}</strong> amostras
            {p.intervaloDefinido ? " (definido pelo responsável)" : " (padrão)"}
          </p>
        )}
      </div>
      {p.intervaloMsg && (
        <p className={`mt-1 text-right text-[11px] ${p.intervaloMsg.startsWith("Salvo") ? "text-sucesso" : "text-alerta"}`}>
          {p.intervaloMsg}
        </p>
      )}
      <p className="mt-1 max-w-3xl text-xs leading-relaxed text-ink-soft">
        Leia o {nome} antes da primeira amostra e repita ao longo da sessão. Cada amostra é
        calculada com o controle que estava valendo quando foi registrada — se o reagente mudar
        no meio da sessão, só o bloco afetado sente. Faixa do manual: {qc.min.toFixed(3)}–{qc.max.toFixed(3)} {qc.unidade}.
      </p>

      {controles.length > 0 && (
        <div className="mt-3 overflow-x-auto">
          <table className="text-xs">
            <thead>
              <tr className="text-left text-ink-soft">
                <th className="py-1 pr-3 font-normal">Controle</th>
                <th className="py-1 pr-3 font-normal">Valor</th>
                <th className="py-1 pr-3 font-normal">Faixa</th>
                <th className="py-1 pr-3 font-normal">Lido às</th>
                <th className="py-1 pr-3 font-normal">Amostras calculadas com ele</th>
              </tr>
            </thead>
            <tbody>
              {controles.map((c) => (
                <tr key={c.n} className={c === ativo ? "text-ink" : "text-ink-soft"}>
                  <td className="py-1 pr-3">
                    C{c.n}
                    {c === ativo && <span className="ml-1 text-absorbance">(valendo agora)</span>}
                  </td>
                  <td className="py-1 pr-3 font-mono tabular-nums">
                    {c.valor === null ? "—" : c.valor.toFixed(casas)}
                  </td>
                  <td className={`py-1 pr-3 ${c.ok === false ? "text-alerta" : c.ok ? "text-sucesso" : ""}`}>
                    {c.ok === null ? "—" : c.ok ? "dentro" : "fora"}
                  </td>
                  <td className="py-1 pr-3">{p.hora(c.lido_em) || "—"}</td>
                  <td className="py-1 pr-3 font-mono">{p.usados.get(c.n) ?? 0}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {ativo?.ok === false && <p className="mt-1 text-xs text-alerta">O controle valendo está fora do padrão. {qc.dica}</p>}
          {variacao !== null && Math.abs(variacao) > 20 && (
            <p className="mt-1 text-xs text-reagent">
              C{ativo!.n} variou {variacao > 0 ? "+" : ""}
              {variacao.toFixed(0)}% em relação ao C{anterior!.n} — algo mudou entre um e outro (reagente,
              temperatura ou pH). Vale olhar as amostras do bloco anterior.
            </p>
          )}
        </div>
      )}

      {controles.length === 0 && (
        <p className="mt-3 rounded border border-reagent/40 bg-reagent/[0.07] px-3 py-2 text-xs text-ink">
          Leia o primeiro controle antes de registrar as amostras — sem ele o valor não fecha.
        </p>
      )}
      {precisaNovo && (
        <p className="mt-3 rounded border border-reagent/50 bg-reagent/[0.1] px-3 py-2 text-xs text-ink">
          <strong>Hora de um novo controle:</strong> já são {p.usadosComAtivo} amostras com o C{ativo!.n}{" "}
          (combinado: a cada {p.intervalo}). Leia o controle de novo antes de seguir.
        </p>
      )}

      {p.podeRegistrar && (
        <div className="mt-3 rounded border border-dashed border-rule p-3">
          <p className="mb-2 text-xs font-medium text-ink">
            {controles.length === 0 ? "Controle 1 (início da sessão)" : `Novo controle (C${(ativo?.n ?? 0) + 1})`}
          </p>
          <div className="flex flex-wrap items-end gap-2">
            {p.familia === "sod" ? (
              TEMPOS_SOD.map((t) => (
                <label key={t} className="flex flex-col gap-1 text-xs text-ink-soft">
                  {t}s
                  <input
                    type="text"
                    inputMode="decimal"
                    value={p.rascunhoSod[`t${t}`] ?? ""}
                    onChange={(e) => p.onRascunhoSod(`t${t}`, e.target.value)}
                    onBlur={() => p.onBlurSod(`t${t}`)}
                    className={`${INPUT_SM} w-20`}
                  />
                </label>
              ))
            ) : (
              <label className="flex flex-col gap-1 text-xs text-ink-soft">
                Abs (240 nm)
                <input
                  type="text"
                  inputMode="decimal"
                  value={p.rascunhoCat}
                  onChange={(e) => p.onRascunhoCat(e.target.value)}
                  onBlur={p.onBlurCat}
                  className={`${INPUT_SM} w-24`}
                />
              </label>
            )}
            <button
              type="button"
              onClick={p.onGravar}
              disabled={p.gravando || p.valorRascunho === null}
              className="rounded border border-absorbance px-3 py-1 text-sm text-absorbance transition-colors hover:bg-absorbance/10 disabled:opacity-50"
            >
              {p.gravando ? "Gravando..." : "Gravar controle"}
            </button>
            {ativo && (p.usados.get(ativo.n) ?? 0) === 0 && (
              <button
                type="button"
                onClick={p.onRemoverUltimo}
                disabled={p.gravando}
                className="text-xs text-ink-soft underline-offset-4 hover:text-alerta hover:underline"
                title="Só dá para desfazer o último controle enquanto nenhuma amostra foi calculada com ele"
              >
                desfazer C{ativo.n}
              </button>
            )}
          </div>
          {p.valorRascunho !== null && (
            <p className="mt-2 text-xs">
              {p.familia === "sod" ? "Taxa" : "Absorbância"}:{" "}
              <span className="font-mono">{p.valorRascunho.toFixed(casas)}</span> {qc.unidade}
              {p.okRascunho === false && <span className="text-alerta"> — fora do padrão. {qc.dica}</span>}
              {p.okRascunho === true && <span className="text-sucesso"> — dentro do padrão.</span>}
              {variacaoRasc !== null && Math.abs(variacaoRasc) > 20 && (
                <span className="text-reagent">
                  {" "}· {variacaoRasc > 0 ? "+" : ""}
                  {variacaoRasc.toFixed(0)}% em relação ao C{ativo!.n}
                </span>
              )}
            </p>
          )}
          <p className="mt-1 text-[11px] text-ink-soft">
            Gravado, o controle não muda mais (transparência). Dá para desfazer só o último, enquanto
            nenhuma amostra foi calculada com ele.
          </p>
          {p.erro && <p className="mt-1 text-xs text-alerta">{p.erro}</p>}
        </div>
      )}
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
