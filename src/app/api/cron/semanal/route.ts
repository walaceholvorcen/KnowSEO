import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { registrarAuditoria } from "@/lib/audit/salvar";
import {
  executarRodada,
  getProviders,
  iniciarRodada,
  rodadaEmAndamento,
  MAX_PERGUNTAS,
} from "@/lib/ai-visibility/runner";
import type { AiQuery, Blog, BrandDna } from "@/types";
import { criarPerguntas } from "@/lib/ai-visibility/questions";
import { enderecosDoSite, siteDoCliente } from "@/lib/blog-endereco";
import { resultadoDaTarefa } from "@/lib/cron/resultado";
import { obterAccessToken } from "@/lib/google/oauth";
import { abrirExecucao, fecharExecucao } from "./execucoes";

// O acompanhamento semanal: reaudita o site e refaz o Raio X - GEO de cada
// blog, sem ninguém clicar.
//
// É isto que dá sentido às duas telas. SEO não muda na hora - o efeito de uma
// correção aparece em semanas -, e o cliente não volta para rodar a mesma
// análise toda segunda-feira. O produto roda por ele, e a tela abre dizendo
// o que mudou. A tese do produto ("um número que muda todo mês justifica a
// renovação") não se sustentava enquanto nada fazia o número mudar.
//
// Disparado pelo agendamento da Vercel (vercel.json). A Vercel manda
// `Authorization: Bearer <CRON_SECRET>` quando a variável existe; sem ela a
// rota recusa tudo, para que ninguém de fora dispare auditoria em massa.
//
// Disparo manual verificável: `GET /api/cron/semanal?forcar=1` com o mesmo
// `Authorization: Bearer <CRON_SECRET>` ignora o intervalo semanal e
// reaudita/refaz o Raio X na hora. Existe porque, sem ele, conferir se o
// acompanhamento funciona exigia esperar a semana seguinte - e foi
// assim que ele passou semanas quebrado sem ninguém ver. Atenção: forçar
// também refaz o Raio X - GEO de cada blog com perguntas (custo de API).
// Cada disparo fica em `cron_execucoes` (ver ./execucoes.ts).
export const maxDuration = 300;

// Seis dias e meio: com o disparo diário, cada blog roda de sete em sete
// dias, no mesmo dia da semana. Com seis cravados, um disparo adiantado em
// minutos o faria escorregar um dia por semana.
const INTERVALO_MS = 6.5 * 24 * 60 * 60 * 1000;

// Blogs por disparo. O disparo é diário (vercel.json) e só conta quem está
// vencido, então cabem 35 clientes por semana. Antes ele era semanal e
// cortava a lista nos cinco mais antigos: do sexto cliente em diante ninguém
// era acompanhado, sem erro nenhum.
const MAX_BLOGS = 5;

function venceu(quando: string | null | undefined, forcar = false): boolean {
  return forcar || !quando || Date.now() - new Date(quando).getTime() > INTERVALO_MS;
}

export async function GET(request: Request) {
  const segredo = process.env.CRON_SECRET;
  if (!segredo || request.headers.get("authorization") !== `Bearer ${segredo}`) {
    return NextResponse.json({ error: "não autorizado" }, { status: 401 });
  }

  const forcar = new URL(request.url).searchParams.get("forcar") === "1";
  const execucao = await abrirExecucao("/api/cron/semanal");

  const admin = createAdminClient();
  // Ordem fixa: sem ela o Postgres devolve em qualquer ordem e o mesmo blog
  // pode cair sempre fora dos MAX_BLOGS - nunca é reauditado.
  //
  // Conta em liberação (migração 0016) fica de fora: o Raio X semanal gasta
  // IA do dono da plataforma. `workspaces(*)` e não o nome da coluna: com o
  // deploy antes da migração, pedir `liberado` derrubaria a consulta inteira.
  const { data: todos } = await admin
    .from("blogs")
    .select("*, workspaces(*)")
    .order("created_at", { ascending: true });
  const blogs = ((todos ?? []) as (Blog & { workspaces: { liberado?: boolean } | null })[])
    .filter((b) => b.workspaces?.liberado !== false);
  const providers = getProviders();

  // Cada tarefa leva um rótulo: é o que permite dizer no log QUAL blog e
  // QUAL etapa falhou, em vez de só contar falhas.
  const tarefas: { rotulo: string; promessa: Promise<unknown> }[] = [];
  const feito: { blog: string; auditoria?: string; radar?: string }[] = [];

  console.log(`[cron semanal] início, ${blogs.length} blogs${forcar ? " (forçado)" : ""}`);

  for (const blog of blogs as Blog[]) {
    if (feito.length >= MAX_BLOGS) break;
    const registro: (typeof feito)[number] = { blog: blog.name };

    // Auditoria: sempre o site do CLIENTE. Reauditava o último endereço
    // digitado, e bastava analisar um prospect por este blog para o
    // acompanhamento do cliente trocar de site sem avisar (28/12: dois dos
    // três blogs mediam o site de outra empresa). Só na falta de um site
    // conhecido vale o último auditado.
    const doCliente = enderecosDoSite(blog);
    const auditadas = admin
      .from("site_audits")
      .select("site_url,created_at")
      .eq("blog_id", blog.id);
    const { data: ultima } = await (
      doCliente ? auditadas.in("site_url", doCliente) : auditadas
    )
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    const anterior = ultima as { site_url: string; created_at: string } | null;
    const site = anterior?.site_url ?? siteDoCliente(blog);
    if (site && venceu(anterior?.created_at, forcar)) {
      registro.auditoria = site;
      tarefas.push({
        rotulo: `auditoria ${blog.name} (${site})`,
        promessa: registrarAuditoria({
          blogId: blog.id,
          siteUrl: site,
          tipo: "agendada",
        }),
      });
    }

    // Raio X - GEO. Cliente sem perguntas ganha as dele aqui: esperar alguém
    // lembrar do botão deixou um cliente dois meses sem medição nenhuma.
    if (providers.length) {
      const [{ data: queries }, { data: ultimaRodada }] = await Promise.all([
        admin
          .from("ai_queries")
          .select("*")
          .eq("blog_id", blog.id)
          .eq("active", true)
          .order("created_at", { ascending: false })
          .limit(MAX_PERGUNTAS),
        admin
          .from("ai_visibility_runs")
          .select("started_at")
          .eq("blog_id", blog.id)
          .order("started_at", { ascending: false })
          .limit(1)
          .maybeSingle(),
      ]);

      const perguntas = (queries as AiQuery[]) ?? [];
      const inicio = (ultimaRodada as { started_at: string } | null)?.started_at;

      if (venceu(inicio, forcar) && !(await rodadaEmAndamento(blog.id))) {
        registro.radar = perguntas.length ? `${perguntas.length} perguntas` : "criando perguntas";
        tarefas.push({
          rotulo: `Raio X ${blog.name}`,
          promessa: (async () => {
            let conjunto = perguntas;
            if (!conjunto.length) {
              const { data: dna } = await admin
                .from("brand_dna")
                .select("*")
                .eq("blog_id", blog.id)
                .maybeSingle();
              conjunto = (await criarPerguntas(admin, blog, dna as BrandDna | null)).slice(
                0,
                MAX_PERGUNTAS,
              );
              if (!conjunto.length) throw new Error("a IA não devolveu perguntas");
            }
            const runId = await iniciarRodada({
              blogId: blog.id,
              providers,
              perguntas: conjunto.length,
              origem: "agendada",
            });
            return executarRodada({ runId, blog, queries: conjunto, providers });
          })(),
        });
      }
    }

    if (registro.auditoria || registro.radar) feito.push(registro);
  }

  // Encosta na conexão com o Google de cada workspace do lote. Não é para
  // usar o token: é para a morte dele ser percebida. Em modo de teste no
  // Google Cloud o Google derruba o acesso a cada 7 dias, e se ninguém abrir
  // o Mercado nesse período a conexão fica morta em silêncio. Quem anota é
  // o próprio obterAccessToken; aqui só provocamos a tentativa.
  //
  // allSettled e fora da lista de tarefas: falhar aqui é o resultado
  // esperado quando a conexão morreu, e não deve contar como falha do cron.
  const workspaces = [...new Set((blogs as Blog[]).map((b) => b.workspace_id))];
  await Promise.allSettled(workspaces.map((id) => obterAccessToken(id)));

  // Tudo em paralelo: cada blog é independente, e em sequência cinco blogs
  // estourariam o limite de cinco minutos da função.
  const resultados = await Promise.allSettled(tarefas.map((t) => t.promessa));

  // As duas etapas resolvem mesmo quando falham (ver resultadoDaTarefa):
  // contar só os rejeitados respondia "falhas: 0" com tudo quebrado.
  let falhas = 0;
  const erros: { tarefa: string; erro: string }[] = [];
  resultados.forEach((r, i) => {
    const erro = resultadoDaTarefa(tarefas[i].rotulo, r);
    if (erro === null) return;
    falhas++;
    erros.push({ tarefa: tarefas[i].rotulo, erro });
    console.error(`[cron semanal] falhou: ${tarefas[i].rotulo}`, erro);
  });

  await fecharExecucao(execucao, {
    tarefas: tarefas.length,
    falhas,
    detalhe: { forcar, blogs: feito, erros },
  });

  console.log(
    `[cron semanal] fim: ${feito.length} blogs, ${tarefas.length} tarefas, ${falhas} falhas`,
  );

  return NextResponse.json({ blogs: feito, tarefas: tarefas.length, falhas });
}
