import { readFileSync, existsSync } from "fs";
import path from "path";
import { nomeTecido } from "./tecidos";

// Alguns protocolos do manual (hipocampo, cerebelo, rins, eritrócitos,
// plasma, fígado) dizem "Idêntico à seção X" em vez de repetir
// Princípio/Equipamentos/Preparação. No site cada aba precisa ser completa,
// então aqui a gente COMPÕE o protocolo do tecido variante reaproveitando o
// texto exato do protocolo-base de córtex do mesmo ensaio (que veio direto
// do manual — nenhum número é redigitado). Hipocampo e cerebelo usam o
// mesmíssimo protocolo do córtex (mesma homogeneização, mesmos volumes) —
// só o rótulo do tecido muda.

const SUFIXOS_TECIDO = [
  "-hipocampo",
  "-cerebelo",
  "-rins",
  "-eritrocitos",
  "-plasma",
  "-figado",
];

const RE_SECAO = /^\d+\.\d+\.\s+(.+)$/;

function dirTestes() {
  return path.join(process.cwd(), "content", "testes");
}

/** Texto do protocolo, com quebras de linha normalizadas (CRLF no Windows). */
function lerMd(slug: string): string {
  return readFileSync(path.join(dirTestes(), `${slug}.md`), "utf-8").replace(/\r\n/g, "\n");
}

/** slug do mesmo ensaio na base "córtex", ou null se não for variante. */
function slugBase(slug: string): string | null {
  if (slug.endsWith("-cortex")) return null;
  if (
    slug.startsWith("preparo-amostras") ||
    slug.startsWith("valores-referencia") ||
    slug.startsWith("tampoes") ||
    slug.startsWith("referencias")
  ) {
    return null;
  }
  const sufixo = SUFIXOS_TECIDO.find((s) => slug.endsWith(s));
  if (!sufixo) return null;
  const prefixo = slug.slice(0, -sufixo.length);
  const base = `${prefixo}-cortex`;
  return existsSync(path.join(dirTestes(), `${base}.md`)) ? base : null;
}

function valorMeta(linhas: string[], chave: string): string | null {
  const i = linhas.findIndex((l) => l.trim() === chave);
  return i >= 0 && i + 1 < linhas.length ? linhas[i + 1] : null;
}

/** Índice da linha (0-based) do valor de "Expressão dos resultados". */
function fimMetadados(linhas: string[]): number {
  const i = linhas.findIndex((l) => l.trim() === "Expressão dos resultados");
  return i >= 0 ? i + 1 : -1;
}

function indiceSecao(linhas: string[], regexTitulo: RegExp): number {
  return linhas.findIndex((l) => {
    const m = l.match(RE_SECAO);
    return m ? regexTitulo.test(m[1]) : false;
  });
}

/**
 * Devolve o conteúdo do protocolo já completo. Para variantes, injeta as
 * seções compartilhadas do córtex/rins; para os demais, devolve como está.
 */
export function conteudoProtocolo(slug: string): string {
  const bruto = lerMd(slug);
  const base = slugBase(slug);
  if (!base) return bruto;

  const varLinhas = bruto.split("\n");
  const baseLinhas = lerMd(base).split("\n");

  const fimMeta = fimMetadados(varLinhas);
  const idxPrincipio = indiceSecao(baseLinhas, /PRINCÍPIO/i);
  // O Lowry não tem seção "Procedimento": a bancada começa na curva padrão.
  const idxProcedimento = indiceSecao(baseLinhas, /PROCEDIMENTO|CURVA PADRÃO/i);
  const idxExpressao = indiceSecao(baseLinhas, /EXPRESSÃO/i);
  if (fimMeta < 0 || idxPrincipio < 0 || idxProcedimento < 0) {
    return bruto; // formato inesperado — melhor não arriscar, mostra o cru
  }

  // Metadados da variante (com "Idêntico à seção N" resolvido pelo Ensaio base).
  const ensaioBase = valorMeta(baseLinhas, "Ensaio") ?? "";
  const metadados = varLinhas
    .slice(0, fimMeta + 1)
    .map((l) => (/Idêntico à seção/i.test(l) && ensaioBase ? ensaioBase : l));

  // Seções compartilhadas do base: Princípio + Equipamentos + Preparação
  // (tudo entre PRINCÍPIO e PROCEDIMENTO).
  const compartilhado = baseLinhas.slice(idxPrincipio, idxProcedimento);

  // Expressão dos resultados do base (da seção EXPRESSÃO até antes do Descarte).
  let expressao: string[] = [];
  if (idxExpressao >= 0) {
    let fimExpr = baseLinhas.length;
    for (let i = idxExpressao + 1; i < baseLinhas.length; i++) {
      if (/^Descarte/i.test(baseLinhas[i].trim())) {
        fimExpr = i;
        break;
      }
    }
    expressao = baseLinhas.slice(idxExpressao, fimExpr);
  }

  // Corpo da variante (procedimento específico do tecido) e o Descarte dela.
  const corpoVar = varLinhas.slice(fimMeta + 1).filter((l) => l.trim() !== "");
  const procedimentoVar = corpoVar.filter((l) => !/^Descarte/i.test(l.trim()));
  const descarteVar = corpoVar.filter((l) => /^Descarte/i.test(l.trim()));

  const nomeDoTecido = (() => {
    if (slug.endsWith("-figado")) return nomeTecido("figado");
    if (slug.endsWith("-eritrocitos")) return nomeTecido("eritrocitos");
    if (slug.endsWith("-plasma")) return nomeTecido("plasma");
    if (slug.endsWith("-hipocampo")) return nomeTecido("hipocampo");
    if (slug.endsWith("-cerebelo")) return nomeTecido("cerebelo");
    if (slug.endsWith("-rins")) return nomeTecido("rins");
    return "";
  })();

  // "Usar o procedimento descrito na seção N, sem alterações": a seção N é a do
  // córtex, em outra aba. Traz os passos (e a tabela de pipetagem) para cá.
  if (procedimentoVar.some((l) => /^Usar o procedimento descrito .*sem alterações/i.test(l))) {
    const fimProc = baseLinhas.findIndex(
      (l, i) => i > idxProcedimento && (/^Descarte/i.test(l.trim()) || i === idxExpressao)
    );
    const passos = baseLinhas.slice(idxProcedimento, fimProc < 0 ? undefined : fimProc);
    // As seções do córtex mantêm o próprio título quando são mais de uma
    // (ex.: determinação total e tióis livres); sozinha, o título é redundante.
    const umaSecao = passos.filter((l) => RE_SECAO.test(l)).length === 1;
    procedimentoVar.push(...(umaSecao ? passos.slice(1) : passos));
  }

  // "seção N" é a numeração do manual impresso; aqui os passos vêm logo abaixo.
  const procedimento = procedimentoVar.map((l) =>
    l.replace(
      /^Usar o procedimento descrito na seção (\d+), sem alterações/i,
      "Usar o procedimento do córtex cerebral (seção $1 do manual, passos abaixo), sem alterações"
    )
  );

  const partes = [
    ...metadados,
    "",
    ...compartilhado,
    `0.1. PROCEDIMENTO${nomeDoTecido ? ` — ${nomeDoTecido}` : ""}`,
    ...procedimento,
    ...(expressao.length > 0 ? ["", ...expressao] : []),
    ...descarteVar,
  ];

  return partes.join("\n");
}
