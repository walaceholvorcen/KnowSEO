"use client";

import { useRouter } from "next/navigation";
import { CodigoForm } from "@/components/codigo-form";
import { sairDaAgencia } from "@/app/agencia/acoes";

export default function CodigoPage() {
  const router = useRouter();

  return (
    <div>
      <h1 className="text-2xl font-semibold text-slate-900 dark:text-slate-100">
        Confirme que é você
      </h1>
      <p className="mt-1 mb-8 text-sm text-slate-500 dark:text-slate-400">
        Abra o aplicativo autenticador no celular e digite o código do Ranknow.
      </p>
      <CodigoForm
        rotulo="Entrar"
        aoConfirmar={() => {
          // Só um destino além do painel é aceito: endereço livre aqui viraria
          // atalho para mandar alguém logado a um site de fora.
          const destino = new URLSearchParams(window.location.search).get("destino");
          router.push(destino === "/nova-senha" ? destino : "/dashboard");
          router.refresh();
        }}
      />
      <form action={sairDaAgencia} className="mt-6 text-center">
        <button
          type="submit"
          className="text-sm text-cobalto-600 hover:underline dark:text-cobalto-300"
        >
          Entrar com outra conta
        </button>
      </form>
    </div>
  );
}
