import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AiQuery, Blog, BrandDna } from "@/types";
import { paisDoBlog } from "@/lib/keywords/metricas";
import { idiomaDoBlog } from "@/lib/idioma";

const QuestionSchema = z.object({
  questions: z.array(
    z.object({
      question: z
        .string()
        .describe(
          "Pergunta exatamente como um comprador real digitaria num assistente de IA",
        ),
      intent: z.enum(["discovery", "comparison", "local", "problem"]),
    }),
  ),
});

// Gera o conjunto de sondagem: as perguntas que um cliente em potencial
// realmente faria a uma IA antes de contratar. Não são keywords de SEO -
// são perguntas em linguagem natural, que é como se fala com um assistente.
export async function generateProbeQuestions(params: {
  blog: Blog;
  dna: BrandDna | null;
  count?: number;
}) {
  // Dez: com três motores por pergunta, cada pergunta a mais custa três
  // consultas com busca na web. Ver MAX_PERGUNTAS em runner.ts.
  const { blog, dna, count = 10 } = params;
  const client = new Anthropic();

  // O país sai do domínio (.es -> Espanha), não do idioma do blog. Sem ele o
  // modelo misturava São Paulo, Madri e Cidade do México no mesmo conjunto,
  // e a nota media uma mistura de mercados em vez do mercado do cliente.
  const pais = paisDoBlog({ dominio: blog.custom_domain, idioma: blog.language });
  const idioma = idiomaDoBlog(blog);

  const response = await client.messages.parse({
    model: "claude-opus-5",
    max_tokens: 8000,
    output_config: {
      effort: "medium",
      format: zodOutputFormat(QuestionSchema),
    },
    messages: [
      {
        role: "user",
        content: `Genera ${count} preguntas que un cliente potencial le haría a un asistente de IA (ChatGPT, Perplexity) ANTES de contratar a esta empresa. ${idioma.instrucao}.

El comprador está en ${pais.rotulo}: todas las preguntas, ciudades y referencias son de ese país. No mezcles otros mercados aunque el negocio atienda a varios.

Negocio: ${dna?.description || blog.name}
Público: ${dna?.target_audience || "(sin definir)"}

Reglas:
- Lenguaje natural, como se le habla a un asistente - NO keywords de SEO.
- NO menciones el nombre de la empresa: queremos saber si aparece sin ser nombrada.
- Mezcla los cuatro tipos: descubrimiento ("mejores X en Y"), comparación
  ("X o Y, qué conviene"), local ("dónde hacer X en [ciudad]") y problema
  ("me duele X, qué hago").`,
      },
    ],
  });

  return response.parsed_output?.questions ?? [];
}

/** Gera e grava o conjunto ativo do blog. A tela e o robô semanal usam a
 *  mesma função. Devolve vazio, sem mexer no conjunto atual, se a IA falhar. */
export async function criarPerguntas(
  supabase: SupabaseClient,
  blog: Blog,
  dna: BrandDna | null,
): Promise<AiQuery[]> {
  const perguntas = await generateProbeQuestions({ blog, dna });
  if (!perguntas.length) return [];

  // Substitui o conjunto anterior. Histórico de checagens é preservado
  // (as perguntas antigas ficam inativas, não são apagadas).
  await supabase.from("ai_queries").update({ active: false }).eq("blog_id", blog.id);
  const { data, error } = await supabase
    .from("ai_queries")
    .upsert(
      perguntas.map((q) => ({
        blog_id: blog.id,
        question: q.question,
        intent: q.intent,
        source: "ai" as const,
        active: true,
      })),
      { onConflict: "blog_id,question" },
    )
    .select();
  if (error) throw new Error(error.message);
  return (data as AiQuery[]) ?? [];
}
