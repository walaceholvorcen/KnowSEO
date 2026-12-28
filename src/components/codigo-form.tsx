"use client";

import { useState } from "react";
import { botao, campo } from "@/components/ui";
import { cn } from "@/lib/utils";
import { confirmarCodigo } from "@/app/acoes-de-conta";
import { traduzErroAuth } from "@/app/(auth)/traduz-erro";

/** Campo do código de 6 números: no login e ao ligar as duas etapas. */
export function CodigoForm({
  fatorId,
  rotulo,
  aoConfirmar,
}: {
  fatorId?: string;
  rotulo: string;
  aoConfirmar: () => void;
}) {
  const [codigo, setCodigo] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);

  async function enviar(e: React.FormEvent) {
    e.preventDefault();
    setEnviando(true);
    setErro(null);
    const { erro: falha } = await confirmarCodigo(codigo, fatorId);
    if (falha) {
      setErro(traduzErroAuth(falha));
      setCodigo("");
      setEnviando(false);
      return;
    }
    aoConfirmar();
  }

  return (
    <form onSubmit={enviar} className="space-y-4">
      <div>
        <label
          htmlFor="codigo"
          className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300"
        >
          Código de 6 números
        </label>
        <input
          id="codigo"
          required
          autoFocus
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={7}
          value={codigo}
          onChange={(e) => setCodigo(e.target.value)}
          className={cn(campo(), "tabular w-full")}
          placeholder="000000"
        />
      </div>
      {erro && (
        <p
          role="alert"
          className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600 dark:bg-red-900/20 dark:text-red-400"
        >
          {erro}
        </p>
      )}
      <button type="submit" disabled={enviando} className={cn(botao("primario"), "w-full")}>
        {enviando ? "Conferindo..." : rotulo}
      </button>
    </form>
  );
}
