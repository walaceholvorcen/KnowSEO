import { NextResponse } from "next/server";
import { requireUserAndWorkspace } from "@/lib/workspace";
import { barrarSemLiberacao, barrarSeEstourou, LIMITES } from "@/lib/limite-de-uso";
import { mensagemDeFalhaDaIA } from "@/lib/ai-config";
import { criarPerguntas } from "@/lib/ai-visibility/questions";
import { getProvider } from "@/lib/ai-visibility/runner";
import type { Blog, BrandDna } from "@/types";

export const maxDuration = 60;

export async function POST(request: Request) {
  const { supabase, workspace } = await requireUserAndWorkspace();
  const barrado = await barrarSeEstourou(supabase, workspace.id, LIMITES.perguntas);
  const semLiberacao = barrarSemLiberacao(workspace);
  if (semLiberacao) return semLiberacao;
  if (barrado) return barrado;
  const { blogId } = await request.json();

  if (!getProvider().isConfigured()) {
    return NextResponse.json(
      { error: "Rastreador inactivo: falta configurar la clave de IA." },
      { status: 503 },
    );
  }

  const { data: blog } = await supabase
    .from("blogs")
    .select("*")
    .eq("id", blogId)
    .eq("workspace_id", workspace.id)
    .maybeSingle();

  if (!blog) {
    return NextResponse.json({ error: "blog not found" }, { status: 404 });
  }

  const { data: dna } = await supabase
    .from("brand_dna")
    .select("*")
    .eq("blog_id", blogId)
    .maybeSingle();

  try {
    const queries = await criarPerguntas(supabase, blog as Blog, dna as BrandDna | null);
    if (!queries.length) {
      return NextResponse.json({ error: "no questions generated" }, { status: 502 });
    }
    return NextResponse.json({ queries, count: queries.length });
  } catch (err) {
    console.error("[ai-visibility/questions] falha", err);
    return NextResponse.json(
      { error: mensagemDeFalhaDaIA(err, "Não foi possível gerar as perguntas agora. Tente de novo.") },
      { status: 502 },
    );
  }
}
