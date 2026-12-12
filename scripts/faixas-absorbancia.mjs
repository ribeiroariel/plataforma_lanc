// Converte as faixas de "Valores de referência" em absorbância esperada e
// grava a seção "FAIXAS EM ABSORBÂNCIA" no fim de content/testes/valores-referencia-*.md.
//
//   A = valor (nmol/mg) × proteína (mg/mL) × fração da amostra no volume lido × ε (mL/nmol)
//
// Extremos: menor valor com a menor proteína; maior valor com a maior. Volumes,
// diluições e ε são os do protocolo de cada ensaio. Depois de rodar, gerar as
// imagens: node scripts/gerar-tabelas-protocolos.mjs
import fs from "node:fs";

const EPS = { cat: 0.0436, tbars: 0.156, tnb: 0.0136, carb: 0.022 }; // CAT: mL/µmol; demais: mL/nmol
const f = (x) => {
  const casas = x < 0.1 ? 3 : 2;
  return x.toFixed(casas).replace(".", ",");
};
const faixa = ([v1, v2], [p1, p2], k) => `${f(v1 * p1 * k)}–${f(v2 * p2 * k)}`;

// Fator (fração da amostra no volume lido × ε) de cada ensaio.
const K = {
  cat: (dil = 1) => (10 / 250 / dil) * EPS.cat,
  tbars: (200 / 1700) * EPS.tbars,
  tbars2: (400 / 2200) * EPS.tbars, // plasma e fígado
  tsh: (50 / 1060) * EPS.tnb,
  npsh: (50 / 1060 / 2) * EPS.tnb, // sobrenadante do ASS está 1:2
  carb: (200 / 600) * EPS.carb,
  tiol: (200 / 2200) * EPS.tnb,
};

const L = {
  cat: "240 nm, queda por minuto",
  sod: "420 nm, subida por minuto",
  tbars: "535 nm, zerado no branco",
  sh: "412 nm, menos os brancos",
  diss: "412 nm, total menos tióis livres",
  carb: "370 nm, menos o branco da amostra",
  asc: "520 nm",
  h2o2: "610 nm",
  lowry: "650 nm",
};
const SOD = ["SOD", L.sod, "Abaixo do controle do dia (0,030–0,070); metade dele = 50% de inibição"];
const ASC = ["Ácido ascórbico", L.asc, "Só pela curva do dia (a cor cai quando há mais ascorbato)"];
const lowry = (t) => ["Proteínas (Lowry)", L.lowry, t];

const encefalo = (p) => [
  ["CAT", L.cat, faixa([15, 40], p, K.cat())],
  SOD,
  ["TBARS", L.tbars, faixa([0.4, 1.8], p, K.tbars)],
  ["T-SH (tióis totais)", L.sh, faixa([20, 50], p, K.tsh)],
  ["NP-SH (GSH)", L.sh, faixa([8, 20], p, K.npsh)],
  ["Dissulfetos", L.diss, faixa([1, 8], p, 2 * K.tiol)],
  ["Proteínas carboniladas", L.carb, faixa([0.2, 1.5], p, K.carb)],
  ASC,
  ["H₂O₂ tecidual", L.h2o2, "Só pela curva do dia"],
  lowry("Entre os tubos de 20 e 60 µg da curva do dia"),
];
const P = { cortex: [2, 6], figado: [5, 15], eritro: [20, 75], plasma: [55, 75] };

const PROT_CORTEX = "proteína de 2–6 mg/mL, a faixa do Lowry de córtex";
const tecidos = {
  cortex: { proteina: PROT_CORTEX, linhas: encefalo(P.cortex) },
  hipocampo: { proteina: `${PROT_CORTEX} (provisória para hipocampo)`, linhas: encefalo(P.cortex) },
  cerebelo: { proteina: `${PROT_CORTEX} (provisória para cerebelo)`, linhas: encefalo(P.cortex) },
  rins: {
    proteina: `${PROT_CORTEX} (provisória: o manual não traz faixa de proteína para rins)`,
    linhas: [
      ["CAT", L.cat, faixa([30, 80], P.cortex, K.cat())],
      SOD,
      ["TBARS", L.tbars, faixa([0.3, 1.5], P.cortex, K.tbars)],
    ],
    extra: ["Obs.: CAT — queda acima de ≈ 0,40 por minuto consome quase todo o H₂O₂ antes dos 100 s e a curva deixa de ser reta. Nesse caso, diluir a amostra e repetir."],
  },
  eritrocitos: {
    proteina: "proteína de 20–75 mg/mL no lisado, supondo que a faixa de 0,4–1,5 mg/mL do Lowry seja a do lisado diluído 1:50 (a confirmar no laboratório)",
    linhas: [
      ["CAT", L.cat, faixa([180, 400], P.eritro, K.cat(100))],
      SOD,
      ["TBARS", L.tbars, faixa([0.3, 1.5], P.eritro, K.tbars)],
      ["NP-SH (GSH)", L.sh, faixa([2, 6], P.eritro, K.npsh)],
      ["Prot. carboniladas", L.carb, faixa([0.3, 1.8], P.eritro, K.carb)],
      lowry("Lisado 1:50: até o tubo de 20 µg da curva do dia"),
    ],
    extra: ["Obs.: a hemoglobina também absorve em 370, 412 e 420 nm. Sem descontar o branco da amostra, a leitura de eritrócitos fica acima destas faixas. TBARS acima de ≈ 1,0: diluir o lisado 1:2 em KCl 1,15% e repetir."],
  },
  plasma: {
    proteina: "proteína plasmática de 55–75 mg/mL, valor usual para ratos que não está no manual (TBARS não depende dela, porque é expresso por mL)",
    linhas: [
      ["TBARS", L.tbars, faixa([0.5, 2.5], [1, 1], K.tbars2)],
      ["T-SH", L.sh, faixa([8, 20], P.plasma, K.tsh)],
      ["Proteínas carboniladas", L.carb, faixa([0.1, 1.2], P.plasma, K.carb)],
      ASC,
    ],
  },
  figado: {
    proteina: "proteína de 5–15 mg/mL, a faixa do Lowry de fígado",
    linhas: [
      ["CAT", L.cat, faixa([50, 150], P.figado, K.cat(10))],
      SOD,
      ["TBARS", L.tbars, faixa([0.3, 1.5], P.figado, K.tbars2)],
      ["T-SH", L.sh, faixa([15, 40], P.figado, K.tsh)],
      ["NP-SH (GSH)", L.sh, faixa([10, 30], P.figado, K.npsh)],
      ["Proteínas carboniladas", L.carb, faixa([0.3, 2], P.figado, K.carb)],
      lowry("50–150 µg por tubo: acima do tubo de 80 µg, diluir e repetir"),
      ["Tióis livres", "412 nm", faixa([5, 20], P.figado, K.tiol)],
      ASC,
    ],
  },
};

const TITULO = "1. FAIXAS EM ABSORBÂNCIA";
for (const [tecido, { proteina, linhas, extra = [] }] of Object.entries(tecidos)) {
  const arq = `content/testes/valores-referencia-${tecido}.md`;
  const bruto = fs.readFileSync(arq, "utf8");
  const eol = bruto.includes("\r\n") ? "\r\n" : "\n";
  const base = bruto.replace(/\r\n/g, "\n").split(`\n${TITULO}`)[0].trimEnd();
  const secao = [
    TITULO,
    "Absorbância que o grupo controle deve dar no aparelho, para conferir na bancada antes de calcular. É uma estimativa calculada a partir da tabela acima, não um valor publicado.",
    "| Ensaio | Leitura | Absorbância esperada (controle) |",
    "| --- | --- | --- |",
    ...linhas.map((l) => `| ${l.join(" | ")} |`),
    `Obs.: Como foi calculado — valor esperado × proteína × fração da amostra no volume lido × ε do protocolo, com ${proteina}. O limite de baixo usa o menor valor com a menor proteína; o de cima, o maior com a maior.`,
    "Obs.: Vale para os volumes do protocolo e caminho óptico de 1 cm (cubeta ou microcubeta). Na microplaca de 96 poços com 250 µL, o caminho é de ≈ 0,7 cm: multiplicar a faixa por 0,7.",
    "Obs.: Fora da faixa não invalida a leitura sozinho: conferir a proteína da amostra, os brancos e a diluição. O resultado que vale é o normalizado por proteína.",
    ...extra,
  ];
  fs.writeFileSync(arq, [base, ...secao, ""].join("\n").replace(/\n/g, eol));
  console.log(`== ${tecido}`);
  for (const l of linhas) console.log("  " + l.join(" | "));
}
