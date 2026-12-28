import { pagina } from "@/components/ui";
import { Lede } from "@/components/lede";
import { requireUserAndWorkspace } from "@/lib/workspace";
import { SettingsNav } from "../settings-nav";
import { DuasEtapas } from "./duas-etapas";

export default async function SegurancaPage() {
  const { supabase } = await requireUserAndWorkspace();
  const { data, error } = await supabase.auth.mfa.listFactors();

  return (
    <div className={pagina("estreita")}>
      <SettingsNav />
      <Lede apoio="Vale só para o seu login - cada administrador liga o próprio.">
        Peça um código do celular além da senha. Assim, senha vazada não abre
        os clientes.
      </Lede>
      <DuasEtapas ligada={error ? null : data.totp.length > 0} />
    </div>
  );
}
