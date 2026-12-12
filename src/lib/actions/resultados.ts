"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import {
  ehAparelho,
  ehRecipiente,
  RECIPIENTES_POR_APARELHO,
  type Aparelho,
  type Recipiente,
} from "@/lib/recipientes";
import { procedimentoDoSlug } from "@/lib/procedimentos";
import { tempoAoEncerrar } from "@/lib/tempoLeitura";

// Preparação do teste, escolhida antes de começar: aparelho de leitura e
// recipiente. O recipiente tem um fator de volume que escala as calculadoras de
// reagente do dia, e o aparelho vira o "Instrument" da planilha de
// transparência. Editável pelo responsável ou coautor (a policy de update de
// projeto_testes garante). Ambos podem ser limpos (null) para recomeçar.
export async function salvarPreparacaoTeste(dados: {
  projetoId: string;
  projetoTesteId: string;
  aparelho: string | null;
  recipiente: string | null;
}): Promise<{ erro: string } | { sucesso: true }> {
  const aparelho: Aparelho | null = ehAparelho(dados.aparelho)
    ? dados.aparelho
    : null;
  const recipiente: Recipiente | null = ehRecipiente(dados.recipiente)
    ? dados.recipiente
    : null;

  // Coerência aparelho × recipiente: o recipiente precisa ser compatível com o
  // aparelho escolhido (senão o fator/leitura não fazem sentido).
  if (
    aparelho &&
    recipiente &&
    !RECIPIENTES_POR_APARELHO[aparelho].includes(recipiente)
  ) {
    return { erro: "Esse recipiente não é compatível com o aparelho escolhido." };
  }

  const supabase = await createClient();

  const { error } = await supabase
    .from("projeto_testes")
    .update({ aparelho, recipiente })
    .eq("id", dados.projetoTesteId);

  if (error) {
    return { erro: "Não foi possível salvar a preparação: " + error.message };
  }

  revalidatePath(`/projetos/${dados.projetoId}/testes/${dados.projetoTesteId}`);
  return { sucesso: true };
}

// Metadados da leitura de um teste designado (horário de início/fim da leitura
// no equipamento). Usados na planilha de transparência dos dados brutos. O
// aparelho não entra aqui — vem da preparação estruturada (salvarPreparacaoTeste).
// Editável pelo responsável ou coautor. Não trava — pode corrigir depois.
export async function salvarMetadadosLeitura(dados: {
  projetoId: string;
  projetoTesteId: string;
  inicio: string | null;
  fim: string | null;
}): Promise<{ erro: string } | { sucesso: true }> {
  const supabase = await createClient();

  const { error } = await supabase
    .from("projeto_testes")
    .update({
      leitura_inicio: dados.inicio || null,
      leitura_fim: dados.fim || null,
    })
    .eq("id", dados.projetoTesteId);

  if (error) {
    return { erro: "Não foi possível salvar os metadados: " + error.message };
  }

  revalidatePath(`/projetos/${dados.projetoId}/testes/${dados.projetoTesteId}`);
  return { sucesso: true };
}

// Considerações gerais do teste (texto livre sobre como foi o ensaio). Editável
// por responsável/coautor; trava depois do encerramento (trigger no banco).
export async function salvarConsideracoesTeste(dados: {
  projetoId: string;
  projetoTesteId: string;
  consideracoes: string;
}): Promise<{ erro: string } | { sucesso: true }> {
  const supabase = await createClient();
  const { error } = await supabase
    .from("projeto_testes")
    .update({ consideracoes: dados.consideracoes.trim() || null })
    .eq("id", dados.projetoTesteId);
  if (error) {
    return { erro: "Não foi possível salvar as considerações: " + error.message };
  }
  revalidatePath(`/projetos/${dados.projetoId}/testes/${dados.projetoTesteId}`);
  return { sucesso: true };
}

// Marca (ou desmarca) um passo do checklist do procedimento. Grava quem e quando
// confirmou. Compartilhado por quem executa o teste (responsável + ajudantes) e
// coautor — a policy de projeto_teste_passos garante. Reversível (desmarcar).
export async function marcarPasso(dados: {
  projetoId: string;
  projetoTesteId: string;
  passoId: string;
  feito: boolean;
}): Promise<{ erro: string } | { sucesso: true }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { erro: "Você precisa estar logado." };

  const { error } = await supabase.from("projeto_teste_passos").upsert(
    {
      projeto_teste_id: dados.projetoTesteId,
      passo_id: dados.passoId,
      feito: dados.feito,
      feito_por: dados.feito ? user.id : null,
      feito_em: dados.feito ? new Date().toISOString() : null,
    },
    { onConflict: "projeto_teste_id,passo_id" }
  );
  if (error) {
    return { erro: "Não foi possível salvar o passo: " + error.message };
  }

  // Sem revalidatePath: o checklist marca na hora e recarrega a página uma vez só (debounce no cliente).
  return { sucesso: true };
}

export async function salvarResultado(dados: {
  projetoId: string;
  projetoTesteId: string;
  rato: string;
  grupoId: string;
  leituras: Record<string, unknown>;
  valorCalculado: number | null;
  dentroDoPadrao: boolean | null;
}): Promise<{ erro: string } | { sucesso: true }> {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { erro: "Você precisa estar logado." };
  }

  const { error } = await supabase.from("resultados_teste").upsert(
    {
      projeto_teste_id: dados.projetoTesteId,
      rato: dados.rato,
      grupo_id: dados.grupoId,
      leituras: dados.leituras,
      valor_calculado: dados.valorCalculado,
      dentro_do_padrao: dados.dentroDoPadrao,
      registrado_por: user.id,
    },
    { onConflict: "projeto_teste_id,rato" }
  );

  if (error) {
    return { erro: "Não foi possível salvar: " + error.message };
  }

  revalidatePath(`/projetos/${dados.projetoId}/testes/${dados.projetoTesteId}`);
  return { sucesso: true };
}

export type LinhaResultado = {
  rato: string;
  grupoId: string;
  leituras: Record<string, unknown>;
  valorCalculado: number | null;
  dentroDoPadrao: boolean | null;
  observacoes: string | null;
};

// Salva a tabela inteira de uma vez. Se "confirmar" for true, marca as
// linhas como confirmadas (travando a edição do valor). Linhas já
// confirmadas no banco têm apenas as observações atualizadas — o valor e o
// rato ficam intocados (garantido também por trigger no banco).
export async function salvarResultadosLote(dados: {
  projetoId: string;
  projetoTesteId: string;
  linhas: LinhaResultado[];
  confirmar?: boolean;
}): Promise<{ erro: string } | { sucesso: true }> {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { erro: "Você precisa estar logado." };
  }

  if (dados.linhas.length === 0) {
    return { sucesso: true };
  }

  // Descobre quais ratos já estão confirmados (não podem ter valor alterado).
  const { data: existentes } = await supabase
    .from("resultados_teste")
    .select("rato, confirmado")
    .eq("projeto_teste_id", dados.projetoTesteId);
  const confirmados = new Set(
    (existentes ?? []).filter((e) => e.confirmado).map((e) => e.rato)
  );

  const paraUpsert = dados.linhas
    .filter((l) => !confirmados.has(l.rato))
    .map((l) => ({
      projeto_teste_id: dados.projetoTesteId,
      rato: l.rato,
      grupo_id: l.grupoId,
      leituras: l.leituras,
      valor_calculado: l.valorCalculado,
      dentro_do_padrao: l.dentroDoPadrao,
      observacoes: l.observacoes,
      confirmado: dados.confirmar ?? false,
      registrado_por: user.id,
    }));

  if (paraUpsert.length > 0) {
    const { error } = await supabase
      .from("resultados_teste")
      .upsert(paraUpsert, { onConflict: "projeto_teste_id,rato" });
    if (error) {
      return { erro: "Não foi possível salvar: " + error.message };
    }
  }

  // Para os já confirmados, atualiza só as observações.
  for (const l of dados.linhas.filter((l) => confirmados.has(l.rato))) {
    const { error } = await supabase
      .from("resultados_teste")
      .update({ observacoes: l.observacoes })
      .eq("projeto_teste_id", dados.projetoTesteId)
      .eq("rato", l.rato);
    if (error) {
      return { erro: "Não foi possível salvar observação: " + error.message };
    }
  }

  revalidatePath(`/projetos/${dados.projetoId}/testes/${dados.projetoTesteId}`);
  return { sucesso: true };
}

// Confirma UMA célula (uma leitura) de um rato. Só o que é confirmado fica
// salvo em `leituras.colunas` — célula não confirmada nunca chega ao banco.
// Cada célula gravada é imutável (garantido pelo trigger `travar_confirmado`).
// Quando `completa` for true (última célula da linha), grava também o valor
// calculado e marca a linha inteira como confirmada (trava o valor).
export async function confirmarCelula(dados: {
  projetoId: string;
  projetoTesteId: string;
  rato: string;
  grupoId: string;
  tipo: string;
  colKey: string;
  valor: string;
  sessao: Record<string, unknown>;
  completa: boolean;
  valorCalculado: number | null;
  dentroDoPadrao: boolean | null;
  observacoes: string | null;
}): Promise<
  | { erro: string; salvo?: string; ratoFechado?: boolean }
  | { sucesso: true; ratoFechado?: boolean }
> {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { erro: "Você precisa estar logado." };

  const { data: atual } = await supabase
    .from("resultados_teste")
    .select("leituras, confirmado")
    .eq("projeto_teste_id", dados.projetoTesteId)
    .eq("rato", dados.rato)
    .maybeSingle();

  const leiturasAtual = (atual?.leituras ?? {}) as {
    colunas?: Record<string, string>;
  };
  const colunas = { ...(leiturasAtual.colunas ?? {}) };
  const jaSalvo = colunas[dados.colKey];
  // Mesmo valor que já está gravado = reenvio (Enter duas vezes, resposta que
  // se perdeu na rede, envio pendente depois de voltar a internet). Não é erro.
  const mesmoValor =
    jaSalvo !== undefined &&
    (String(jaSalvo) === dados.valor ||
      (Number.isFinite(Number(jaSalvo)) && Number(jaSalvo) === Number(dados.valor)));

  if (atual?.confirmado) {
    return mesmoValor
      ? { sucesso: true, ratoFechado: true }
      : {
          erro: "Este rato já estava fechado com outro valor — o valor gravado foi mantido.",
          salvo: jaSalvo === undefined ? undefined : String(jaSalvo),
          ratoFechado: true,
        };
  }
  if (jaSalvo !== undefined && !mesmoValor) {
    return {
      erro: `Esta célula já estava gravada com ${jaSalvo} — o valor gravado foi mantido.`,
      salvo: String(jaSalvo),
    };
  }
  // Já gravada com o mesmo valor e não é a última da linha: nada a fazer.
  if (mesmoValor && !dados.completa) return { sucesso: true };
  colunas[dados.colKey] = jaSalvo !== undefined ? String(jaSalvo) : dados.valor;

  const leituras = { tipo: dados.tipo, colunas, sessao: dados.sessao };

  const { error } = await supabase.from("resultados_teste").upsert(
    {
      projeto_teste_id: dados.projetoTesteId,
      rato: dados.rato,
      grupo_id: dados.grupoId,
      leituras,
      valor_calculado: dados.completa ? dados.valorCalculado : null,
      dentro_do_padrao: dados.completa ? dados.dentroDoPadrao : null,
      observacoes: dados.observacoes,
      confirmado: dados.completa,
      registrado_por: user.id,
    },
    { onConflict: "projeto_teste_id,rato" }
  );
  if (error) {
    return { erro: "Não foi possível confirmar a célula: " + error.message };
  }

  revalidatePath(`/projetos/${dados.projetoId}/testes/${dados.projetoTesteId}`);
  return { sucesso: true };
}

// Fecha um rato cujas leituras já estão todas gravadas mas que ficou sem o
// valor calculado (a curva/controle da sessão não estava preenchida quando a
// última célula foi confirmada). Não altera nenhuma leitura: só grava o
// valor, a sessão usada e marca o rato como confirmado.
export async function fecharRato(dados: {
  projetoId: string;
  projetoTesteId: string;
  rato: string;
  sessao: Record<string, unknown>;
  valorCalculado: number | null;
  dentroDoPadrao: boolean | null;
}): Promise<{ erro: string } | { sucesso: true }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { erro: "Você precisa estar logado." };

  const { data: atual } = await supabase
    .from("resultados_teste")
    .select("leituras, confirmado")
    .eq("projeto_teste_id", dados.projetoTesteId)
    .eq("rato", dados.rato)
    .maybeSingle();
  if (!atual) return { erro: "Esse rato ainda não tem leituras gravadas." };
  if (atual.confirmado) return { sucesso: true };

  const leituras = (atual.leituras ?? {}) as { colunas?: Record<string, unknown> };
  const { error } = await supabase
    .from("resultados_teste")
    .update({
      leituras: { ...leituras, sessao: dados.sessao },
      valor_calculado: dados.valorCalculado,
      dentro_do_padrao: dados.dentroDoPadrao,
      confirmado: true,
    })
    .eq("projeto_teste_id", dados.projetoTesteId)
    .eq("rato", dados.rato);
  if (error) return { erro: "Não foi possível fechar: " + error.message };

  revalidatePath(`/projetos/${dados.projetoId}/testes/${dados.projetoTesteId}`);
  return { sucesso: true };
}

// Repetição (duplicata) de uma amostra: quando a leitura deu muito errado e a
// amostra foi lida de novo. Gravada inteira de uma vez, numerada (2, 3, ...) e
// imutável. A leitura original continua sendo o valor principal do rato.
export async function salvarRepeticao(dados: {
  projetoId: string;
  projetoTesteId: string;
  rato: string;
  grupoId: string;
  tipo: string;
  colunas: Record<string, string>;
  sessao: Record<string, unknown>;
  valorCalculado: number | null;
  motivo: string;
}): Promise<{ erro: string } | { sucesso: true; numero: number; criadoEm: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { erro: "Você precisa estar logado." };

  const { data: existentes } = await supabase
    .from("resultados_teste_repeticoes")
    .select("numero")
    .eq("projeto_teste_id", dados.projetoTesteId)
    .eq("rato", dados.rato);
  const numero = Math.max(1, ...(existentes ?? []).map((e) => e.numero as number)) + 1;

  const { data, error } = await supabase
    .from("resultados_teste_repeticoes")
    .insert({
      projeto_teste_id: dados.projetoTesteId,
      rato: dados.rato,
      grupo_id: dados.grupoId,
      numero,
      leituras: { tipo: dados.tipo, colunas: dados.colunas, sessao: dados.sessao },
      valor_calculado: dados.valorCalculado,
      motivo: dados.motivo.trim() || null,
      registrado_por: user.id,
    })
    .select("created_at")
    .single();
  if (error) {
    return { erro: "Não foi possível salvar a repetição: " + error.message };
  }

  revalidatePath(`/projetos/${dados.projetoId}/testes/${dados.projetoTesteId}`);
  return { sucesso: true, numero, criadoEm: data.created_at as string };
}

// Confirma o branco do reagente da sessão (tubo sem amostra) — uma leitura só
// (a duplicata da bancada não é registrada). Guardado em
// projeto_testes.branco_reagente como { abs: "0.045" }. Mesma regra das células
// da tabela: depois de confirmado é imutável.
export async function confirmarBrancoReagente(dados: {
  projetoId: string;
  projetoTesteId: string;
  valor: string;
}): Promise<{ erro: string } | { sucesso: true }> {
  const valor = Number(dados.valor);
  if (dados.valor.trim() === "" || !Number.isFinite(valor)) {
    return { erro: "Valor inválido." };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { erro: "Você precisa estar logado." };

  const { data: pt } = await supabase
    .from("projeto_testes")
    .select("branco_reagente, encerrado")
    .eq("id", dados.projetoTesteId)
    .maybeSingle();
  if (!pt) return { erro: "Teste não encontrado." };
  if (pt.encerrado) return { erro: "Este teste já está encerrado." };

  const atual = (pt.branco_reagente ?? {}) as Record<string, string>;
  if (atual.abs !== undefined) {
    // Reenvio do mesmo valor (a resposta se perdeu na rede) não é erro.
    if (Number(atual.abs) === Number(valor.toFixed(3))) return { sucesso: true };
    return { erro: `O branco do reagente já foi confirmado com ${atual.abs}. Recarregue a página.` };
  }

  const { error } = await supabase
    .from("projeto_testes")
    .update({ branco_reagente: { abs: valor.toFixed(3) } })
    .eq("id", dados.projetoTesteId);
  if (error) {
    return { erro: "Não foi possível salvar o branco: " + error.message };
  }

  revalidatePath(`/projetos/${dados.projetoId}/testes/${dados.projetoTesteId}`);
  return { sucesso: true };
}

// Encerra o teste de forma IRREVERSÍVEL: depois disso, nada mais pode ser
// gravado (o banco bloqueia via triggers bloquear_encerrado_* e travar_encerrado).
// Só então a aba libera a impressão da tabela (PDF, para colar no caderno de
// experimentos) e o anexo da foto dessa tabela colada. Quem encerra tem que ser
// responsável ou coautor (a policy de update de projeto_testes garante).
export async function encerrarTeste(
  projetoId: string,
  projetoTesteId: string
): Promise<{ erro: string } | { sucesso: true }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { erro: "Você precisa estar logado." };

  const { data: pt } = await supabase
    .from("projeto_testes")
    .select("encerrado, teste_slug")
    .eq("id", projetoTesteId)
    .maybeSingle();
  if (!pt) return { erro: "Teste não encontrado." };
  if (pt.encerrado) return { erro: "Este teste já está encerrado." };

  // Não deixa encerrar sem nenhum rato gravado: o encerramento trava o teste,
  // e um teste fechado vazio (ex.: absorbâncias só digitadas, sem confirmar)
  // perde os dados sem ninguém perceber.
  const { count: nResultados } = await supabase
    .from("resultados_teste")
    .select("id", { count: "exact", head: true })
    .eq("projeto_teste_id", projetoTesteId);
  if (!nResultados) {
    return {
      erro:
        "Nenhum rato foi registrado neste teste. Confirme as leituras na aba Registro (✓ em cada rato) antes de encerrar.",
    };
  }

  // Ao encerrar, todo o checklist do procedimento fica marcado como feito.
  // Tem de ser ANTES de marcar o teste como encerrado: depois disso o banco
  // bloqueia gravações em projeto_teste_passos. Passos já marcados mantêm quem
  // e quando marcou; só os que faltavam entram agora, em nome de quem encerrou.
  const { data: lav } = await supabase
    .from("projeto_testes")
    .select("n_lavagens")
    .eq("id", projetoTesteId)
    .maybeSingle();
  const passos =
    procedimentoDoSlug(pt.teste_slug, {
      lavagens: (lav as { n_lavagens?: number | null } | null)?.n_lavagens ?? null,
    }) ?? [];
  if (passos.length > 0) {
    const { data: jaFeitos } = await supabase
      .from("projeto_teste_passos")
      .select("passo_id")
      .eq("projeto_teste_id", projetoTesteId)
      .eq("feito", true);
    const feitos = new Set((jaFeitos ?? []).map((p) => p.passo_id));
    const agora = new Date().toISOString();
    const faltando = passos
      .filter((p) => !feitos.has(p.id))
      .map((p) => ({
        projeto_teste_id: projetoTesteId,
        passo_id: p.id,
        feito: true,
        feito_por: user.id,
        feito_em: agora,
      }));
    if (faltando.length > 0) {
      const { error: erroPassos } = await supabase
        .from("projeto_teste_passos")
        .upsert(faltando, { onConflict: "projeto_teste_id,passo_id" });
      if (erroPassos) {
        return { erro: "Não foi possível fechar o procedimento: " + erroPassos.message };
      }
    }
  }

  // Encerrar também para o cronômetro e fecha o horário de fim da leitura
  // (se o último rato ainda não tinha fechado). Antes do encerrado: depois o
  // banco não aceita mais alterar o teste.
  await tempoAoEncerrar(supabase, user.id, projetoTesteId);

  const { error } = await supabase
    .from("projeto_testes")
    .update({
      encerrado: true,
      encerrado_por: user.id,
      encerrado_em: new Date().toISOString(),
      status: "concluido",
    })
    .eq("id", projetoTesteId);

  if (error) {
    return { erro: "Não foi possível encerrar o teste: " + error.message };
  }

  revalidatePath(`/projetos/${projetoId}/testes/${projetoTesteId}`);
  revalidatePath(`/projetos/${projetoId}`);
  return { sucesso: true };
}

export async function definirStatusTeste(
  projetoId: string,
  projetoTesteId: string,
  status: "pendente" | "concluido"
): Promise<{ erro: string } | { sucesso: true }> {
  const supabase = await createClient();

  const { error } = await supabase
    .from("projeto_testes")
    .update({ status })
    .eq("id", projetoTesteId);

  if (error) {
    return { erro: "Não foi possível atualizar o status: " + error.message };
  }

  revalidatePath(`/projetos/${projetoId}/testes/${projetoTesteId}`);
  revalidatePath(`/projetos/${projetoId}`);
  return { sucesso: true };
}

export type ControleSessao = {
  /** 1, 2, 3... na ordem em que foram lidos. */
  n: number;
  /** SOD: {t0..t120}; CAT: {abs}. Texto como confirmado na tela. */
  leituras: Record<string, string>;
  /** SOD: ΔAbs/min do controle; CAT: Abs do meio. */
  valor: number | null;
  ok: boolean | null;
  lido_em: string;
};

// Controles repetidos ao longo da sessão (SOD/CAT). Só acrescenta ou retira o
// último — a função salvar_controles_sessao no banco garante.
export async function salvarControlesSessao(dados: {
  projetoId: string;
  projetoTesteId: string;
  controles: ControleSessao[];
}): Promise<{ erro: string } | { sucesso: true }> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("salvar_controles_sessao", {
    p_teste: dados.projetoTesteId,
    p_controles: dados.controles,
  });
  if (error) {
    const falta = error.code === "PGRST202" || /salvar_controles_sessao/.test(error.message);
    return {
      erro: falta
        ? "Falta rodar a migração 2026-12-09 no Supabase para gravar os controles."
        : "Não foi possível gravar o controle: " + error.message,
    };
  }
  revalidatePath(`/projetos/${dados.projetoId}/testes/${dados.projetoTesteId}`);
  return { sucesso: true };
}

// A cada quantas amostras o controle da sessão é repetido (SOD/CAT). Só o
// responsável ou um coautor define (policy de update de projeto_testes).
export async function salvarIntervaloControle(dados: {
  projetoId: string;
  projetoTesteId: string;
  intervalo: number;
}): Promise<{ erro: string } | { sucesso: true }> {
  const n = Math.round(dados.intervalo);
  if (!(n >= 1 && n <= 100)) return { erro: "Escolha um número entre 1 e 100." };
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("projeto_testes")
    .update({ controle_intervalo: n })
    .eq("id", dados.projetoTesteId)
    .select("id");
  if (error) {
    return {
      erro: /controle_intervalo/.test(error.message)
        ? "Falta rodar a migração 2026-12-09 no Supabase."
        : "Não foi possível salvar: " + error.message,
    };
  }
  if (!data || data.length === 0) {
    return { erro: "Só o responsável pelo teste ou um coautor define o intervalo." };
  }
  revalidatePath(`/projetos/${dados.projetoId}/testes/${dados.projetoTesteId}`);
  return { sucesso: true };
}

// Carboniladas: quantas lavagens com etanol + acetato de etila (1 a 4). Só o
// responsável ou um coautor define (policy de update de projeto_testes).
export async function salvarLavagens(dados: {
  projetoId: string;
  projetoTesteId: string;
  lavagens: number;
}): Promise<{ erro: string } | { sucesso: true }> {
  const n = Math.round(dados.lavagens);
  if (!(n >= 1 && n <= 4)) return { erro: "Escolha de 1 a 4 lavagens." };
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("projeto_testes")
    .update({ n_lavagens: n })
    .eq("id", dados.projetoTesteId)
    .select("id");
  if (error) {
    return {
      erro: /n_lavagens/.test(error.message)
        ? "Falta rodar a migração 2026-12-11 no Supabase."
        : "Não foi possível salvar: " + error.message,
    };
  }
  if (!data || data.length === 0) {
    return { erro: "Só o responsável pelo teste ou um coautor muda o nº de lavagens." };
  }
  revalidatePath(`/projetos/${dados.projetoId}/testes/${dados.projetoTesteId}`);
  return { sucesso: true };
}
