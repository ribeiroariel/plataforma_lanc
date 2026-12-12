import { separarQsp, nomeSemQsp, type Componente } from "@/lib/reagentes";

// Tabela de componentes de uma receita. O solvente "q.s.p." vira a última
// linha como "completar até X" — é o volume FINAL na proveta/balão, não um
// volume a adicionar por cima dos sólidos.
export function ComponentesReceita({
  componentes,
  fmtQtd,
  compacta = false,
}: {
  componentes: Componente[];
  fmtQtd: (n: number) => string;
  compacta?: boolean;
}) {
  const { adicionar, completar } = separarQsp(componentes);
  const td = compacta ? "py-0.5" : "py-1";
  return (
    <table className="w-full border-collapse text-sm">
      <tbody>
        {adicionar.map((c, i) => (
          <tr key={i} className="border-b border-rule/60">
            <td className={`${td} pr-4 text-ink`}>{c.nome}</td>
            <td className={`${td} whitespace-nowrap font-mono tabular-nums text-ink`}>
              {fmtQtd(c.quantidade)} {c.unidade}
            </td>
          </tr>
        ))}
        {completar && (
          <tr className="border-b border-rule/60 last:border-0">
            <td className={`${td} pr-4 text-ink`}>
              Completar com {nomeSemQsp(completar.nome)} <strong>até</strong>
              <span className="block text-[11px] text-ink-soft">
                Dissolver numa parte do solvente e acertar o volume final na proveta ou no balão
                volumétrico — não somar esse volume aos sólidos.
              </span>
            </td>
            <td className={`${td} whitespace-nowrap align-top font-mono tabular-nums text-ink`}>
              {fmtQtd(completar.quantidade)} {completar.unidade}
            </td>
          </tr>
        )}
      </tbody>
    </table>
  );
}
