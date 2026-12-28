import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { fetchComStatus, ipInterno, isPublicHttpUrl } from "./crawler.ts";

test("endereço interno não passa, escrito de nenhum jeito", () => {
  for (const u of [
    "http://127.0.0.1:9001/", "http://localhost/", "http://localhost./",
    "http://app.localhost/", "http://[::1]/", "http://[::]/",
    "http://[::ffff:127.0.0.1]/", "http://[fd00::1]/", "http://[fe80::1]/",
    "http://[64:ff9b::7f00:1]/", "http://[2002:7f00:1::]/",
    "http://2130706433/", "http://0x7f.1/", "http://100.64.0.1/",
    "http://10.0.0.1/", "http://172.20.0.1/", "http://192.168.0.1/",
    "http://169.254.169.254/", "http://metadata.google.internal/",
    "http://intranet/", "ftp://exemplo.com/", "file:///etc/passwd",
  ]) assert.equal(isPublicHttpUrl(u), false, u);
});

test("site público passa", () => {
  for (const u of [
    "https://dataknow.es", "http://www.cliente.com.br/x?y=1",
    "https://8.8.8.8/", "https://[2606:4700::1111]/",
  ]) assert.equal(isPublicHttpUrl(u), true, u);
  assert.equal(ipInterno("172.15.0.1"), false);
});

test("nome público que aponta para dentro é barrado", async (t) => {
  let pedidos = 0;
  const servidor = createServer((_, r) => { pedidos++; r.end("segredo"); });
  await new Promise<void>((ok) => servidor.listen(0, "127.0.0.1", ok));
  t.after(() => servidor.close());
  const porta = (servidor.address() as { port: number }).port;
  assert.equal(await fetchComStatus(`http://127.0.0.1.nip.io:${porta}/`), null);
  assert.equal(pedidos, 0);
});

test("redirecionamento para endereço interno é barrado no salto", async (t) => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const pedidos: string[] = [];
  globalThis.fetch = (async (u: string) => {
    pedidos.push(u);
    return new Response(null, { status: 302, headers: { location: "http://127.0.0.1:9001/" } });
  }) as typeof fetch;
  assert.equal(await fetchComStatus("https://8.8.8.8/"), null);
  assert.deepEqual(pedidos, ["https://8.8.8.8/"]);
});
