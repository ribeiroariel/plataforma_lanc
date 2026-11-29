// Embaralha uma lista (Fisher–Yates) sem alterar a original. Usado para a
// equipe aparecer em ordem diferente a cada visita (Quem somos e o quadro da
// página de notícias), sem sempre as mesmas pessoas no topo.
export function embaralhar<T>(lista: readonly T[]): T[] {
  const copia = [...lista];
  for (let i = copia.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copia[i], copia[j]] = [copia[j], copia[i]];
  }
  return copia;
}
