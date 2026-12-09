import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { buildBrandSystemPrompt } from "@/lib/brand-prompt";
import type { BrandDna, Blog, InternalLink } from "@/types";

// ----------------------------------------------------------------------------
// CARROSSEL PARA INSTAGRAM
// ----------------------------------------------------------------------------
const CarouselSlideSchema = z.object({
  headline: z
    .string()
    .describe(
      "Frase de impacto do slide, direta, sem enrolação - pensada para caber num cartão quadrado. Não repita o título do artigo palavra por palavra.",
    ),
  body: z
    .string()
    .optional()
    .describe("Uma frase curta de apoio, opcional - só quando agregar."),
});

const CarouselSchema = z.object({
  slides: z
    .array(CarouselSlideSchema)
    .min(6)
    .max(8)
    .describe(
      "O primeiro slide é o gancho que para o scroll - não é o título copiado, é a promessa do artigo reescrita para prender atenção em 1 segundo. Os do meio pegam um ponto forte por vez, extraído do conteúdo real. O último é a chamada para ação.",
    ),
});

export type CarouselSlide = z.infer<typeof CarouselSlideSchema>;

export async function generateCarouselSlides(params: {
  blog: Blog;
  dna: BrandDna | null;
  title: string;
  bodyText: string;
  ctaText?: string | null;
}): Promise<CarouselSlide[]> {
  const client = getAnthropicClient();
  const { blog, dna, title, bodyText, ctaText } = params;

  const response = await client.messages.parse({
    model: MODEL,
    max_tokens: 8000,
    system: [
      {
        type: "text",
        text: buildBrandSystemPrompt(blog, dna),
        cache_control: { type: "ephemeral" },
      },
    ],
    output_config: {
      effort: "medium",
      format: zodOutputFormat(CarouselSchema),
    },
    messages: [
      {
        role: "user",
        content: `Transforme o artigo abaixo num carrossel de Instagram (6 a 8 slides). Baseie-se só no conteúdo real - não invente dado, número ou afirmação que não esteja no texto.

Título original: "${title}"

Conteúdo:
${bodyText.slice(0, 6000)}

O último slide deve chamar para a ação: "${ctaText || "conhecer mais no blog"}".`,
      },
    ],
  });

  return response.parsed_output?.slides ?? [];
}

const MODEL = "claude-opus-5";

export function getAnthropicClient() {
  return new Anthropic();
}

// ----------------------------------------------------------------------------
// IDEACIÓN DE KEYWORDS ("Estrategia" - equivalente al agente Martin)
// ----------------------------------------------------------------------------
const IdeaSchema = z.object({
  keyword: z.string().describe("La keyword principal, en minúsculas"),
  suggested_title: z.string(),
  funnel_stage: z.enum(["top", "middle", "bottom"]),
  difficulty: z
    .enum(["baja", "media", "alta"])
    .describe("Estimación cualitativa de dificultad de ranking"),
  opportunity_score: z.enum(["buena", "muy_buena", "excelente"]),
  rationale: z
    .string()
    .describe("Por qué esta keyword es una buena oportunidad, en una frase"),
});

const KeywordIdeaSchema = z.object({ ideas: z.array(IdeaSchema) });

// O plano de conteúdo: um artigo amplo e vários específicos, todos do mesmo
// tema. É o formato que ranqueia - artigo solto compete sozinho contra o
// mercado inteiro, enquanto seis artigos ligados entre si dizem ao Google
// que aquele site cobre o assunto.
const ClusterSchema = z.object({
  tema: z.string().describe("El tema del plan, en 2-4 palabras"),
  pilar: IdeaSchema,
  apoios: z.array(IdeaSchema),
});

export type PlanoDeConteudo = z.infer<typeof ClusterSchema>;

export type KeywordIdea = z.infer<typeof KeywordIdeaSchema>["ideas"][number];

// O modelo não sabe que dia é hoje e escrevia "Guia 2024" em pauta gerada
// em 2026. Vai na mensagem do usuário (não no system, que é cacheado) e em
// espanhol, a língua do resto do prompt. Sem ano fixo: sai do relógio.
function lineaDeHoy(): string {
  const hoy = new Date();
  const fecha = hoy.toLocaleDateString("es-ES", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: "UTC",
  });
  return `Hoy es ${fecha}. Cuando cites un año, usa ${hoy.getUTCFullYear()}.`;
}

export async function generateKeywordIdeas(params: {
  blog: Blog;
  dna: BrandDna | null;
  existingKeywords: string[];
  count?: number;
  /** Tema vindo da Análise de Mercado, com títulos reais que os
   *  concorrentes publicaram sobre ele. Quando existe, a sugestão deixa de
   *  ser palpite no vácuo e passa a responder a uma lacuna medida. */
  tema?: { termo: string; exemplos: string[] } | null;
  /** Pergunta que a marca perdeu no Raio X - GEO: um assistente de IA
   *  respondeu a isto e citou outra empresa. Fecha o laço entre medir a
   *  derrota e escrever a resposta. */
  perguntaPerdida?: string | null;
}): Promise<KeywordIdea[]> {
  const client = getAnthropicClient();
  const {
    blog,
    dna,
    existingKeywords,
    count = 8,
    tema = null,
    perguntaPerdida = null,
  } = params;

  const foco = perguntaPerdida
    ? `\n\nEste pedido nace de una medición real: cuando alguien le hace esta pregunta a un asistente de IA, el asistente recomienda a OTRAS empresas y no a esta marca.

Pregunta perdida: "${perguntaPerdida}"

Sugiere keywords para artículos que respondan esa pregunta mejor que nadie - contenido que un asistente de IA citaría como fuente. Prioriza ángulos concretos y verificables (criterios de elección, rangos de precio, comparativas honestas, errores comunes), no texto promocional: un modelo no cita folletos.`
    : tema
      ? `\n\nEste pedido nace de un análisis de mercado real: los competidores de esta marca ya publican sobre "${tema.termo}" y la marca no tiene nada. Enfoca TODAS las sugerencias en ese territorio, con ángulos que la marca pueda ganar.
${
  tema.exemplos.length
    ? `\nTítulos que los competidores ya publicaron sobre el tema (no los copies - encuentra el ángulo que falta):\n${tema.exemplos.map((e) => `- ${e}`).join("\n")}`
    : ""
}`
      : "";

  const response = await client.messages.parse({
    model: MODEL,
    max_tokens: 16000,
    system: [
      {
        type: "text",
        text: buildBrandSystemPrompt(blog, dna),
        cache_control: { type: "ephemeral" },
      },
    ],
    output_config: {
      effort: "medium",
      format: zodOutputFormat(KeywordIdeaSchema),
    },
    messages: [
      {
        role: "user",
        content: `${lineaDeHoy()}

Sugiere ${count} keywords nuevas para el blog de esta marca, con buena intención de búsqueda comercial o informacional.

Ya existen (o fueron descartadas) estas keywords - NO las repitas ni sugieras variantes triviales de ellas:
${existingKeywords.length ? existingKeywords.map((k) => `- ${k}`).join("\n") : "(ninguna todavía)"}

Prioriza keywords donde un artículo bien escrito pueda razonablemente competir (evita términos ultra-genéricos dominados por marcas globales).${foco}`,
      },
    ],
  });

  return response.parsed_output?.ideas ?? [];
}

// Plano de conteúdo em silo: um pilar e N apoios sobre o mesmo assunto.
// A diferença para generateKeywordIdeas não é o número de pautas, é a
// relação entre elas - o prompt exige que cada apoio responda uma pergunta
// distinta, porque dois apoios sobre a mesma busca canibalizam um ao outro
// e o site fica pior nas duas.
export async function generateContentCluster(params: {
  blog: Blog;
  dna: BrandDna | null;
  assunto: string;
  /** Títulos que os concorrentes já publicaram, quando o plano nasce de um
   *  tema da Análise de Mercado. */
  exemplos?: string[];
  existingKeywords: string[];
  apoios?: number;
}): Promise<PlanoDeConteudo | null> {
  const client = getAnthropicClient();
  const { blog, dna, assunto, exemplos = [], existingKeywords, apoios = 5 } = params;

  const response = await client.messages.parse({
    model: MODEL,
    max_tokens: 16000,
    system: [
      {
        type: "text",
        text: buildBrandSystemPrompt(blog, dna),
        cache_control: { type: "ephemeral" },
      },
    ],
    output_config: {
      effort: "medium",
      format: zodOutputFormat(ClusterSchema),
    },
    messages: [
      {
        role: "user",
        content: `${lineaDeHoy()}

Diseña un plan de contenido en silo sobre: "${assunto}".

Devuelve:
- 1 artículo PILAR: la keyword amplia del tema, la que resume todo. Es el artículo al que todos los demás enlazarán.
- ${apoios} artículos de APOYO: cada uno responde UNA pregunta específica y distinta dentro del mismo tema (criterios de elección, precios, comparativas, errores comunes, casos, pasos). Ninguno puede competir por la misma búsqueda que otro: si dos se responderían con el mismo artículo, cambia uno.

Reglas:
- Todas las keywords deben pertenecer al tema. No abras temas nuevos.
- El pilar es más amplio que cualquier apoyo, pero no un término ultra-genérico dominado por marcas globales.
- Prioriza ángulos concretos y verificables. Un modelo de IA no cita folletos.

Ya existen (o fueron descartadas) estas keywords - NO las repitas:
${existingKeywords.length ? existingKeywords.map((k) => `- ${k}`).join("\n") : "(ninguna todavía)"}
${
  exemplos.length
    ? `
Títulos que los competidores ya publicaron sobre el tema (no los copies - encuentra los ángulos que faltan):
${exemplos.map((e) => `- ${e}`).join("\n")}`
    : ""
}`,
      },
    ],
  });

  return response.parsed_output ?? null;
}

// ----------------------------------------------------------------------------
// GENERACIÓN DE ARTÍCULO COMPLETO
// ----------------------------------------------------------------------------
const ArticleSchema = z.object({
  title: z.string(),
  slug: z
    .string()
    .describe("URL-friendly, minúsculas, con guiones, sin acentos"),
  seo_title: z.string().describe("Máximo 60 caracteres"),
  seo_description: z.string().describe("Máximo 155 caracteres"),
  excerpt: z.string().describe("Resumen de 1-2 frases para tarjetas/previews"),
  content_html: z
    .string()
    .describe(
      "Cuerpo del artículo en HTML semántico (h2, h3, p, ul, ol, li, strong, table, thead, tbody, tr, th, td) - SIN <html>, <head> ni <body>. No repitas el título como H1 dentro del contenido.",
    ),
});

export type GeneratedArticle = z.infer<typeof ArticleSchema>;

export async function generateArticle(params: {
  blog: Blog;
  dna: BrandDna | null;
  keyword: string;
  suggestedTitle?: string | null;
  internalLinks: InternalLink[];
  /** Artigos ja publicados do mesmo plano de conteudo. O link entre eles e
   *  o que faz o silo existir para o Google - sem isso sao varios artigos
   *  soltos sobre o mesmo assunto, que e a definicao de canibalizacao. */
  clusterLinks?: { url: string; titulo: string; papel: string }[];
  /** O tema do plano, para o texto saber de que conjunto faz parte. */
  clusterTema?: string | null;
}): Promise<GeneratedArticle | null> {
  const client = getAnthropicClient();
  const {
    blog,
    dna,
    keyword,
    suggestedTitle,
    internalLinks,
    clusterLinks = [],
    clusterTema = null,
  } = params;

  const clusterBlock = clusterLinks.length
    ? `
Este artículo forma parte de un plan de contenido${clusterTema ? ` sobre "${clusterTema}"` : ""}. Enlaza OBLIGATORIAMENTE a estos artículos del plan, con texto ancla descriptivo y dentro del cuerpo (nunca en una lista al final):
${clusterLinks
  .map(
    (l) =>
      `- ${l.url} (${l.papel === "pilar" ? "artículo pilar" : "artículo de apoyo"}: ${l.titulo})`,
  )
  .join("\n")}`
    : "";

  const linksBlock = internalLinks.length
    ? internalLinks
        .slice(0, 30)
        .map((l) => `- ${l.url}${l.title ? ` (${l.title})` : ""}`)
        .join("\n")
    : null;

  const response = await client.messages.parse({
    model: MODEL,
    // 16000 é folga larga para um artigo (~4000 tokens). Acima disso o
    // SDK exige streaming, por assumir que a requisição pode passar de
    // 10 minutos.
    max_tokens: 16000,
    system: [
      {
        type: "text",
        text: buildBrandSystemPrompt(blog, dna),
        cache_control: { type: "ephemeral" },
      },
    ],
    output_config: {
      effort: "high",
      format: zodOutputFormat(ArticleSchema),
    },
    messages: [
      {
        role: "user",
        content: `${lineaDeHoy()}

Escribe un artículo de blog completo (900-1400 palabras) optimizado para la keyword: "${keyword}".
${suggestedTitle ? `Título sugerido de referencia (puedes ajustarlo): "${suggestedTitle}"` : ""}

${
  linksBlock
    ? `Cuando sea natural, enlaza 2-4 de estas páginas del propio sitio dentro del contenido usando <a href="...">texto ancla</a> (no fuerces enlaces si no encajan):\n${linksBlock}`
    : "No hay páginas internas mapeadas todavía - no inventes enlaces internos."
}${clusterBlock}`,
      },
    ],
  });

  return response.parsed_output;
}

// ----------------------------------------------------------------------------
// TÍTULOS QUE PEDEM CLIQUE
// ----------------------------------------------------------------------------
// A página já aparece no Google e quase ninguém clica. O título novo sai das
// buscas REAIS que mostram a página (Search Console), não de palpite: é o
// texto que a pessoa digitou que ela procura no resultado.
const TitulosSchema = z.object({
  opcoes: z
    .array(
      z.object({
        titulo: z.string().describe("Título para a busca, até 60 caracteres, com o termo principal no começo."),
        descricao: z.string().describe("Meta description de 120 a 155 caracteres: o que a pessoa ganha ao clicar, com um fato concreto."),
        porque: z.string().describe("Em uma frase, em português do Brasil: por que este título deve ganhar mais cliques que o atual."),
      }),
    )
    .min(3)
    .max(3),
});

export type OpcaoDeTitulo = z.infer<typeof TitulosSchema>["opcoes"][number];

export async function sugerirTitulos(params: {
  blog: Blog;
  dna: BrandDna | null;
  pagina: string;
  tituloAtual: string | null;
  descricaoAtual: string | null;
  consultas: string[];
  posicao: number;
}): Promise<OpcaoDeTitulo[]> {
  const client = getAnthropicClient();
  const { blog, dna, pagina, tituloAtual, descricaoAtual, consultas, posicao } = params;

  const response = await client.messages.parse({
    model: MODEL,
    max_tokens: 4000,
    system: [
      { type: "text", text: buildBrandSystemPrompt(blog, dna), cache_control: { type: "ephemeral" } },
    ],
    output_config: { effort: "low", format: zodOutputFormat(TitulosSchema) },
    messages: [
      {
        role: "user",
        content: `Esta página aparece no Google na posição média ${posicao.toFixed(1)}, mas quase ninguém clica nela.

Página: ${pagina}
Título atual: ${tituloAtual ?? "(sem título)"}
Descrição atual: ${descricaoAtual ?? "(sem descrição)"}
Buscas que mais mostram a página: ${consultas.length ? consultas.map((c) => `"${c}"`).join(", ") : "(sem dado)"}

Escreva 3 opções de título e descrição para o resultado da busca, NO MESMO IDIOMA da página e das buscas. Regras:
- Use as palavras da busca principal no começo do título: é o que a pessoa procura com os olhos.
- Prometa só o que a página entrega. Nada de "o melhor", "líder", "nº 1" sem prova.
- As 3 opções devem ser diferentes de verdade (ângulo de preço, de rapidez, de resultado, de pergunta), não a mesma frase reescrita.
- Sem caixa alta e sem emoji.`,
      },
    ],
  });

  return response.parsed_output?.opcoes ?? [];
}
