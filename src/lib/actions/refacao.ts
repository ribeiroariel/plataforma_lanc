"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";

/**
 * Cria a refação de um teste (nova rodada, inteira ou só de algumas
 * amostras). O teste original não é alterado. Ver refazer_teste() no schema.
 */
export async function refazerTeste(dados: {
  projetoId: string;
  origemId: string;
  /** Números dos ratos; null = teste inteiro. */
  ratos: string[] | null;
  motivo: string;
  responsavelId: string;
  ajudantes: string[];
  copiarPreparo: boolean;
}): Promise<{ erro: string } | { sucesso: true; id: string }> {
  const supabase = await createClient();
  const motivo = dados.motivo.trim();
  if (motivo.length < 3) return { erro: "Explique o motivo da refação." };
  if (dados.ratos && dados.ratos.length === 0) {
    return { erro: "Escolha pelo menos uma amostra (ou marque o teste inteiro)." };
  }

  const { data, error } = await supabase.rpc("refazer_teste", {
    p_origem: dados.origemId,
    p_ratos: dados.ratos,
    p_motivo: motivo,
    p_responsavel: dados.responsavelId,
    p_ajudantes: dados.ajudantes,
    p_copiar_preparo: dados.copiarPreparo,
  });
  if (error) {
    const faltaMigracao = error.code === "PGRST202" || /refazer_teste/.test(error.message);
    return {
      erro: faltaMigracao
        ? "A função de refazer teste ainda não existe no banco — falta rodar a migração 2026-12-09 no Supabase."
        : error.message,
    };
  }

  revalidatePath(`/projetos/${dados.projetoId}`);
  revalidatePath(`/projetos/${dados.projetoId}/testes/${dados.origemId}`);
  revalidatePath("/meus-testes");
  revalidatePath("/bolsista");
  return { sucesso: true, id: data as string };
}
