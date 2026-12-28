import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import type { EventType } from "@/types";
import { origemDaVisita } from "@/lib/ia-trafego";

// Endpoint público (chamado pelo script embutido nas páginas do blog do
// tenant). Usa o client com service_role porque o visitante é anônimo -
// não tem sessão Supabase. É o motor do nosso "Relatórios nativo": não
// depende do cliente conectar Google Analytics para termos dado desde o
// primeiro artigo publicado.
const DO_NAVEGADOR: EventType[] = ["pageview", "cta_click", "whatsapp_click"];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Texto curto ou nada. A rota é pública: sem teto, um pedido grava megas. */
const curto = (v: unknown, max: number) =>
  typeof v === "string" && v ? v.slice(0, max) : null;

function hostDe(endereco: string | null): string | null {
  try {
    return endereco ? new URL(endereco).hostname : null;
  } catch {
    return null;
  }
}

export async function POST(request: Request) {
  const texto = await request.text();
  if (texto.length > 8000) {
    return NextResponse.json({ error: "too large" }, { status: 413 });
  }
  let body: unknown;
  try {
    body = JSON.parse(texto);
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }
  const { blogId, articleId, eventType, path, visitorId, origem, marcacao } = (body ?? {}) as {
    blogId?: string;
    articleId?: string | null;
    eventType?: EventType;
    path?: string;
    visitorId?: string;
    origem?: unknown;
    marcacao?: unknown;
  };

  if (!blogId || !eventType || !UUID.test(blogId) || (articleId && !UUID.test(articleId))) {
    return NextResponse.json({ error: "missing fields" }, { status: 400 });
  }
  // "ai_bot" só o servidor grava, lendo o cabeçalho do robô de verdade
  // (lib/ia-registro). Esta rota é pública: aceitá-lo daqui deixaria
  // qualquer um fabricar "o Claude leu seu artigo" com um pedido.
  if (!DO_NAVEGADOR.includes(eventType)) {
    return NextResponse.json({ error: "invalid event" }, { status: 400 });
  }

  const supabase = createAdminClient();

  await supabase.from("analytics_events").insert({
    blog_id: blogId,
    article_id: articleId ?? null,
    event_type: eventType,
    path: curto(path, 500),
    // De que site a visita chegou. O cabeçalho deste pedido é a própria
    // página do blog (é ela que chama o rastreio), então ele só serve para
    // saber qual é o blog e descartar navegação interna - gravá-lo, como se
    // fazia, enchia a coluna com o endereço do próprio artigo.
    referrer: origemDaVisita(origem, marcacao, hostDe(request.headers.get("referer"))),
    visitor_id: curto(visitorId, 64),
  });

  return NextResponse.json({ ok: true });
}
