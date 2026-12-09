"use client";

import { useState } from "react";
import { Secao } from "@/components/lede";
import { botao } from "@/components/ui";
import { porcento, umaCasa } from "@/lib/google/desempenho";
import type { PaginaSemClique } from "@/lib/google/cliques";
import type { OpcaoDeTitulo } from "@/lib/anthropic";

// O ganho mais rápido que o painel sabe apontar: a página já aparece, o
// título não convence. Vem antes de "O que mudou" porque é o que dá para
// resolver hoje, e o efeito aparece em dias.
const semEsquema = (u: string) => u.replace(/^https?:\/\//, "");
const inteiro = (n: number) => n.toLocaleString("pt-BR");

export function SemClique({ paginas, nomeDoPeriodo }: { paginas: PaginaSemClique[]; nomeDoPeriodo: string }) {
  const total = paginas.reduce((s, p) => s + p.cliquesAMais, 0);
  return (
    <>
      <Secao>Páginas que o Google mostra e ninguém clica</Secao>
      <p className="text-sm text-slate-600 dark:text-slate-400">
        Chegando à metade da média de mercado para a posição em que já estão,
        estas páginas trariam cerca de {inteiro(total)} cliques a mais em{" "}
        {nomeDoPeriodo}, sem subir no Google. Trocar título e descrição costuma
        mexer no clique em poucos dias.
      </p>
      <ul className="mt-3">
        {paginas.map((p) => (
          <Linha key={p.pagina} p={p} />
        ))}
      </ul>
    </>
  );
}

function Linha({ p }: { p: PaginaSemClique }) {
  const [estado, setEstado] = useState<"parado" | "gerando" | "pronto">("parado");
  const [erro, setErro] = useState<string | null>(null);
  const [atual, setAtual] = useState<{ titulo: string | null; descricao: string | null } | null>(null);
  const [opcoes, setOpcoes] = useState<OpcaoDeTitulo[]>([]);
  const [copiado, setCopiado] = useState<number | null>(null);

  async function sugerir() {
    setEstado("gerando");
    setErro(null);
    try {
      const res = await fetch("/api/titulos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pagina: p.pagina, consultas: p.consultas, posicao: p.posicao }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErro(data.error ?? "Não foi possível sugerir títulos agora.");
        setEstado("parado");
        return;
      }
      setAtual(data.atual);
      setOpcoes(data.opcoes);
      setEstado("pronto");
    } catch {
      setErro("Não foi possível sugerir títulos agora. Tente de novo.");
      setEstado("parado");
    }
  }

  async function copiar(i: number, o: OpcaoDeTitulo) {
    try {
      await navigator.clipboard.writeText(`Título: ${o.titulo}\nDescrição: ${o.descricao}`);
      setCopiado(i);
    } catch {
      setErro("O navegador não deixou copiar. Selecione o texto e copie à mão.");
    }
  }

  return (
    <li className="border-b border-slate-200 py-3 last:border-0 dark:border-slate-800">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1">
          <a
            href={p.pagina}
            target="_blank"
            rel="noopener noreferrer"
            className="block break-all text-sm text-slate-900 hover:underline dark:text-slate-100"
          >
            {semEsquema(p.pagina)}
          </a>
          <p className="mt-0.5 text-sm text-slate-600 dark:text-slate-400">
            Posição {umaCasa(p.posicao)} · {inteiro(p.impressoes)} impressões ·{" "}
            {inteiro(p.cliques)} {p.cliques === 1 ? "clique" : "cliques"} ({porcento(p.ctr)}; a média
            nessa posição é {porcento(p.referencia)})
          </p>
          {p.consultas.length > 0 && (
            <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-400">
              Buscada como: {p.consultas.slice(0, 3).map((c) => `"${c}"`).join(", ")}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-3">
          <span className="tabular font-display text-sm text-slate-900 dark:text-slate-100">
            +{inteiro(p.cliquesAMais)} cliques
          </span>
          {estado !== "pronto" && (
            <button onClick={sugerir} disabled={estado === "gerando"} className={botao("secundario", "sm")}>
              {estado === "gerando" ? "Escrevendo..." : "Sugerir títulos"}
            </button>
          )}
        </div>
      </div>

      {erro && <p className="mt-2 text-sm text-nota-critico">{erro}</p>}

      {estado === "pronto" && (
        <div className="mt-3 space-y-3">
          {atual?.titulo && (
            <p className="text-sm text-slate-500 dark:text-slate-400">
              Hoje: <span className="text-slate-700 dark:text-slate-300">{atual.titulo}</span>
            </p>
          )}
          {opcoes.map((o, i) => (
            <div key={i} className="rounded-lg border border-slate-200 bg-white px-3 py-2.5 dark:border-slate-800 dark:bg-slate-900">
              <p className="text-sm font-medium text-cobalto-700 dark:text-cobalto-300">
                {o.titulo} <span className="tabular font-normal text-slate-500 dark:text-slate-400">({o.titulo.length})</span>
              </p>
              <p className="mt-0.5 text-sm text-slate-700 dark:text-slate-300">
                {o.descricao} <span className="tabular text-slate-500 dark:text-slate-400">({o.descricao.length})</span>
              </p>
              <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm text-slate-500 dark:text-slate-400">{o.porque}</p>
                <button onClick={() => copiar(i, o)} className={botao("secundario", "sm")}>
                  {copiado === i ? "Copiado" : "Copiar"}
                </button>
              </div>
            </div>
          ))}
          <p className="text-sm text-slate-500 dark:text-slate-400">
            A troca é feita no site do cliente, por quem cuida dele. Depois dela,
            o efeito aparece nesta tela em uma a duas semanas.
          </p>
        </div>
      )}
    </li>
  );
}
