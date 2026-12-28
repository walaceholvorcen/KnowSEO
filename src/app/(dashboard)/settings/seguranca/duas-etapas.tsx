"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { botao } from "@/components/ui";
import { CodigoForm } from "@/components/codigo-form";
import { desligarDuasEtapas, iniciarDuasEtapas } from "@/app/acoes-de-conta";
import { traduzErroAuth } from "@/app/(auth)/traduz-erro";

export function DuasEtapas({ ligada }: { ligada: boolean | null }) {
  const router = useRouter();
  const [novo, setNovo] = useState<{ fatorId: string; qr: string; chave: string } | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);

  async function ligar() {
    setOcupado(true);
    setErro(null);
    const r = await iniciarDuasEtapas();
    if (r.erro || !r.fatorId) setErro(traduzErroAuth(r.erro ?? "Não deu para gerar o código."));
    else setNovo({ fatorId: r.fatorId, qr: r.qr!, chave: r.chave! });
    setOcupado(false);
  }

  async function desligar() {
    if (!window.confirm("Desligar as duas etapas? Seu login volta a depender só da senha.")) return;
    setOcupado(true);
    setErro(null);
    const { erro: falha } = await desligarDuasEtapas();
    if (falha) setErro(traduzErroAuth(falha));
    else router.refresh();
    setOcupado(false);
  }

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 text-sm text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
      {ligada === null ? (
        <p>Não consegui ler o estado das duas etapas agora. Recarregue a página.</p>
      ) : ligada ? (
        <>
          <p className="font-medium text-slate-900 dark:text-slate-100">
            Duas etapas ligadas.
          </p>
          <p className="mt-1">O login pede a senha e o código do celular.</p>
          <button onClick={desligar} disabled={ocupado} className={`${botao("secundario")} mt-4`}>
            Desligar
          </button>
        </>
      ) : novo ? (
        <div className="max-w-xs">
          <p>
            No celular, abra o Google Authenticator (ou outro aplicativo
            autenticador), toque em adicionar e aponte para este quadrado:
          </p>
          {/* eslint-disable-next-line @next/next/no-img-element -- QR em data: URI */}
          <img
            src={novo.qr}
            alt="QR code para o aplicativo autenticador"
            width={200}
            height={200}
            className="my-4 rounded-lg bg-white p-2"
          />
          <p className="mb-4 break-all">
            Sem câmera? Digite esta chave: <code>{novo.chave}</code>
          </p>
          <CodigoForm
            fatorId={novo.fatorId}
            rotulo="Ligar duas etapas"
            aoConfirmar={() => {
              setNovo(null);
              router.refresh();
            }}
          />
        </div>
      ) : (
        <>
          <p className="font-medium text-slate-900 dark:text-slate-100">
            Duas etapas desligadas.
          </p>
          <p className="mt-1">Hoje o seu login depende só da senha.</p>
          <button onClick={ligar} disabled={ocupado} className={`${botao("primario")} mt-4`}>
            {ocupado ? "Gerando..." : "Ligar duas etapas"}
          </button>
        </>
      )}
      {erro && (
        <p role="alert" className="mt-3 text-red-600 dark:text-red-400">
          {erro}
        </p>
      )}
    </div>
  );
}
