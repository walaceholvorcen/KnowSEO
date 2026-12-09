// Páginas que o Google já mostra e quase ninguém clica.
//
// É o ganho mais rápido do SEO: a audiência já existe (a impressão é o
// Google entregando a página), e o que falta é o título convencer. Trocar
// título e descrição mexe no clique em dias, sem precisar subir uma posição -
// ao contrário do artigo novo num blog novo, que leva meses.
//
// Função pura sobre o que o Search Console devolve.
import type { LinhaDoGoogle } from "./desempenho.ts";

// CTR médio por posição na busca orgânica (Backlinko, 4 milhões de
// resultados). Referência de mercado, não promessa: varia por setor e por
// quanto anúncio e resposta de IA há acima do resultado.
const CTR_REFERENCIA = [27.6, 15.8, 11.0, 8.4, 6.3, 4.9, 3.9, 3.3, 2.7, 2.4];
/** Da posição 11 à 20 (segunda página), em porcentagem. */
const CTR_SEGUNDA_PAGINA = 1.0;

export function ctrDeReferencia(posicao: number): number {
  const p = Math.max(1, Math.round(posicao));
  return p <= 10 ? CTR_REFERENCIA[p - 1] : CTR_SEGUNDA_PAGINA;
}

export interface PaginaSemClique {
  pagina: string;
  impressoes: number;
  cliques: number;
  /** Em porcentagem. */
  ctr: number;
  posicao: number;
  /** CTR médio do mercado nessa posição, em porcentagem. */
  referencia: number;
  /** Cliques a mais no período se chegar à METADE da referência. */
  cliquesAMais: number;
  /** As buscas que mais mostram esta página: é delas que o título novo sai. */
  consultas: string[];
}

const MIN_IMPRESSOES = 50;
const POR_LISTA = 5;

export function paginasSemClique(
  paginas: LinhaDoGoogle[],
  consultaPagina: (LinhaDoGoogle & { pagina?: string })[],
): PaginaSemClique[] {
  const buscas = new Map<string, LinhaDoGoogle[]>();
  for (const l of consultaPagina) {
    if (!l.pagina) continue;
    buscas.set(l.pagina, [...(buscas.get(l.pagina) ?? []), l]);
  }

  return (
    paginas
      // Depois da segunda página quase ninguém rola: ali o problema é a
      // posição, não o título.
      //
      // Meta conservadora: metade da média do mercado. Prometer a média
      // inteira seria vender o melhor caso.
      .filter(
        (p) =>
          p.impressoes >= MIN_IMPRESSOES &&
          p.posicao <= 20 &&
          p.ctr * 100 < ctrDeReferencia(p.posicao) / 2,
      )
      .map((p) => {
        const referencia = ctrDeReferencia(p.posicao);
        const ctr = p.ctr * 100;
        const meta = referencia / 2;
        return {
          pagina: p.chave,
          impressoes: p.impressoes,
          cliques: p.cliques,
          ctr,
          posicao: p.posicao,
          referencia,
          cliquesAMais: Math.max(0, Math.round((p.impressoes * meta) / 100 - p.cliques)),
          consultas: (buscas.get(p.chave) ?? [])
            .sort((a, b) => b.impressoes - a.impressoes)
            .slice(0, 5)
            .map((l) => l.chave),
        };
      })
      .filter((p) => p.cliquesAMais >= 1)
      .sort((a, b) => b.cliquesAMais - a.cliquesAMais)
      .slice(0, POR_LISTA)
  );
}
