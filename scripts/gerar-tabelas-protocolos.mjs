// Gera as imagens das tabelas dos protocolos (/testes/[slug]).
//
// A fonte de cada tabela é o markdown "| a | b |" em content/testes/*.md. Este
// script desenha cada uma em PNG, em duas larguras (computador e celular), e
// grava src/lib/tabelas-protocolo.json, que o componente ProtocoloTeste usa
// para achar a imagem pelo conteúdo da tabela. Se alguém editar uma tabela e
// esquecer de rodar isto, o site mostra a tabela em HTML (nunca a imagem velha).
//
// Uso (precisa do Google Chrome e de internet, por causa das fontes):
//   node scripts/gerar-tabelas-protocolos.mjs
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CHROME =
  process.env.CHROME_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const ORIGEM = "content/testes";
const DESTINO = "public/protocolos/tabelas";
const MANIFESTO = "src/lib/tabelas-protocolo.json";
const TAMANHOS = { larga: { largura: 680, escala: 2 }, estreita: { largura: 340, escala: 3 } };

const celulas = (l) => l.slice(1, -1).split("|").map((c) => c.trim());
// Mesma conta de chaveTabela() em src/components/ProtocoloTeste.tsx.
const chave = (linhas) => createHash("sha1").update(JSON.stringify(linhas)).digest("hex").slice(0, 10);

const tabelas = new Map();
for (const arq of fs.readdirSync(ORIGEM).filter((f) => f.endsWith(".md")).sort()) {
  const linhas = fs.readFileSync(path.join(ORIGEM, arq), "utf8").split(/\r?\n/).map((l) => l.trim());
  let atual = [];
  let n = 0;
  for (const l of [...linhas, ""]) {
    if (l.startsWith("|") && l.endsWith("|") && l.length > 1) {
      if (!/^\|[\s:|-]+\|$/.test(l)) atual.push(celulas(l));
      continue;
    }
    if (atual.length > 0) {
      n++;
      const k = chave(atual);
      if (!tabelas.has(k)) tabelas.set(k, { nome: `${arq.replace(/\.md$/, "")}-${n}-${k.slice(0, 6)}`, linhas: atual });
      atual = [];
    }
  }
}

const esc = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const numerica = (linhas, c) => linhas.slice(1).every((l) => /^(—|[\d.,]+(\s*\([\d+]+\))?)$/.test(l[c] ?? ""));

function html(linhas, estreita) {
  const [cab, ...corpo] = linhas;
  const cls = cab.map((_, c) => (c > 0 && numerica(linhas, c) ? "n" : ""));
  const tr = (l, tag) => `<tr>${l.map((t, c) => `<${tag} class="${cls[c]}">${esc(t)}</${tag}>`).join("")}</tr>`;
  return `<!doctype html><meta charset="utf-8">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=Public+Sans:wght@400;600&display=block">
<style>
::-webkit-scrollbar{display:none}*{box-sizing:border-box}body{margin:0;background:#faf9f6;color:#1c1a15;font:400 ${estreita ? 12 : 15}px/1.4 "Public Sans",sans-serif}
table{width:100%;border-collapse:collapse}
th,td{text-align:left;vertical-align:top;padding:${estreita ? "7px 6px" : "10px 16px"};overflow-wrap:break-word}
th{font-weight:600;font-size:${estreita ? 11 : 13}px;color:#24427a;vertical-align:bottom;border-bottom:1.5px solid #24427a}
td{border-bottom:1px solid #e7e2d8}tr:last-child td{border-bottom:0}
td:first-child{font-weight:600}
.n{text-align:right}td.n{font-family:"IBM Plex Mono",monospace;font-weight:500}
</style><table><thead>${tr(cab, "th")}</thead><tbody>${corpo.map((l) => tr(l, "td")).join("")}</tbody></table>`;
}

// --- Chrome sem janela, comandado pelo protocolo de depuração ---
const perfil = fs.mkdtempSync(path.join(os.tmpdir(), "tabelas-"));
const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${perfil}`, "about:blank"]);
process.on("exit", () => chrome.kill());
const ws = await new Promise((ok, erro) => {
  chrome.on("error", erro);
  chrome.stderr.on("data", (d) => {
    const m = String(d).match(/ws:\/\/\S+/);
    if (m) ok(new WebSocket(m[0]));
  });
});
await new Promise((ok) => ws.addEventListener("open", ok));
let id = 0;
const espera = new Map();
ws.addEventListener("message", (e) => {
  const m = JSON.parse(e.data);
  const p = espera.get(m.id);
  if (!p) return;
  espera.delete(m.id);
  if (m.error) p.erro(new Error(m.error.message));
  else p.ok(m.result);
});
let sessionId;
const cmd = (method, params = {}) =>
  new Promise((ok, erro) => {
    espera.set(++id, { ok, erro });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });

const { targetId } = await cmd("Target.createTarget", { url: "about:blank" });
({ sessionId } = await cmd("Target.attachToTarget", { targetId, flatten: true }));
const avaliar = async (expression) => {
  const r = await cmd("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
  return r.result.value;
};

fs.rmSync(DESTINO, { recursive: true, force: true });
fs.mkdirSync(DESTINO, { recursive: true });
const manifesto = {};
const { frameTree } = await cmd("Page.getFrameTree");
for (const [k, t] of tabelas) {
  manifesto[k] = {};
  for (const [tam, { largura, escala }] of Object.entries(TAMANHOS)) {
    await cmd("Emulation.setDeviceMetricsOverride", { width: largura, height: 100, deviceScaleFactor: escala, mobile: false });
    await cmd("Page.setDocumentContent", { frameId: frameTree.frame.id, html: html(t.linhas, tam === "estreita") });
    let m = await avaliar(`(async()=>{
      await Promise.all([...document.querySelectorAll("link")].map(l=>l.sheet||new Promise((a,b)=>{l.onload=a;l.onerror=()=>b(new Error("fontes"))})));
      await document.fonts.ready;
      const t=document.querySelector("table");
      return {h:Math.ceil(t.getBoundingClientRect().height),w:t.scrollWidth,fonte:document.fonts.check('600 15px "Public Sans"')}})()`);
    if (!m.fonte) throw new Error("Fonte Public Sans não carregou (sem internet?)");
    // Tabela com palavras longas no celular: aperta um pouco a letra.
    for (const px of [11, 10.5, 10]) {
      if (m.w <= largura) break;
      m = await avaliar(`(()=>{
        document.body.style.fontSize="${px}px";
        document.querySelectorAll("th,td").forEach(c=>{c.style.padding="6px 3px";c.style.fontSize="${px}px"});
        const t=document.querySelector("table");
        return {h:Math.ceil(t.getBoundingClientRect().height),w:t.scrollWidth,fonte:true}})()`);
    }
    if (m.w > largura) throw new Error(`${t.nome}: tabela não cabe em ${largura}px (${m.w}px)`);
    const { data } = await cmd("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: true,
      clip: { x: 0, y: 0, width: largura, height: m.h, scale: 1 },
    });
    const arquivo = `${t.nome}-${tam}.png`;
    fs.writeFileSync(path.join(DESTINO, arquivo), Buffer.from(data, "base64"));
    manifesto[k][tam] = { src: `/protocolos/tabelas/${arquivo}`, largura, altura: m.h };
  }
}
fs.writeFileSync(MANIFESTO, JSON.stringify(manifesto, null, 2) + "\n");
console.log(`${tabelas.size} tabelas em ${DESTINO}`);
await cmd("Browser.close").catch(() => {});
ws.close();
