// Descoberta e leitura do sitemap do site do cliente, para alimentar a
// linkagem interna dos artigos gerados.
//
// Este módulo busca URLs fornecidas pelo usuário a partir do servidor, o
// que é um vetor clássico de SSRF - por isso todo host passa por
// isPublicHttpUrl() antes de qualquer fetch.

import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { tituloDaPagina } from "./titulo.ts";

const MAX_URLS = 200;
const MAX_TITLE_FETCHES = 60;
const FETCH_TIMEOUT_MS = 8000;
const CONCURRENCY = 8;
const MAX_SALTOS = 5;

export interface CrawledPage {
  url: string;
  title: string | null;
  description: string | null;
  /** Título derivado do caminho porque tudo repetia a home (titulo.ts). Não
   *  é gravado - não há coluna; a tela de linkagem recalcula pela
   *  comparação de títulos. Vai só na resposta do crawl. */
  suspeita?: boolean;
}

// ---------------------------------------------------------------------------
// Proteção contra SSRF: só http/https em hosts públicos.
// ---------------------------------------------------------------------------
const REDES_INTERNAS = new BlockList();
for (const [rede, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) {
  REDES_INTERNAS.addSubnet(rede, bits, "ipv4");
}

/** IP de rede interna. Em IPv6 só a faixa pública (2000::/3) passa, e sem os
 *  prefixos que carregam um IPv4 dentro (6to4, Teredo). */
export function ipInterno(ip: string): boolean {
  if (isIP(ip) === 4) return REDES_INTERNAS.check(ip, "ipv4");
  return !/^[23]/i.test(ip) || /^(2002:|2001:0?:)/i.test(ip) || !/^[^:]{4}:/.test(ip);
}

export function isPublicHttpUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") return false;

  // O ponto final ("localhost.") é o mesmo host e escapava da comparação.
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (isIP(host)) return !ipInterno(host);
  // Nome sem ponto só existe em rede interna.
  if (!host.includes(".")) return false;
  return !/\.(localhost|internal|local)$/.test(host);
}

/** O nome é público; o endereço para onde ele aponta também precisa ser.
 *  ponytail: o fetch resolve o nome de novo, então um DNS que muda de
 *  resposta nesse instante ainda passa; fixar o IP na conexão exige undici
 *  como dependência, vale se um dia gente de fora digitar endereço aqui. */
async function apontaParaFora(url: string): Promise<boolean> {
  if (!isPublicHttpUrl(url)) return false;
  const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) return true;
  const ips = await lookup(host, { all: true });
  return ips.length > 0 && ips.every((i) => !ipInterno(i.address));
}

const USER_AGENT = `Ranknow-Crawler/1.0 (+https://${
  process.env.NEXT_PUBLIC_APP_DOMAIN || "know-seo.vercel.app"
}; auditoria de SEO)`;

export async function safeFetch(url: string): Promise<Response | null> {
  const resposta = await fetchComStatus(url);
  return resposta?.res.ok ? resposta.res : null;
}

export interface RespostaCrawler {
  res: Response;
  status: number;
  /** URL depois de seguir redirecionamentos. Diferente da pedida = houve
   *  redirect - informação que antes se perdia em silêncio. */
  finalUrl: string;
}

// Igual ao safeFetch, mas NÃO descarta o que não é 2xx.
//
// `safeFetch` devolvia null para qualquer resposta fora da faixa de sucesso,
// e isso apagava, por construção, a categoria inteira de SEO técnico: sem
// status não há como detectar 404, 500, cadeia de redirecionamento ou URL
// morta no sitemap. Pior, produzia um efeito perverso na nota - as páginas
// quebradas sumiam da amostra, então quanto mais quebrado o site, mais limpa
// a amostra que sobrava para avaliar.
export async function fetchComStatus(
  url: string,
  // "manual" para sondar um host específico: seguir o salto levaria a
  // checagem (e a requisição) para outro endereço que não o digitado.
  redirect: RequestRedirect = "follow",
  userAgent = USER_AGENT,
): Promise<RespostaCrawler | null> {
  try {
    const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
    let atual = url;
    // Os saltos são seguidos à mão para conferir cada destino: um site
    // público que redireciona para um endereço interno passava pela guarda,
    // que só olhava o endereço digitado.
    for (let salto = 0; salto <= MAX_SALTOS; salto++) {
      if (!(await apontaParaFora(atual))) return null;
      const res = await fetch(atual, {
        redirect: "manual",
        signal,
        headers: { "User-Agent": userAgent },
      });
      const destino = res.headers.get("location");
      if (redirect === "manual" || res.status < 300 || res.status > 399 || !destino) {
        return { res, status: res.status, finalUrl: atual };
      }
      atual = new URL(destino, atual).toString();
    }
    return null;
  } catch {
    // Timeout, DNS, TLS: a requisição não chegou a acontecer. É diferente de
    // uma resposta de erro, e quem chama precisa poder distinguir.
    return null;
  }
}

// ---------------------------------------------------------------------------
// Descoberta do sitemap
// ---------------------------------------------------------------------------
export function normalizeSiteUrl(input: string): string | null {
  const withProtocol = /^https?:\/\//i.test(input) ? input : `https://${input}`;
  try {
    const url = new URL(withProtocol);
    return `${url.protocol}//${url.host}`;
  } catch {
    return null;
  }
}

async function sitemapsFromRobots(origin: string): Promise<string[]> {
  const res = await safeFetch(`${origin}/robots.txt`);
  if (!res) return [];
  const text = await res.text();
  return [...text.matchAll(/^\s*sitemap:\s*(\S+)/gim)].map((m) => m[1]);
}

export async function discoverSitemaps(origin: string): Promise<string[]> {
  const fromRobots = await sitemapsFromRobots(origin);
  if (fromRobots.length) return fromRobots;

  // Caminhos convencionais quando o robots.txt não declara nada.
  return [
    `${origin}/sitemap.xml`,
    `${origin}/sitemap_index.xml`,
    `${origin}/sitemap-index.xml`,
  ];
}

function extractLocs(xml: string): string[] {
  return [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) =>
    m[1].replace(/&amp;/g, "&"),
  );
}

function isSitemapIndex(xml: string): boolean {
  return /<sitemapindex/i.test(xml);
}

// Lê os sitemaps, seguindo um nível de sitemap index.
export async function collectUrlsFromSitemaps(
  candidates: string[],
): Promise<string[]> {
  const found = new Set<string>();

  for (const candidate of candidates) {
    if (found.size >= MAX_URLS) break;

    const res = await safeFetch(candidate);
    if (!res) continue;

    const xml = await res.text();

    if (isSitemapIndex(xml)) {
      const children = extractLocs(xml).slice(0, 10);
      for (const child of children) {
        if (found.size >= MAX_URLS) break;
        const childRes = await safeFetch(child);
        if (!childRes) continue;
        for (const loc of extractLocs(await childRes.text())) {
          if (found.size >= MAX_URLS) break;
          found.add(loc);
        }
      }
    } else {
      for (const loc of extractLocs(xml)) {
        if (found.size >= MAX_URLS) break;
        found.add(loc);
      }
    }

    if (found.size > 0) break; // primeiro sitemap válido basta
  }

  return [...found];
}

// ---------------------------------------------------------------------------
// Títulos das páginas (dão à IA uma âncora de link decente)
// ---------------------------------------------------------------------------
function decodeEntities(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .trim();
}

// `tituloDaHome` é null quando a própria home está sendo lida. Nas demais,
// um <title> igual ao da home denuncia SPA e o título vem de outro lugar
// (ver titulo.ts).
async function fetchPageMeta(
  url: string,
  tituloDaHome: string | null,
): Promise<CrawledPage> {
  const res = await safeFetch(url);
  if (!res) return { url, title: null, description: null };

  const contentType = res.headers.get("content-type") ?? "";
  if (!contentType.includes("text/html")) {
    return { url, title: null, description: null };
  }

  const html = (await res.text()).slice(0, 200_000);

  const descMatch = html.match(
    /<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i,
  );

  const { titulo, suspeita } = tituloDaPagina(html, url, tituloDaHome);
  return {
    url,
    title: titulo?.slice(0, 200) ?? null,
    description: descMatch ? decodeEntities(descMatch[1]).slice(0, 300) : null,
    suspeita,
  };
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let cursor = 0;

  async function worker() {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await fn(items[index]);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
  return results;
}

export async function crawlSite(siteUrl: string): Promise<CrawledPage[]> {
  const origin = normalizeSiteUrl(siteUrl);
  if (!origin || !isPublicHttpUrl(origin)) return [];

  const candidates = await discoverSitemaps(origin);
  const urls = await collectUrlsFromSitemaps(candidates);
  if (!urls.length) return [];

  // Busca título só das primeiras N; o resto entra apenas com a URL, para
  // não transformar um site grande numa espera de minutos.
  const withMeta = urls.slice(0, MAX_TITLE_FETCHES);
  const withoutMeta = urls.slice(MAX_TITLE_FETCHES);

  // A home vai primeiro e sozinha: o título dela é a referência que diz,
  // nas outras páginas, se o <title> é próprio ou o index.html repetido de
  // uma SPA.
  const semBarra = (u: string) => u.replace(/\/$/, "");
  const home = await fetchPageMeta(origin, null);
  const crawled = await mapWithConcurrency(
    withMeta.filter((u) => semBarra(u) !== origin),
    CONCURRENCY,
    (url) => fetchPageMeta(url, home.title),
  );

  // A home volta com a URL como o sitemap escreveu ("…/" ou sem barra): o
  // upsert casa por blog_id + url, e trocar a grafia criaria uma segunda
  // linha da home em vez de atualizar a existente.
  const homeNoSitemap = withMeta.find((u) => semBarra(u) === origin);
  return [
    ...(homeNoSitemap ? [{ ...home, url: homeNoSitemap }] : []),
    ...crawled,
    ...withoutMeta.map((url) => ({ url, title: null, description: null })),
  ];
}
