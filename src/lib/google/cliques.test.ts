import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { ctrDeReferencia, paginasSemClique } from "./cliques.ts";

const p = (chave: string, posicao: number, impressoes: number, cliques: number) => ({
  chave,
  posicao,
  impressoes,
  cliques,
  ctr: impressoes ? cliques / impressoes : 0,
});

describe("páginas que o Google mostra e ninguém clica", () => {
  test("referência por posição, e segunda página a 1%", () => {
    assert.equal(ctrDeReferencia(1), 27.6);
    assert.equal(ctrDeReferencia(3.4), 11.0);
    assert.equal(ctrDeReferencia(14), 1.0);
  });

  test("posição 5 com 0,5% de clique é oportunidade; meta é metade da média", () => {
    const r = paginasSemClique([p("/a", 5, 1000, 5)], []);
    assert.equal(r.length, 1);
    // metade de 6,3% de 1000 = 31,5 → 32 menos os 5 que já vieram
    assert.equal(r[0].cliquesAMais, 27);
  });

  test("quem já clica na média, pouca impressão ou posição ruim fica de fora", () => {
    const r = paginasSemClique(
      [p("/boa", 5, 1000, 70), p("/pouca", 5, 20, 0), p("/longe", 35, 5000, 0)],
      [],
    );
    assert.deepEqual(r, []);
  });

  test("traz as buscas que mais mostram a página, da maior para a menor", () => {
    const r = paginasSemClique(
      [p("/a", 8, 900, 0)],
      [
        { ...p("busca pequena", 8, 10, 0), pagina: "/a" },
        { ...p("busca grande", 8, 800, 0), pagina: "/a" },
        { ...p("outra pagina", 8, 500, 0), pagina: "/b" },
      ],
    );
    assert.deepEqual(r[0].consultas, ["busca grande", "busca pequena"]);
  });

  test("ordena pelo ganho em cliques", () => {
    const r = paginasSemClique([p("/menor", 9, 300, 0), p("/maior", 4, 2000, 2)], []);
    assert.deepEqual(r.map((x) => x.pagina), ["/maior", "/menor"]);
  });
});
