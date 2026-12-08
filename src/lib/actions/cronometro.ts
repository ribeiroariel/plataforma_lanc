"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { abrirExecucao, horaLocal, tempoAoRegistrar } from "@/lib/tempoLeitura";

/**
 * Começa a contar o tempo de um teste. Se a pessoa não tinha horas no lab
 * abertas, abre junto — o tempo do teste sempre fica dentro das horas no lab.
 * Se já havia outro teste rodando, ele é parado (um teste por vez).
 */
export async function iniciarCronometroTeste(dados: {
  projetoId: string;
  projetoTesteId: string;
}): Promise<{ erro: string } | { sucesso: true; abriuLab: boolean }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { erro: "Você precisa estar logado." };
  const r = await abrirExecucao(supabase, user.id, dados.projetoTesteId);
  if ("erro" in r) return r;
  const abriuLab = r.abriuLab;

  // Preenche o início da leitura do teste se ainda estava vazio (metadado da
  // planilha de transparência e do tempo médio no painel). Teste encerrado
  // recusa a alteração — tudo bem, é só um complemento.
  await supabase
    .from("projeto_testes")
    .update({ leitura_inicio: horaLocal() })
    .eq("id", dados.projetoTesteId)
    .is("leitura_inicio", null);

  revalidatePath(`/projetos/${dados.projetoId}/testes/${dados.projetoTesteId}`);
  revalidatePath("/laboratorio");
  return { sucesso: true, abriuLab };
}

/** Para o cronômetro do teste (as horas no lab continuam abertas). */
export async function pararCronometroTeste(execucaoId: string): Promise<{ erro: string } | { sucesso: true }> {
  const supabase = await createClient();
  const { data: exec, error } = await supabase
    .from("teste_execucoes")
    .update({ fim: new Date().toISOString() })
    .eq("id", execucaoId)
    .is("fim", null)
    .select("projeto_teste_id")
    .maybeSingle();
  if (error) return { erro: "Não consegui parar: " + error.message };

  if (exec) {
    await supabase
      .from("projeto_testes")
      .update({ leitura_fim: horaLocal() })
      .eq("id", exec.projeto_teste_id);
  }
  revalidatePath("/laboratorio");
  return { sucesso: true };
}

/**
 * Chamado pela tabela de registro depois de gravar um resultado: começa o
 * cronômetro no primeiro resultado e para quando o último rato é fechado
 * (`completo`). Ver src/lib/tempoLeitura.ts.
 */
export async function registrarTempoLeitura(dados: {
  projetoId: string;
  projetoTesteId: string;
  completo: boolean;
}): Promise<{ iniciou: boolean; parou: boolean; abriuLab: boolean }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { iniciou: false, parou: false, abriuLab: false };
  const r = await tempoAoRegistrar(supabase, user.id, dados.projetoTesteId, dados.completo);
  revalidatePath(`/projetos/${dados.projetoId}/testes/${dados.projetoTesteId}`);
  if (r.iniciou || r.parou) revalidatePath("/laboratorio");
  return r;
}
