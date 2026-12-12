"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { testes, nomeTecido, tituloSemTecido } from "@/lib/tecidos";
import {
  cancelarTroca,
  carregarOpcoesTroca,
  pedirTroca,
  responderTroca,
  type OpcaoTroca,
} from "@/lib/actions/trocas";
import { INPUT_SM } from "@/lib/estilos";
import { Badge } from "@/components/ui/Badge";

export type TrocaLinha = {
  id: string;
  status: "pendente" | "aceita" | "recusada" | "cancelada";
  mensagem: string | null;
  created_at: string;
  respondida_em: string | null;
  enviada: boolean;
  outra_pessoa: string;
  projeto_nome: string;
  origem_slug: string;
  origem_leva: number | null;
  destino_slug: string | null;
  destino_leva: number | null;
};

export type TesteParaTroca = {
  id: string;
  rotulo: string;
  projetoNome: string;
};

/** "SOD — Eritrócitos · Leva 1" a partir do slug do catálogo. */
export function rotuloTeste(slug: string, leva: number | null) {
  const cat = testes.find((t) => t.slug === slug);
  const base = cat ? `${tituloSemTecido(cat.titulo, cat.tecido)} — ${nomeTecido(cat.tecido)}` : slug;
  return leva ? `${base} · Leva ${leva}` : base;
}

const fmtData = (iso: string) =>
  new Date(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });

// Aba "Trocas" de Meus testes: pedir para trocar um teste meu com outra pessoa
// do mesmo projeto (ou só passar o teste para ela), e responder os pedidos
// recebidos. Ao aceitar, cada pessoa assume o lugar da outra no teste.
export default function TrocasTeste({
  meusTestes,
  trocas,
}: {
  meusTestes: TesteParaTroca[];
  trocas: TrocaLinha[];
}) {
  const router = useRouter();
  const [pendente, iniciar] = useTransition();
  const [erro, setErro] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);

  const [origem, setOrigem] = useState("");
  const [opcoes, setOpcoes] = useState<OpcaoTroca[] | null>(null);
  const [carregando, setCarregando] = useState(false);
  const [pessoa, setPessoa] = useState("");
  const [destino, setDestino] = useState(""); // "" = só passar o teste
  const [mensagem, setMensagem] = useState("");

  const recebidas = trocas.filter((t) => !t.enviada && t.status === "pendente");
  const enviadas = trocas.filter((t) => t.enviada && t.status === "pendente");
  const historico = trocas.filter((t) => t.status !== "pendente");

  const pessoas = Array.from(
    new Map((opcoes ?? []).map((o) => [o.profile_id, o.nome])).entries()
  );
  const testesDaPessoa = (opcoes ?? []).filter(
    (o) => o.profile_id === pessoa && o.projeto_teste_id
  );

  async function escolherOrigem(id: string) {
    setOrigem(id);
    setPessoa("");
    setDestino("");
    setOpcoes(null);
    setErro(null);
    setAviso(null);
    if (!id) return;
    setCarregando(true);
    const r = await carregarOpcoesTroca(id);
    setCarregando(false);
    if ("erro" in r) {
      setErro(r.erro);
      return;
    }
    setOpcoes(r.sucesso);
  }

  function enviar() {
    if (!origem || !pessoa) return;
    setErro(null);
    iniciar(async () => {
      const r = await pedirTroca({
        origem,
        destinatario: pessoa,
        destino: destino || null,
        mensagem,
      });
      if ("erro" in r) {
        setErro(r.erro);
        return;
      }
      setAviso("Pedido enviado. A troca acontece quando a pessoa aceitar.");
      setOrigem("");
      setOpcoes(null);
      setPessoa("");
      setDestino("");
      setMensagem("");
      router.refresh();
    });
  }

  function agir(acao: () => Promise<{ erro: string } | { sucesso: true }>) {
    setErro(null);
    iniciar(async () => {
      const r = await acao();
      if ("erro" in r) setErro(r.erro);
      else router.refresh();
    });
  }

  function descricao(t: TrocaLinha) {
    const meu = rotuloTeste(t.origem_slug, t.origem_leva);
    const dele = t.destino_slug ? rotuloTeste(t.destino_slug, t.destino_leva) : null;
    if (t.enviada) {
      return dele
        ? `Você passa “${meu}” para ${t.outra_pessoa} e assume “${dele}”.`
        : `Você passa “${meu}” para ${t.outra_pessoa}.`;
    }
    return dele
      ? `${t.outra_pessoa} passa “${meu}” para você e assume o seu “${dele}”.`
      : `${t.outra_pessoa} quer passar “${meu}” para você.`;
  }

  return (
    <div className="mt-6 flex flex-col gap-8">
      {erro && (
        <p className="rounded border border-alerta/40 bg-alerta/[0.06] px-3 py-2 text-sm text-alerta">
          {erro}
        </p>
      )}

      {recebidas.length > 0 && (
        <section>
          <h2 className="font-display text-lg text-ink">Pedidos para você</h2>
          <ul className="mt-3 flex flex-col gap-3">
            {recebidas.map((t) => (
              <li key={t.id} className="rounded-lg border border-signal/50 bg-paper-raised p-4">
                <p className="text-sm text-ink">{descricao(t)}</p>
                <p className="mt-0.5 text-xs text-ink-soft">
                  {t.projeto_nome} · {fmtData(t.created_at)}
                </p>
                {t.mensagem && (
                  <p className="mt-2 text-sm italic text-ink-soft">“{t.mensagem}”</p>
                )}
                <div className="mt-3 flex gap-2">
                  <button
                    type="button"
                    disabled={pendente}
                    onClick={() => agir(() => responderTroca(t.id, true))}
                    className="rounded border border-sucesso px-3 py-1 text-xs text-sucesso hover:bg-sucesso/10 disabled:opacity-50"
                  >
                    Aceitar troca
                  </button>
                  <button
                    type="button"
                    disabled={pendente}
                    onClick={() => agir(() => responderTroca(t.id, false))}
                    className="rounded border border-rule px-3 py-1 text-xs text-ink-soft hover:border-alerta hover:text-alerta disabled:opacity-50"
                  >
                    Recusar
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <h2 className="font-display text-lg text-ink">Pedir uma troca</h2>
        <p className="mt-1 max-w-2xl text-sm text-ink-soft">
          Escolha um teste seu em aberto e com quem quer trocar (só pessoas do
          mesmo projeto). Dá para trocar por um teste da outra pessoa ou só
          passar o seu. Nada muda até ela aceitar.
        </p>
        {meusTestes.length === 0 ? (
          <p className="mt-3 text-sm text-ink-soft">Você não tem testes em aberto para trocar.</p>
        ) : (
          <div className="mt-4 grid max-w-2xl gap-3 [&>*]:min-w-0">
            <label className="flex flex-col gap-1 text-xs text-ink-soft">
              Meu teste
              <select
                value={origem}
                onChange={(e) => escolherOrigem(e.target.value)}
                className={`${INPUT_SM} w-full`}
              >
                <option value="">Escolha…</option>
                {meusTestes.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.rotulo}
                  </option>
                ))}
              </select>
              {origem && (
                // Nome completo do teste e do projeto, quebrando a linha (a
                // lista suspensa corta texto longo).
                <span className="text-[11px] leading-snug text-ink">
                  {meusTestes.find((t) => t.id === origem)?.rotulo}
                  <span className="text-ink-soft"> · {meusTestes.find((t) => t.id === origem)?.projetoNome}</span>
                </span>
              )}
            </label>

            {carregando && <p className="text-xs text-ink-soft">Carregando pessoas do projeto…</p>}

            {opcoes && pessoas.length === 0 && (
              <p className="text-sm text-ink-soft">
                Não há outra pessoa no projeto que possa assumir este teste.
              </p>
            )}

            {opcoes && pessoas.length > 0 && (
              <>
                <label className="flex flex-col gap-1 text-xs text-ink-soft">
                  Trocar com
                  <select
                    value={pessoa}
                    onChange={(e) => {
                      setPessoa(e.target.value);
                      setDestino("");
                    }}
                    className={`${INPUT_SM} w-full`}
                  >
                    <option value="">Escolha…</option>
                    {pessoas.map(([id, nome]) => (
                      <option key={id} value={id}>
                        {nome}
                      </option>
                    ))}
                  </select>
                </label>

                {pessoa && (
                  <label className="flex flex-col gap-1 text-xs text-ink-soft">
                    Em troca de
                    <select
                      value={destino}
                      onChange={(e) => setDestino(e.target.value)}
                      className={`${INPUT_SM} w-full`}
                    >
                      <option value="">Nada — só passar o meu teste</option>
                      {testesDaPessoa.map((o) => (
                        <option key={o.projeto_teste_id!} value={o.projeto_teste_id!}>
                          {rotuloTeste(o.teste_slug!, o.leva)}
                          {o.papel === "ajudante" ? " (como ajudante)" : ""}
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                {pessoa && (
                  <label className="flex flex-col gap-1 text-xs text-ink-soft">
                    Mensagem (opcional)
                    <input
                      type="text"
                      value={mensagem}
                      onChange={(e) => setMensagem(e.target.value)}
                      placeholder="ex.: não consigo ir na quinta"
                      className={`${INPUT_SM} w-full`}
                    />
                  </label>
                )}

                <div>
                  <button
                    type="button"
                    disabled={!pessoa || pendente}
                    onClick={enviar}
                    className="rounded border border-signal px-3 py-1.5 text-sm text-signal hover:bg-signal/10 disabled:opacity-50"
                  >
                    {pendente ? "Enviando…" : "Enviar pedido de troca"}
                  </button>
                </div>
              </>
            )}
          </div>
        )}
        {aviso && <p className="mt-3 text-sm text-sucesso">{aviso}</p>}
      </section>

      {enviadas.length > 0 && (
        <section>
          <h2 className="font-display text-lg text-ink">Pedidos que você enviou</h2>
          <ul className="mt-3 flex flex-col gap-2">
            {enviadas.map((t) => (
              <li
                key={t.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-rule bg-paper-raised p-3"
              >
                <div>
                  <p className="text-sm text-ink">{descricao(t)}</p>
                  <p className="text-xs text-ink-soft">
                    Aguardando {t.outra_pessoa} · {fmtData(t.created_at)}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={pendente}
                  onClick={() => agir(() => cancelarTroca(t.id))}
                  className="text-xs text-ink-soft hover:text-alerta hover:underline disabled:opacity-50"
                >
                  Cancelar pedido
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {historico.length > 0 && (
        <section>
          <h2 className="font-display text-lg text-ink">Histórico</h2>
          <ul className="mt-3 flex flex-col gap-2">
            {historico.map((t) => (
              <li key={t.id} className="flex items-start justify-between gap-3 text-sm">
                <span className="text-ink-soft">{descricao(t)}</span>
                <Badge
                  tom={t.status === "aceita" ? "sucesso" : t.status === "recusada" ? "atencao" : "neutro"}
                >
                  {t.status}
                </Badge>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
