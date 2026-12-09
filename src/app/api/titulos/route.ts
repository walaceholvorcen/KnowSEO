import { NextResponse } from "next/server";
import { requireUserAndWorkspace, getBlogAtivo } from "@/lib/workspace";
import { barrarSemLiberacao } from "@/lib/limite-de-uso";
import { sugerirTitulos } from "@/lib/anthropic";
import { fetchComStatus } from "@/lib/crawler";
import { isAiConfigured, AI_NOT_CONFIGURED_MESSAGE, mensagemDeFalhaDaIA } from "@/lib/ai-config";
import type { BrandDna } from "@/types";

// Lê o título e a descrição que a página tem HOJE: a sugestão precisa saber
// o que está perdendo o clique. Passa pelo fetch com guarda de SSRF do
// crawler - o endereço vem do navegador.
async function lerCabecalho(pagina: string) {
  const r = await fetchComStatus(pagina);
  if (!r?.res.ok) return { titulo: null, descricao: null };
  const html = (await r.res.text()).slice(0, 200_000);
  const titulo = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim() ?? null;
  const descricao =
    html.match(/<meta[^>]+name=["']description["'][^>]*content=["']([^"']*)["']/i)?.[1] ??
    html.match(/<meta[^>]+content=["']([^"']*)["'][^>]*name=["']description["']/i)?.[1] ??
    null;
  return { titulo, descricao };
}

export async function POST(request: Request) {
  const { supabase, workspace } = await requireUserAndWorkspace();
  const semLiberacao = barrarSemLiberacao(workspace);
  if (semLiberacao) return semLiberacao;
  if (!isAiConfigured()) {
    return NextResponse.json({ error: AI_NOT_CONFIGURED_MESSAGE }, { status: 503 });
  }

  const { pagina, consultas, posicao } = (await request.json()) as {
    pagina?: string;
    consultas?: string[];
    posicao?: number;
  };
  if (!pagina || !/^https?:\/\//.test(pagina)) {
    return NextResponse.json({ error: "Página inválida." }, { status: 400 });
  }

  const blog = await getBlogAtivo(supabase, workspace.id);
  if (!blog) return NextResponse.json({ error: "blog not found" }, { status: 404 });

  const [{ data: dna }, atual] = await Promise.all([
    supabase.from("brand_dna").select("*").eq("blog_id", blog.id).maybeSingle(),
    lerCabecalho(pagina),
  ]);

  try {
    const opcoes = await sugerirTitulos({
      blog,
      dna: dna as BrandDna | null,
      pagina,
      tituloAtual: atual.titulo,
      descricaoAtual: atual.descricao,
      consultas: (consultas ?? []).slice(0, 5).map((c) => String(c).slice(0, 120)),
      posicao: Number(posicao) || 10,
    });
    return NextResponse.json({ atual, opcoes });
  } catch (err) {
    console.error("[titulos] falha na IA", err);
    return NextResponse.json(
      { error: mensagemDeFalhaDaIA(err, "Não foi possível sugerir títulos agora. Tente de novo.") },
      { status: 502 },
    );
  }
}
