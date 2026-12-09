// Aviso de "cadeia fria" dos ensaios enzimáticos (SOD e CAT): orientação do
// laboratório (dezembro/2026), depois de leituras de SOD que fugiram do
// padrão porque o pirogalol e as amostras ficaram fora da geladeira durante
// a sessão. Aparece no protocolo (/testes/[slug]) e na aba Procedimento do
// teste. Não altera o texto do manual — é uma nota à parte, marcada como tal.

type Aviso = { titulo: string; itens: React.ReactNode[] };

const SOD: Aviso = {
  titulo: "Tudo na geladeira durante o SOD",
  itens: [
    <>
      <strong>Pirogalol sempre gelado.</strong> Divida o pirogalol do dia em{" "}
      <strong>2 frascos</strong> (com papel alumínio): um fica na geladeira enquanto você usa o
      outro, e vá revezando. Assim ele nunca passa muito tempo fora do frio. O pirogalol oxida
      sozinho com calor e luz — pirogalol “cansado” faz todas as amostras parecerem com muita SOD.
    </>,
    <>
      <strong>Catalase e tampão TRIS na geladeira</strong>, tirando só o que for pipetar.
    </>,
    <>
      <strong>Amostras na geladeira</strong> (ou no gelo) do descongelamento até a pipetagem.
    </>,
    <>
      <strong>Placa pré-pipetada vai para a geladeira.</strong> Se você deixar tudo pronto antes
      (tampão + catalase + amostra em todos os poços, faltando só o pirogalol), guarde a placa
      na geladeira até a hora de ler. O <strong>controle sem amostra</strong> segue exatamente o
      mesmo caminho (pipetado junto, guardado junto), para ser comparável.
    </>,
    <>
      <strong>Controle ao longo da sessão:</strong> leia o controle (pirogalol sem amostra) no
      início, e repita a cada 6–8 amostras. Só siga se ficar entre 0,030 e 0,070 ΔAbs/min — fora
      disso, algo mudou (pirogalol, temperatura ou pH) e as leituras seguintes não são confiáveis.
    </>,
  ],
};

const CAT: Aviso = {
  titulo: "Tudo na geladeira durante a CAT",
  itens: [
    <>
      <strong>Meio de reação (com H₂O₂) na geladeira</strong>, em frasco fechado com papel
      alumínio — o H₂O₂ se degrada com calor e luz. Se o meio for grande, divida em{" "}
      <strong>2 frascos</strong> e reveze: um na geladeira enquanto usa o outro.
    </>,
    <>
      <strong>Amostras na geladeira</strong> (ou no gelo) do descongelamento até a pipetagem.
    </>,
    <>
      <strong>Placa pré-pipetada vai para a geladeira.</strong> Se deixar as amostras já
      pipetadas na placa, guarde-a na geladeira até a hora de adicionar o meio de reação e ler.
    </>,
    <>
      <strong>Confira o meio ao longo da sessão:</strong> repita o controle do H₂O₂ (meio sem
      amostra, 0,70–0,85 Abs a 240 nm) se a sessão for longa.
    </>,
  ],
};

export function avisoCadeiaFria(slug: string): Aviso | null {
  if (slug.startsWith("sod-")) return SOD;
  if (slug.startsWith("cat-")) return CAT;
  return null;
}

export function AvisoCadeiaFria({ slug, className = "" }: { slug: string; className?: string }) {
  const aviso = avisoCadeiaFria(slug);
  if (!aviso) return null;
  return (
    <aside
      className={`rounded-lg border border-absorbance/40 bg-absorbance/[0.05] p-4 text-sm leading-relaxed text-ink-soft ${className}`}
    >
      <p className="flex items-center gap-2 font-medium text-ink">
        <span aria-hidden>❄</span> {aviso.titulo}
      </p>
      <ul className="mt-2 list-disc space-y-1.5 pl-5">
        {aviso.itens.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ul>
      <p className="mt-2 text-[11px]">Orientação do laboratório (dez/2026), complementar ao manual.</p>
    </aside>
  );
}
