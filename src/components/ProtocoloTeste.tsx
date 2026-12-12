import { createHash } from "crypto";
import type { ReactNode } from "react";
import imagensTabelas from "@/lib/tabelas-protocolo.json";

// Renderiza o texto do protocolo (extraído do manual, ver content/testes/*.md)
// para ser seguido na bancada. Não altera o conteúdo — só dá estrutura:
// - ficha do ensaio no topo e sumário das seções;
// - procedimento em passos numerados; equipamentos em lista; cada reagente
//   com seu nome e preparo;
// - tabelas como imagem (geradas por scripts/gerar-tabelas-protocolos.mjs);
// - controle de qualidade em destaque, observações longas recolhidas;
// - referência e descarte sempre no fim.

// "39.5. TÍTULO" (seção) e também "39.5.2. Título" (subseção) — o nível vem
// da quantidade de números.
const RE_SECAO = /^(\d+(?:\.\d+)+)\.\s+(.*)$/;

// Capítulo novo no meio do texto ("38. DRIVE DE PESQUISA — ..."), em caixa alta.
const RE_CAPITULO = /^(\d+)\.\s+([^a-zà-ÿ]{4,})$/;

// Chaves da ficha quando o manual a escreve numa linha só
// ("Tecido/Amostra: Plasma. Ensaio: ... λ: 370 nm. Expressão: ...").
const RE_FICHA = /(Tecido\/Amostra|Ensaio|λ de leitura|λ|Tipo de cubeta|Expressão dos resultados|Expressão):\s*/;

// Seções que são uma sequência de ações na bancada: viram passos numerados.
const RE_PASSOS = /PROCEDIMENTO|CURVA PADRÃO|AMOSTRAS|FATIAS|HOMOGENEIZAÇÃO/i;
const RE_REAGENTES = /PREPARAÇÃO|^REAGENTES|AJUSTE DE pH/i;
const RE_EQUIPAMENTOS = /EQUIPAMENTOS/i;

// Acima disto a observação fica recolhida (só o assunto aparece). Na prática, a
// da diluição para cubeta grande, que tem mais de mil caracteres.
const OBS_LONGA = 600;

const ehLista = (l: string) => l.startsWith("- ") && l.length > 2;
const ehTabela = (l: string) => l.startsWith("|") && l.endsWith("|") && l.length > 1;
const ehSeparador = (l: string) => /^\|[\s:|-]+\|$/.test(l);
const ehObs = (l: string) => /^(Obs\.|Nota:)/i.test(l);
const ehAlerta = (l: string) => /^(IMPORTANTE|ATENÇÃO)/i.test(l);
const ehQualidade = (l: string) => /^Controle de Qualidade/i.test(l);

function celulasTabela(linha: string): string[] {
  return linha
    .slice(1, -1)
    .split("|")
    .map((c) => c.trim());
}

// Mesma conta de chave() em scripts/gerar-tabelas-protocolos.mjs.
function chaveTabela(linhas: string[][]): string {
  return createHash("sha1").update(JSON.stringify(linhas)).digest("hex").slice(0, 10);
}

// Siglas que continuam em maiúscula quando o título sai da caixa alta.
const SIGLAS = new Set([
  "DTNB", "TNB", "TBARS", "TBA", "SOD", "CAT", "ASS", "PBS", "BSA", "HRP", "DCIP",
  "DNPH", "DTT", "GSH", "TCA", "HCL", "KCL", "SDS", "EDTA", "NT", "POP", "FURB", "IBAMA",
  "CMA/SGA", "UV", "UV-VIS", "TECAN", "H₂O₂", "H2O2", "TRIS", "MDA",
]);

// O manual escreve os títulos de seção em CAIXA ALTA; na tela isso grita.
// Passa para frase, mantendo siglas (DTNB, T-SH, NP-SH, H₂O₂...).
export function tituloFrase(t: string): string {
  let primeira = true;
  return t
    .split(/(\s+)/)
    .map((w) => {
      if (/^\s+$/.test(w)) return w;
      const limpo = w.replace(/[(),:;.—–]/g, "");
      const ehSigla =
        SIGLAS.has(limpo.toUpperCase()) ||
        /\d/.test(limpo) ||
        // Unidades e fórmulas: "mM" não pode virar "mm", nem "pH" virar "ph".
        limpo === "M" ||
        (/^.+[A-Z]/.test(limpo) && /[a-z]/.test(limpo)) ||
        /^[A-Z]{1,3}-[A-Z]{1,3}$/.test(limpo);
      let out = ehSigla ? w : w.toLocaleLowerCase("pt-BR");
      if (primeira && /[A-Za-zÀ-ÿ]/.test(w)) {
        if (!ehSigla) out = out.charAt(0).toLocaleUpperCase("pt-BR") + out.slice(1);
        primeira = false;
      }
      return out;
    })
    .join("");
}

function ancora(t: string): string {
  return (
    "sec-" +
    t
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
  );
}

type Secao = { id: string; titulo: string; original: string; nivel: number; linhas: string[] };

function lerFicha(corpo: string[]): { pares: [string, string][]; resto: string[] } {
  if (corpo[0] === "Parâmetro" && corpo[1] === "Informação") {
    // Pares chave/valor, sempre terminando em "Expressão dos resultados".
    const ultimo = corpo.indexOf("Expressão dos resultados");
    const fim = ultimo >= 0 ? ultimo + 2 : 2;
    const pares: [string, string][] = [];
    for (let i = 2; i + 1 < fim; i += 2) pares.push([corpo[i], corpo[i + 1]]);
    return { pares, resto: corpo.slice(fim) };
  }
  if (corpo[0]?.startsWith("Tecido/Amostra:")) {
    const partes = corpo[0].split(RE_FICHA).slice(1);
    const pares: [string, string][] = [];
    for (let i = 0; i + 1 < partes.length; i += 2) {
      const chave =
        partes[i] === "λ" ? "λ de leitura" : partes[i] === "Expressão" ? "Expressão dos resultados" : partes[i];
      pares.push([chave, partes[i + 1].trim().replace(/\.$/, "")]);
    }
    return { pares, resto: corpo.slice(1) };
  }
  return { pares: [], resto: corpo };
}

export function ProtocoloTeste({ conteudo }: { conteudo: string }) {
  const linhas = conteudo
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  // Primeira linha é o título "N. NOME DO TESTE", redundante com o h1.
  const { pares, resto } = lerFicha(linhas.slice(1));

  const abertura: string[] = [];
  const secoes: Secao[] = [];
  const referencias: string[] = [];
  const descartes: string[] = [];
  const ids = new Map<string, number>();
  for (const l of resto) {
    const m = l.match(RE_SECAO) ?? l.match(RE_CAPITULO);
    if (m) {
      const base = ancora(m[2]);
      const n = (ids.get(base) ?? 0) + 1;
      ids.set(base, n);
      secoes.push({
        id: n > 1 ? `${base}-${n}` : base,
        titulo: tituloFrase(m[2]),
        original: m[2],
        // 39.5 -> seção (2 números); 39.5.2 -> subseção (3+)
        nivel: Math.max(2, m[1].split(".").length),
        linhas: [],
      });
    } else if (/^Referência:/i.test(l)) {
      referencias.push(l.replace(/^Referência:\s*/i, ""));
    } else if (/^Descarte\s*\(/i.test(l)) {
      descartes.push(l);
    } else {
      (secoes.at(-1)?.linhas ?? abertura).push(l);
    }
  }

  const sumario = secoes
    .filter((sec) => sec.nivel === 2)
    .map(({ id, titulo }) => ({ id, titulo }));
  if (descartes.length > 0) sumario.push({ id: "sec-descarte-residuos", titulo: "Descarte" });
  if (referencias.length > 0) sumario.push({ id: "sec-referencia", titulo: "Referência" });

  // Sem seções numeradas (preparo de fígado, eritrócitos...): a abertura é o
  // próprio passo a passo. As listas de referências e de valores não são.
  const aberturaEhPasso = secoes.length === 0 && /^\d+\.\s+PREPARO/i.test(linhas[0] ?? "");

  return (
    <div className="max-w-3xl">
      {pares.length > 0 && (
        <dl className="mb-6 grid gap-x-8 gap-y-3 border-y border-rule py-4 text-sm sm:grid-cols-2">
          {pares.map(([k, v]) => (
            <div key={k} className={k === "Ensaio" || k.startsWith("Expressão") ? "sm:col-span-2" : ""}>
              <dt className="text-xs text-ink-soft">{k}</dt>
              <dd className="mt-0.5 text-ink">{v}</dd>
            </div>
          ))}
        </dl>
      )}

      {sumario.length > 2 && (
        <nav aria-label="Nesta página" className="mb-8 text-sm print:hidden">
          <p className="mb-1 text-xs font-medium text-ink-soft">Nesta página</p>
          <ol className="grid gap-x-8 sm:grid-cols-2">
            {sumario.map((sec) => (
              <li key={sec.id} className="border-b border-rule/60">
                <a href={`#${sec.id}`} className="block py-2.5 text-absorbance hover:underline sm:py-1.5">
                  {sec.titulo}
                </a>
              </li>
            ))}
          </ol>
        </nav>
      )}

      {abertura.length > 0 && (
        <div className="flex flex-col gap-4">
          <Blocos linhas={abertura} tipo={aberturaEhPasso ? "passos" : "texto"} titulo="" />
        </div>
      )}

      {secoes.map((sec) => (
        <section key={sec.id} aria-labelledby={sec.id} className={sec.nivel >= 3 ? "mt-6" : "mt-10"}>
          {sec.nivel >= 3 ? (
            <h3 id={sec.id} className="mb-3 scroll-mt-24 text-base font-semibold text-ink">
              {sec.titulo}
            </h3>
          ) : (
            <TituloSecao id={sec.id}>{sec.titulo}</TituloSecao>
          )}
          <div className="flex flex-col gap-4">
            <Blocos linhas={sec.linhas} tipo={tipoSecao(sec.original)} titulo={sec.titulo} />
          </div>
        </section>
      ))}

      {descartes.length > 0 && (
        <section className="mt-10">
          <TituloSecao id="sec-descarte-residuos">Descarte</TituloSecao>
          {descartes.map((d, i) => (
            <p key={i} className="text-sm leading-relaxed text-ink">
              <ComRotulo texto={d} />
            </p>
          ))}
        </section>
      )}

      {referencias.length > 0 && (
        <section className="mt-10">
          <TituloSecao id="sec-referencia">Referência</TituloSecao>
          {referencias.map((r, i) => (
            <p key={i} className="break-words text-sm leading-relaxed text-ink-soft">
              {r}
            </p>
          ))}
        </section>
      )}
    </div>
  );
}

type TipoSecao = "passos" | "reagentes" | "equipamentos" | "texto";

function tipoSecao(titulo: string): TipoSecao {
  if (RE_EQUIPAMENTOS.test(titulo)) return "equipamentos";
  if (RE_REAGENTES.test(titulo)) return "reagentes";
  if (RE_PASSOS.test(titulo)) return "passos";
  return "texto";
}

function TituloSecao({ id, children }: { id: string; children: ReactNode }) {
  return (
    <h2
      id={id}
      className="mb-4 scroll-mt-24 border-b border-rule pb-1.5 font-display text-2xl text-ink"
    >
      {children}
    </h2>
  );
}

// Nome de reagente: linha curta, sem pontuação final ("SDS 8,1% (m/v) — estoque").
function ehNomeReagente(l: string): boolean {
  return l.length < 100 && !/[.;:]$/.test(l);
}

const CLASSE_TEXTO = "text-[15px] leading-relaxed text-ink";

function Blocos({ linhas: originais, tipo, titulo }: { linhas: string[]; tipo: TipoSecao; titulo: string }) {
  // Equipamentos: a lista inteira primeiro, as observações depois.
  const linhas =
    tipo === "equipamentos"
      ? [...originais.filter((l) => !ehObs(l)), ...originais.filter(ehObs)]
      : originais;
  const blocos: ReactNode[] = [];

  // Junta linhas seguidas do mesmo grupo (tabela, lista, passos).
  type Passo = { texto: string; anexos: ReactNode[] };
  let passos: Passo[] = [];
  let feitos = 0;
  const totalPassos = linhas.filter((l) => ehPasso(l)).length;
  const emPassos = tipo === "passos" && totalPassos > 1;

  function ehPasso(l: string): boolean {
    return (
      !ehTabela(l) && !ehLista(l) && !ehObs(l) && !ehAlerta(l) && !ehQualidade(l) && !/^Usar o procedimento descrito/.test(l)
    );
  }

  function fecharPassos() {
    if (passos.length === 0) return;
    const lista = passos;
    const inicio = feitos + 1;
    feitos += lista.length;
    passos = [];
    blocos.push(
      <ol key={`p${inicio}`} start={inicio} className="flex flex-col">
        {lista.map((p, i) => (
          <li key={i} className="flex gap-3 border-b border-rule/60 py-3 first:pt-0 last:border-0 sm:gap-4">
            <span aria-hidden className="w-6 shrink-0 text-right font-mono text-[15px] leading-relaxed text-absorbance">
              {inicio + i}
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-3">
              <p className={CLASSE_TEXTO}>
                <ComRotulo texto={p.texto} />
              </p>
              {p.anexos}
            </div>
          </li>
        ))}
      </ol>
    );
  }

  // Tabela e observação pertencem ao passo que acabou de ser descrito.
  function anexar(no: ReactNode) {
    if (passos.length > 0) passos[passos.length - 1].anexos.push(no);
    else blocos.push(no);
  }

  for (let i = 0; i < linhas.length; i++) {
    const l = linhas[i];

    if (ehTabela(l)) {
      const tabela: string[][] = [];
      const legenda = linhas[i - 1]?.endsWith(":") ? linhas[i - 1].slice(0, -1) : titulo;
      let j = i;
      for (; j < linhas.length && ehTabela(linhas[j]); j++) {
        if (!ehSeparador(linhas[j])) tabela.push(celulasTabela(linhas[j]));
      }
      if (tabela.length > 0) anexar(<TabelaProtocolo key={i} linhas={tabela} legenda={legenda} />);
      i = j - 1;
      continue;
    }

    // Lista: "- item", os itens de equipamento, ou linhas terminadas em ";"
    // (com a última, que fecha a enumeração).
    const ehItem = (k: number) =>
      ehLista(linhas[k] ?? "") ||
      (!emPassos &&
        ehPasso(linhas[k] ?? "") &&
        (tipo === "equipamentos"
          ? !/^Reagentes \(/.test(linhas[k])
          : linhas[k].endsWith(";") || (k > i && linhas[k - 1].endsWith(";"))));
    if (ehItem(i)) {
      const itens: string[] = [];
      let j = i;
      for (; j < linhas.length && ehItem(j); j++) itens.push(linhas[j].replace(/^- /, "").replace(/;$/, ""));
      anexar(
        <ul key={i} className="ml-5 flex list-disc flex-col gap-1.5 marker:text-absorbance">
          {itens.map((item, k) => (
            <li key={k} className={`pl-1 ${CLASSE_TEXTO}`}>
              {item}
            </li>
          ))}
        </ul>
      );
      i = j - 1;
      continue;
    }

    if (ehQualidade(l) || ehAlerta(l)) {
      anexar(<Aviso key={i} texto={l} />);
    } else if (ehObs(l)) {
      anexar(<Observacao key={i} texto={l} />);
    } else if (emPassos && ehPasso(l)) {
      passos.push({ texto: l.replace(/;$/, "."), anexos: [] });
    } else if (tipo === "reagentes" && ehNomeReagente(l)) {
      blocos.push(
        <h3 key={i} className="mt-3 -mb-2.5 text-[15px] font-semibold text-ink first:mt-0">
          {l}
        </h3>
      );
    } else {
      fecharPassos();
      blocos.push(
        <p key={i} className={`break-words ${CLASSE_TEXTO}`}>
          <ComRotulo texto={l} />
        </p>
      );
    }
  }
  fecharPassos();
  return <>{blocos}</>;
}

// "Leitura no Infinite 200 Pro: ..." — o começo em negrito ajuda a achar o
// passo certo. Só rótulos curtos, sem pontuação no meio.
function ComRotulo({ texto }: { texto: string }) {
  const m = texto.match(/^([^.:;=]{3,60}):\s+(.+)$/);
  if (!m) return <>{texto}</>;
  return (
    <>
      <strong className="font-semibold">{m[1]}:</strong> {m[2]}
    </>
  );
}

function Aviso({ texto }: { texto: string }) {
  const m = texto.match(/^(Controle de Qualidade[^:]*|IMPORTANTE|ATENÇÃO)[:\s]\s*(.*)$/i);
  const alerta = ehAlerta(texto);
  return (
    <div
      className={`rounded-sm border p-3 text-sm leading-relaxed text-ink ${
        alerta ? "border-alerta/40 bg-alerta/5" : "border-reagent/40 bg-reagent/5"
      }`}
    >
      <p className={`font-semibold ${alerta ? "text-alerta" : "text-reagent"}`}>
        {m ? (alerta ? tituloFrase(m[1]) : m[1].replace("Qualidade", "qualidade")) : "Atenção"}
      </p>
      <p className="mt-1">{m ? m[2].charAt(0).toLocaleUpperCase("pt-BR") + m[2].slice(1) : texto}</p>
    </div>
  );
}

function Observacao({ texto }: { texto: string }) {
  const m = texto.match(/^(?:Obs\.|Nota)\s*(?:—\s*([^:]+))?:\s*(.*)$/i);
  const assunto = m?.[1];
  const corpo = m?.[2] ?? texto;
  // Risco tóxico nunca fica recolhido.
  if (texto.length > OBS_LONGA && !/tóxic|cancer/i.test(texto)) {
    const inicio = corpo.split(/[:.;(—]/)[0].trim();
    const resumo = assunto ?? (inicio.length > 80 ? `${inicio.slice(0, 80).replace(/\s+\S*$/, "")}…` : inicio);
    return (
      <details className="text-sm leading-relaxed text-ink-soft">
        <summary className="cursor-pointer py-1 text-absorbance hover:underline">Observação: {resumo}</summary>
        <p className="mt-1.5">{corpo}</p>
      </details>
    );
  }
  return (
    <p className="text-sm leading-relaxed text-ink-soft">
      <span className="font-semibold">Obs.{assunto ? ` — ${assunto}` : ""}:</span> {corpo}
    </p>
  );
}

type ImagemTabela = { src: string; largura: number; altura: number };

// A tabela aparece como imagem; o mesmo conteúdo vai em HTML só para leitor
// de tela. Sem imagem gerada para ela, mostra a tabela em HTML.
function TabelaProtocolo({ linhas, legenda }: { linhas: string[][]; legenda: string }) {
  const img = (imagensTabelas as Record<string, { larga: ImagemTabela; estreita: ImagemTabela }>)[
    chaveTabela(linhas)
  ];
  if (!img) {
    return (
      <div className="overflow-x-auto">
        <TabelaHtml linhas={linhas} legenda={legenda} />
      </div>
    );
  }
  return (
    <div className="relative">
      <a href={img.larga.src} target="_blank" rel="noopener" title="Abrir a tabela em tamanho maior" className="block">
        <picture>
          <source
            media="(max-width: 639px)"
            srcSet={img.estreita.src}
            width={img.estreita.largura}
            height={img.estreita.altura}
          />
          {/* PNG já pronto nas duas larguras: não passa pelo otimizador. */}
          <img
            src={img.larga.src}
            width={img.larga.largura}
            height={img.larga.altura}
            alt={`Tabela: ${legenda}`}
            className="h-auto w-full rounded-sm border border-rule sm:max-w-[680px]"
          />
        </picture>
      </a>
      <div className="sr-only">
        <TabelaHtml linhas={linhas} legenda={legenda} />
      </div>
    </div>
  );
}

function TabelaHtml({ linhas, legenda }: { linhas: string[][]; legenda: string }) {
  const [cabecalho, ...corpo] = linhas;
  return (
    <table className="w-full border-collapse text-sm">
      <caption className="sr-only">{legenda}</caption>
      <thead>
        <tr className="border-b border-rule text-left text-xs text-ink-soft">
          {cabecalho.map((c, i) => (
            <th key={i} scope="col" className="py-2 pr-4 font-medium">
              {c}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {corpo.map((linha, r) => (
          <tr key={r} className="border-b border-rule/60">
            {linha.map((cel, c) => (
              <td key={c} className={`py-1.5 pr-4 text-ink ${c === 0 ? "" : "font-mono tabular-nums"}`}>
                {cel}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
