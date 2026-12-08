"use server";

// Trocas de teste entre pessoas do mesmo projeto (aba "Trocas" de Meus
// testes). Toda a regra (quem pode pedir, quem responde, a troca de posição
// responsável/ajudante) mora nas funções security definer do banco —
// opcoes_troca, solicitar_troca, responder_troca, cancelar_troca. Aqui só
// chamamos e devolvemos a mensagem de erro do banco em português.

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";

export type OpcaoTroca = {
  profile_id: string;
  nome: string;
  projeto_teste_id: string | null;
  teste_slug: string | null;
  leva: number | null;
  papel: "responsavel" | "ajudante" | null;
};

type Resultado<T = true> = { erro: string } | { sucesso: T };

function revalidar() {
  revalidatePath("/meus-testes");
  revalidatePath("/bolsista");
}

export async function carregarOpcoesTroca(
  projetoTesteId: string
): Promise<Resultado<OpcaoTroca[]>> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("opcoes_troca", {
    p_projeto_teste_id: projetoTesteId,
  });
  if (error) return { erro: error.message };
  return { sucesso: (data ?? []) as OpcaoTroca[] };
}

export async function pedirTroca(dados: {
  origem: string;
  destinatario: string;
  destino: string | null;
  mensagem: string;
}): Promise<Resultado> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("solicitar_troca", {
    p_origem: dados.origem,
    p_destinatario: dados.destinatario,
    p_destino: dados.destino,
    p_mensagem: dados.mensagem,
  });
  if (error) return { erro: error.message };
  revalidar();
  return { sucesso: true };
}

export async function responderTroca(trocaId: string, aceitar: boolean): Promise<Resultado> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("responder_troca", {
    p_troca: trocaId,
    p_aceitar: aceitar,
  });
  if (error) return { erro: error.message };
  revalidar();
  return { sucesso: true };
}

export async function cancelarTroca(trocaId: string): Promise<Resultado> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("cancelar_troca", { p_troca: trocaId });
  if (error) return { erro: error.message };
  revalidar();
  return { sucesso: true };
}
