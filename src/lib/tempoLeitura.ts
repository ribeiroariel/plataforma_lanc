import type { createClient } from "@/lib/supabase/server";

// Tempo de leitura automático: o cronômetro do teste começa quando o primeiro
// resultado é registrado e para quando o último rato é fechado ou quando o
// teste é encerrado. Também preenche leitura_inicio/leitura_fim do teste
// (metadado da planilha de transparência) se ainda estiverem vazios.
// Funções usadas pelas server actions de resultados e do cronômetro.

type Supa = Awaited<ReturnType<typeof createClient>>;

/** Data no formato do campo leitura_inicio/leitura_fim ("AAAA-MM-DDTHH:MM", hora de Brasília). */
export function horaLocal(data: Date = new Date()): string {
  const p = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(data);
  const v = (t: string) => p.find((x) => x.type === t)?.value ?? "00";
  return `${v("year")}-${v("month")}-${v("day")}T${v("hour") === "24" ? "00" : v("hour")}:${v("minute")}`;
}

/**
 * Abre o cronômetro do teste para a pessoa. Fecha qualquer outro teste que
 * estivesse contando (um por vez) e abre as horas no lab se não houver.
 * `inicio` permite começar retroativamente (ex.: no primeiro resultado).
 */
export async function abrirExecucao(
  supabase: Supa,
  userId: string,
  projetoTesteId: string,
  inicio: Date = new Date()
): Promise<{ erro: string } | { abriuLab: boolean }> {
  const agora = new Date().toISOString();
  const inicioIso = inicio.toISOString();

  await supabase
    .from("teste_execucoes")
    .update({ fim: agora })
    .eq("profile_id", userId)
    .is("fim", null);

  let { data: sessao } = await supabase
    .from("sessoes_lab")
    .select("id, inicio")
    .eq("profile_id", userId)
    .is("fim", null)
    .limit(1)
    .maybeSingle();
  let abriuLab = false;
  if (!sessao) {
    const { data: nova, error } = await supabase
      .from("sessoes_lab")
      .insert({ profile_id: userId, inicio: inicioIso, topicos: ["teste_bioquimico"] })
      .select("id, inicio")
      .single();
    if (error || !nova) return { erro: "Não consegui abrir as horas no lab: " + (error?.message ?? "") };
    sessao = nova;
    abriuLab = true;
  }

  // O teste conta dentro das horas no lab: não começa antes delas.
  const inicioFinal =
    new Date(sessao.inicio).getTime() > inicio.getTime() ? sessao.inicio : inicioIso;

  const { error } = await supabase.from("teste_execucoes").insert({
    projeto_teste_id: projetoTesteId,
    profile_id: userId,
    sessao_lab_id: sessao.id,
    inicio: inicioFinal,
  });
  if (error) {
    return {
      erro:
        "Não consegui iniciar o cronômetro: " +
        error.message +
        (error.code === "42P01" ? " (falta rodar a migração do cronômetro no Supabase)" : ""),
    };
  }
  return { abriuLab };
}

/**
 * Chamado depois de gravar um resultado. Se ainda não há cronômetro aberto
 * deste teste para a pessoa e o registro não terminou, começa a contar — a
 * partir do primeiro resultado do teste, se ninguém tinha cronometrado ainda.
 * Se o registro terminou (`completo`), para o cronômetro e marca o fim.
 */
export async function tempoAoRegistrar(
  supabase: Supa,
  userId: string,
  projetoTesteId: string,
  completo: boolean
): Promise<{ iniciou: boolean; parou: boolean; abriuLab: boolean }> {
  const nada = { iniciou: false, parou: false, abriuLab: false };

  const { data: pt } = await supabase
    .from("projeto_testes")
    .select("encerrado, leitura_inicio, leitura_fim")
    .eq("id", projetoTesteId)
    .maybeSingle();
  if (!pt || pt.encerrado) return nada;

  // Primeiro resultado registrado neste teste (o created_at não muda nas
  // gravações seguintes do mesmo rato).
  const { data: primeiro } = await supabase
    .from("resultados_teste")
    .select("created_at")
    .eq("projeto_teste_id", projetoTesteId)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  const inicioLeitura = primeiro ? new Date(primeiro.created_at) : new Date();

  if (!pt.leitura_inicio) {
    await supabase
      .from("projeto_testes")
      .update({ leitura_inicio: horaLocal(inicioLeitura) })
      .eq("id", projetoTesteId)
      .is("leitura_inicio", null);
  }

  const { data: execucoes, error: erroExec } = await supabase
    .from("teste_execucoes")
    .select("id, fim, profile_id")
    .eq("projeto_teste_id", projetoTesteId);
  if (erroExec) return nada; // migração do cronômetro ainda não rodada
  const minhaAberta = (execucoes ?? []).find((e) => e.profile_id === userId && !e.fim);

  if (completo) {
    let parou = false;
    if (minhaAberta) {
      await supabase
        .from("teste_execucoes")
        .update({ fim: new Date().toISOString() })
        .eq("id", minhaAberta.id)
        .is("fim", null);
      parou = true;
    }
    await supabase
      .from("projeto_testes")
      .update({ leitura_fim: horaLocal() })
      .eq("id", projetoTesteId);
    return { ...nada, parou };
  }

  if (minhaAberta) return nada;
  // Ninguém cronometrou este teste ainda: conta desde o primeiro resultado.
  // Se já houve execuções (pausa e retomada), retoma a partir de agora.
  // (Só retroage até 6 h: resultado antigo, de antes desta função, não conta.)
  const SEIS_H = 6 * 3600 * 1000;
  const desde =
    (execucoes ?? []).length === 0 && Date.now() - inicioLeitura.getTime() < SEIS_H
      ? inicioLeitura
      : new Date();
  const r = await abrirExecucao(supabase, userId, projetoTesteId, desde);
  if ("erro" in r) return nada;
  return { iniciou: true, parou: false, abriuLab: r.abriuLab };
}

/** Ao encerrar o teste: para o cronômetro da pessoa e marca o fim da leitura se faltava. */
export async function tempoAoEncerrar(supabase: Supa, userId: string, projetoTesteId: string) {
  await supabase
    .from("teste_execucoes")
    .update({ fim: new Date().toISOString() })
    .eq("projeto_teste_id", projetoTesteId)
    .eq("profile_id", userId)
    .is("fim", null);
  await supabase
    .from("projeto_testes")
    .update({ leitura_fim: horaLocal() })
    .eq("id", projetoTesteId)
    .is("leitura_fim", null);
}
