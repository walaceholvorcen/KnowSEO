"use server";

import { createClient } from "@/lib/supabase/server";
import { slugify } from "@/lib/utils";
import { origemDoApp } from "@/lib/blog-endereco";

// Autenticação pelo servidor, nunca pelo navegador.
//
// O cookie de sessão do Supabase guarda o refresh token, que renova sozinho
// e vale por meses. Enquanto o navegador falava direto com o Supabase, esse
// cookie precisava ser legível por JavaScript - e qualquer XSS virava roubo
// de conta durável. Com login e troca de senha aqui, o cookie
// passa a ser HttpOnly (src/lib/supabase/cookie.ts) e o navegador não toca
// mais no token. Revisão de segurança de 17/09, item S1a.

type Resultado = { erro: string | null };

export async function entrar(
  email: string,
  senha: string,
): Promise<Resultado & { pedeCodigo?: boolean }> {
  const supabase = await createClient();
  const tentar = () =>
    supabase.auth.signInWithPassword({
      email: String(email).trim(),
      password: String(senha),
    });

  let { data, error } = await tentar();
  // O servidor de contas do Supabase pisca: uma vez devolveu 522 (o servidor
  // não respondeu) e a tela disse "<none>", que é o que o cliente da
  // biblioteca põe quando não há mensagem. Senha errada é 400 e não repete;
  // falha de servidor merece uma segunda chance antes de virar erro na cara
  // de quem só quer entrar.
  if (error && (error.status ?? 0) >= 500) {
    await new Promise((r) => setTimeout(r, 700));
    ({ data, error } = await tentar());
  }
  if (error) return { erro: error.message };
  return {
    erro: null,
    pedeCodigo: data.user?.factors?.some((f) => f.status === "verified") ?? false,
  };
}

// O dono do workspace é quem está na sessão, não um id vindo do formulário:
// o formulário antigo mandava o userId como prop, e a RLS era a única coisa
// impedindo alguém de se vincular ao workspace com o id de outra pessoa.
export async function criarWorkspace(
  nome: string,
): Promise<Resultado & { id?: string }> {
  const supabase = await createClient();
  const { data: claims } = await supabase.auth.getClaims();
  const userId = claims?.claims.sub;
  if (!userId) return { erro: "Sessão expirada. Entre de novo." };
  // Toda função exportada de um arquivo "use server" pode ser chamada de
  // fora: a conferência mora aqui, e a policy da 0026 repete no banco.
  const { data: admin } = await supabase.rpc("eh_admin_da_agencia");
  if (admin !== true) return { erro: "Só administradores da agência criam subcontas." };

  const nomeFinal = String(nome).trim().slice(0, 80) || "Minha conta";
  // O id é gerado aqui (e não com .select() depois do insert): a policy de
  // SELECT de "workspaces" exige que o usuário já seja membro, e esse membro
  // só existe depois do insert seguinte.
  const workspaceId = crypto.randomUUID();
  const slug = `${slugify(nomeFinal)}-${Math.random().toString(36).slice(2, 6)}`;

  const { error: erroWs } = await supabase
    .from("workspaces")
    .insert({ id: workspaceId, name: nomeFinal, slug });
  if (erroWs) return { erro: erroWs.message };

  const { error: erroMembro } = await supabase
    .from("workspace_members")
    .insert({ workspace_id: workspaceId, user_id: userId, role: "owner" });
  if (erroMembro) return { erro: erroMembro.message };
  return { erro: null, id: workspaceId };
}

export async function pedirNovaSenha(email: string): Promise<Resultado> {
  const supabase = await createClient();
  // Endereço fixo do app, nunca o cabeçalho do pedido: quem pede a senha de
  // outra pessoa não escolhe para onde o link dela aponta.
  const { error } = await supabase.auth.resetPasswordForEmail(String(email).trim(), {
    redirectTo: `${origemDoApp()}/api/auth/confirmar?destino=/nova-senha`,
  });
  return { erro: error?.message ?? null };
}

export async function temSessao(): Promise<boolean> {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  return Boolean(data?.claims.sub);
}

export async function trocarSenha(senha: string): Promise<Resultado> {
  const supabase = await createClient();
  const { error } = await supabase.auth.updateUser({ password: String(senha) });
  return { erro: error?.message ?? null };
}

export async function sair(): Promise<void> {
  const supabase = await createClient();
  await supabase.auth.signOut();
}

// ---------------------------------------------------------------------------
// Confirmação em duas etapas (aplicativo autenticador). Quem ligou só vira
// administrador depois do código: a regra está em eh_admin_da_agencia(), no
// banco (migração 0026). Aqui é só o caminho até lá.
// ---------------------------------------------------------------------------

/** Confere o código. Sem `fatorId`, usa o fator já ligado (tela de login). */
export async function confirmarCodigo(
  codigo: string,
  fatorId?: string,
): Promise<Resultado> {
  const code = String(codigo).replace(/\D/g, "");
  if (code.length !== 6) return { erro: "O código tem 6 números." };
  const supabase = await createClient();
  let factorId = fatorId;
  if (!factorId) {
    const { data, error } = await supabase.auth.mfa.listFactors();
    if (error) return { erro: error.message };
    factorId = data.totp[0]?.id;
  }
  if (!factorId) return { erro: "Sua conta não tem as duas etapas ligadas." };
  const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code });
  return { erro: error?.message ?? null };
}

/** Gera o QR code. Só passa a valer depois de confirmarCodigo(). */
export async function iniciarDuasEtapas(): Promise<
  Resultado & { fatorId?: string; qr?: string; chave?: string }
> {
  const supabase = await createClient();
  const { data: fatores, error: erroLista } = await supabase.auth.mfa.listFactors();
  if (erroLista) return { erro: erroLista.message };
  if (fatores.totp.length) return { erro: "As duas etapas já estão ligadas." };
  // Tentativa anterior abandonada no meio impede criar outra.
  for (const f of fatores.all.filter((f) => f.status === "unverified")) {
    await supabase.auth.mfa.unenroll({ factorId: f.id });
  }
  const { data, error } = await supabase.auth.mfa.enroll({
    factorType: "totp",
    issuer: "Ranknow",
    friendlyName: "Ranknow",
  });
  if (error) return { erro: error.message };
  return { erro: null, fatorId: data.id, qr: data.totp.qr_code, chave: data.totp.secret };
}

/** O Supabase só aceita desligar numa sessão que já digitou o código. */
export async function desligarDuasEtapas(): Promise<Resultado> {
  const supabase = await createClient();
  const { data, error: erroLista } = await supabase.auth.mfa.listFactors();
  if (erroLista) return { erro: erroLista.message };
  for (const f of data.totp) {
    const { error } = await supabase.auth.mfa.unenroll({ factorId: f.id });
    if (error) return { erro: error.message };
  }
  return { erro: null };
}
