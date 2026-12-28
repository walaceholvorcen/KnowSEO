import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { botao } from "@/components/ui";
import { sairDaAgencia } from "@/app/agencia/acoes";

// Para onde vai todo login que o banco não reconhece como administrador.
// Três casos: sem sessão, administrador que ainda não digitou o código, e
// gente de fora. Não diz qual dos dois últimos por engano: confere.
export default async function SemAcessoPage() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  if (!data?.claims?.sub) redirect("/login");

  const { data: admin } = await supabase.rpc("eh_admin_da_agencia");
  if (admin === true) redirect("/agencia");

  if (data.claims.aal !== "aal2") {
    const { data: fatores } = await supabase.auth.mfa.listFactors();
    if (fatores?.totp.length) redirect("/login/codigo");
  }

  return (
    <div>
      <h1 className="text-2xl font-semibold text-slate-900 dark:text-slate-100">
        Esta conta não tem acesso
      </h1>
      <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
        O Ranknow é uma ferramenta interna da equipe. Se você faz parte dela,
        peça a um administrador para liberar a sua conta.
      </p>
      <form action={sairDaAgencia} className="mt-8">
        <button type="submit" className={botao("primario")}>
          Sair
        </button>
      </form>
    </div>
  );
}
