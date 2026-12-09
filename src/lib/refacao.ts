// Refação de teste: uma nova rodada de um teste já feito (inteiro ou só
// algumas amostras), ligada ao teste original. Ver
// supabase/migracao-2026-12-09-refazer-teste.sql.
//
// As colunas de refação são lidas numa consulta separada e tolerante: se a
// migração ainda não rodou no Supabase, tudo continua funcionando como antes
// (nenhum teste é refação).

import type { RatoDoRoster } from "@/lib/roster";

export type InfoRefacao = {
  /** Teste original (a raiz da cadeia de refações). */
  refazTesteId: string;
  numero: number;
  /** Números dos ratos refeitos; null = teste inteiro. */
  ratos: string[] | null;
  motivo: string | null;
};

type Linha = {
  id: string;
  refaz_teste_id: string | null;
  refacao_numero: number | null;
  refacao_ratos: string[] | null;
  refacao_motivo: string | null;
};

// Cliente do Supabase (server ou browser) — tipado de forma solta porque só
// usamos from/select/in aqui.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Supa = { from: (t: string) => any };

/** Refações entre os testes informados (id → info). Vazio se a migração não rodou. */
export async function carregarRefacoes(
  supabase: Supa,
  idsTestes: string[]
): Promise<Map<string, InfoRefacao>> {
  const mapa = new Map<string, InfoRefacao>();
  if (idsTestes.length === 0) return mapa;
  const { data, error } = await supabase
    .from("projeto_testes")
    .select("id, refaz_teste_id, refacao_numero, refacao_ratos, refacao_motivo")
    .in("id", idsTestes);
  if (error || !data) return mapa;
  for (const l of data as Linha[]) {
    if (!l.refaz_teste_id) continue;
    mapa.set(l.id, {
      refazTesteId: l.refaz_teste_id,
      numero: l.refacao_numero ?? 1,
      ratos: l.refacao_ratos && l.refacao_ratos.length > 0 ? l.refacao_ratos : null,
      motivo: l.refacao_motivo,
    });
  }
  return mapa;
}

/** Refações de um teste original, em ordem (para o aviso no teste original). */
export async function listarRefacoesDe(
  supabase: Supa,
  raizId: string
): Promise<{ id: string; numero: number; ratos: string[] | null; motivo: string | null; encerrado: boolean }[]> {
  const { data, error } = await supabase
    .from("projeto_testes")
    .select("id, refacao_numero, refacao_ratos, refacao_motivo, encerrado")
    .eq("refaz_teste_id", raizId)
    .order("refacao_numero", { ascending: true });
  if (error || !data) return [];
  return (
    data as {
      id: string;
      refacao_numero: number | null;
      refacao_ratos: string[] | null;
      refacao_motivo: string | null;
      encerrado: boolean;
    }[]
  ).map((r) => ({
    id: r.id,
    numero: r.refacao_numero ?? 1,
    ratos: r.refacao_ratos && r.refacao_ratos.length > 0 ? r.refacao_ratos : null,
    motivo: r.refacao_motivo,
    encerrado: r.encerrado,
  }));
}

/** Roster de uma refação parcial: só os ratos escolhidos. */
export function filtrarRosterRefacao(
  roster: RatoDoRoster[],
  refacao: InfoRefacao | null | undefined
): RatoDoRoster[] {
  if (!refacao?.ratos) return roster;
  const sel = new Set(refacao.ratos);
  return roster.filter((r) => sel.has(String(r.numero)));
}

export function rotuloRefacao(refacao: InfoRefacao | null | undefined): string {
  if (!refacao) return "";
  return refacao.ratos
    ? `Refação ${refacao.numero} · ${refacao.ratos.length} amostra${refacao.ratos.length === 1 ? "" : "s"}`
    : `Refação ${refacao.numero} · teste inteiro`;
}

/** "1, 2, 5–9, 12" a partir de uma lista de números. */
export function resumirRatos(ratos: string[]): string {
  const nums = ratos.map(Number).filter(Number.isFinite).sort((a, b) => a - b);
  const partes: string[] = [];
  for (let i = 0; i < nums.length; i++) {
    let j = i;
    while (j + 1 < nums.length && nums[j + 1] === nums[j] + 1) j++;
    partes.push(j - i >= 2 ? `${nums[i]}–${nums[j]}` : j > i ? `${nums[i]}, ${nums[j]}` : `${nums[i]}`);
    i = j;
  }
  return partes.join(", ");
}
