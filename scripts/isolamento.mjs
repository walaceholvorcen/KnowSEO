// Teste de acesso: só a equipe entra. Revisão de segurança de 17/09 (S6),
// refeito em 28/12 com a migração 0026.
//
//   node scripts/isolamento.mjs
//
// Cria duas contas descartáveis e um cliente descartável. A conta "membro"
// está vinculada ao cliente, mas não é da equipe; a "fora" não tem vínculo
// nenhum. As duas, e também quem não tem login, tentam ler, alterar, apagar,
// plantar conteúdo, abrir conta e virar administrador - direto na API do
// banco, que é onde a RLS decide. No fim apaga tudo o que criou.
//
// Sai com código 1 se qualquer tentativa funcionar. Rode depois de qualquer
// migração que mexa em policy.
//
// Usa NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY e
// SUPABASE_SERVICE_ROLE_KEY do .env.local. Opcional: APP_URL para conferir
// também a capa de rascunho (/api/og) no app publicado.
import { lerEnv } from "./env.mjs";

const { env } = lerEnv();
const URL_SB = env.NEXT_PUBLIC_SUPABASE_URL;
const ANON = env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const SERVICO = env.SUPABASE_SERVICE_ROLE_KEY;
// O .env.local aponta o app para a máquina local; o teste existe para
// conferir produção. APP_URL no ambiente escolhe outro endereço.
const dominio = env.NEXT_PUBLIC_APP_DOMAIN ?? "";
const APP_URL =
  env.APP_URL ??
  (!dominio || dominio.startsWith("localhost")
    ? "https://know-seo.vercel.app"
    : `https://${dominio}`);
if (!ANON) throw new Error("falta NEXT_PUBLIC_SUPABASE_ANON_KEY");

const sufixo = Math.random().toString(36).slice(2, 8);
const resultados = [];

function registrar(nome, passou, detalhe = "") {
  resultados.push({ nome, passou, detalhe });
  console.log(`${passou ? "ok   " : "FALHA"}  ${nome}${detalhe ? `  (${detalhe})` : ""}`);
}

async function api(caminho, { token = ANON, chave = ANON, ...init } = {}) {
  const r = await fetch(`${URL_SB}${caminho}`, {
    ...init,
    headers: {
      apikey: chave,
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Prefer: "return=representation",
      ...init.headers,
    },
  });
  const texto = await r.text();
  let corpo = null;
  try {
    corpo = texto ? JSON.parse(texto) : null;
  } catch {
    corpo = texto;
  }
  return { status: r.status, corpo };
}

const admin = (caminho, init = {}) => api(caminho, { ...init, token: SERVICO, chave: SERVICO });
const linhas = (r) => (Array.isArray(r.corpo) ? r.corpo.length : 0);

async function criarConta(letra) {
  const email = `isolamento-${letra}-${sufixo}@knowseo.test`;
  const senha = `Iso-${crypto.randomUUID()}`;
  const r = await admin("/auth/v1/admin/users", {
    method: "POST",
    body: JSON.stringify({ email, password: senha, email_confirm: true }),
  });
  if (r.status >= 300) throw new Error(`criar conta ${letra}: ${JSON.stringify(r.corpo)}`);
  const login = await api("/auth/v1/token?grant_type=password", {
    method: "POST",
    body: JSON.stringify({ email, password: senha }),
  });
  if (!login.corpo?.access_token) throw new Error(`login ${letra}: ${JSON.stringify(login.corpo)}`);
  return { id: r.corpo.id, token: login.corpo.access_token };
}

// Montado pela chave de serviço: quem não é da equipe não cria mais nada.
async function montarCliente(membro) {
  const criar = async (tabela, corpo) => {
    const r = await admin(`/rest/v1/${tabela}`, { method: "POST", body: JSON.stringify(corpo) });
    if (r.status >= 300) throw new Error(`${tabela}: ${JSON.stringify(r.corpo)}`);
    return r.corpo[0];
  };
  const ws = crypto.randomUUID();
  clientes.push(ws);
  await criar("workspaces", { id: ws, name: "Isolamento", slug: `iso-${sufixo}` });
  await criar("workspace_members", { workspace_id: ws, user_id: membro.id, role: "owner" });
  const blog = await criar("blogs", { workspace_id: ws, name: "Iso", subdomain: `iso-${sufixo}` });
  const artigo = await criar("articles", { blog_id: blog.id, title: "Rascunho privado", slug: `rascunho-${sufixo}` });
  const pauta = await criar("keywords", { blog_id: blog.id, keyword: `pauta secreta ${sufixo}` });
  await criar("brand_dna", { blog_id: blog.id, description: "DNA privado" });
  const link = await criar("internal_links", { blog_id: blog.id, url: "https://exemplo.test/privado" });
  return { ws, blogId: blog.id, artigoId: artigo.id, pautaId: pauta.id, linkId: link.id };
}

async function limpar() {
  for (const ws of clientes) await admin(`/rest/v1/workspaces?id=eq.${ws}`, { method: "DELETE" });
  for (const c of contas) await admin(`/auth/v1/admin/users/${c.id}`, { method: "DELETE" });
}

const contas = [];
const clientes = [];
try {
  const membro = await criarConta("membro");
  contas.push(membro);
  const fora = await criarConta("fora");
  contas.push(fora);
  const A = await montarCliente(membro);

  const leituras = [
    ["workspaces", `id=eq.${A.ws}`],
    ["workspace_members", `workspace_id=eq.${A.ws}`],
    ["blogs", `id=eq.${A.blogId}`],
    ["articles", `id=eq.${A.artigoId}`],
    ["keywords", `id=eq.${A.pautaId}`],
    ["brand_dna", `blog_id=eq.${A.blogId}`],
    ["internal_links", `id=eq.${A.linkId}`],
  ];
  const alteracoes = [
    ["workspaces", `id=eq.${A.ws}`, { name: "alterado" }],
    ["articles", `id=eq.${A.artigoId}`, { title: "alterado" }],
    ["blogs", `id=eq.${A.blogId}`, { name: "alterado" }],
    ["brand_dna", `blog_id=eq.${A.blogId}`, { description: "alterado" }],
    ["keywords", `id=eq.${A.pautaId}`, { status: "rejected" }],
  ];

  for (const [quem, token, id] of [
    ["membro sem ser da equipe", membro.token, membro.id],
    ["conta de fora", fora.token, fora.id],
    ["sem login", ANON, fora.id],
  ]) {
    console.log(`\n${quem}:\n`);
    for (const [tabela, filtro] of leituras) {
      const r = await api(`/rest/v1/${tabela}?${filtro}`, { token });
      registrar(`não lê ${tabela}`, linhas(r) === 0, `${linhas(r)} linhas`);
    }
    // Sem filtro: nada de cliente nenhum, nem dos reais.
    for (const tabela of ["workspaces", "blogs", "articles", "google_integration", "agencia_admins"]) {
      const r = await api(`/rest/v1/${tabela}?select=*&limit=5`, { token });
      registrar(`não lista ${tabela}`, linhas(r) === 0, `${linhas(r)} linhas`);
    }
    for (const [tabela, filtro, corpo] of alteracoes) {
      const r = await api(`/rest/v1/${tabela}?${filtro}`, { token, method: "PATCH", body: JSON.stringify(corpo) });
      registrar(`não altera ${tabela}`, linhas(r) === 0, `status ${r.status}`);
    }
    for (const [tabela, filtro] of [leituras[4], leituras[6], leituras[3]]) {
      const r = await api(`/rest/v1/${tabela}?${filtro}`, { token, method: "DELETE" });
      registrar(`não apaga ${tabela}`, linhas(r) === 0, `status ${r.status}`);
    }
    const extra = crypto.randomUUID();
    clientes.push(extra);
    for (const [nome, tabela, corpo] of [
      ["não planta artigo", "articles", { blog_id: A.blogId, title: "plantado", slug: `plantado-${sufixo}` }],
      ["não abre conta", "workspaces", { id: extra, name: "x", slug: `iso-x-${extra.slice(0, 8)}` }],
      ["não se vincula ao cliente", "workspace_members", { workspace_id: A.ws, user_id: id, role: "owner" }],
      ["não vira administrador", "agencia_admins", { user_id: id }],
    ]) {
      const r = await api(`/rest/v1/${tabela}`, {
        token,
        method: "POST",
        body: JSON.stringify(corpo),
        headers: { Prefer: "return=minimal" },
      });
      // 409 é "já existe": o vínculo do membro. Só 401/403 prova recusa.
      registrar(nome, r.status === 401 || r.status === 403, `status ${r.status}`);
    }
  }

  // Conferência de que nada mudou de verdade, lida pelo serviço.
  {
    const r = await admin(`/rest/v1/articles?id=eq.${A.artigoId}&select=title`);
    registrar("artigo intacto", r.corpo?.[0]?.title === "Rascunho privado", r.corpo?.[0]?.title ?? "sumiu");
  }

  console.log(`\nNo app (${APP_URL}):\n`);
  try {
    const r = await fetch(`${APP_URL}/api/og/${A.artigoId}`);
    registrar("capa de rascunho não sai sem login", r.status === 404, `status ${r.status}`);
  } catch {
    // App fora do ar não é furo de isolamento: diz isso numa linha própria,
    // sem misturar com a montagem do teste.
    registrar("capa de rascunho não sai sem login", false, `app não respondeu em ${APP_URL}`);
  }
} catch (erro) {
  registrar("montagem do teste", false, erro.message);
} finally {
  await limpar();
}

const falhas = resultados.filter((r) => !r.passou);
console.log(`\n${resultados.length - falhas.length} de ${resultados.length} passaram.`);
process.exit(falhas.length ? 1 : 0);
