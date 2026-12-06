import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const borda = vi.hoisted(() => ({
  get: vi.fn(),
  canais: new Map<string, boolean>(),
  entregas: new Map<string, { current: number | null }>(),
  podeConsultar: true,
}));
vi.mock("@/lib/api/client", () => ({ apiClient: { get: (url: string) => borda.get(url) } }));
vi.mock("@/hooks/auth/AuthProvider", () => ({ usePermission: () => borda.podeConsultar }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("@/hooks/realtime/useRealtimeChannel", () => ({
  useRealtimeChannel: (opcoes: { name: string; enabled?: boolean }) => {
    borda.canais.set(opcoes.name, opcoes.enabled !== false);
    if (!borda.entregas.has(opcoes.name)) borda.entregas.set(opcoes.name, { current: null });
    return { status: opcoes.enabled === false ? "closed" : "subscribed", ultimaEntrega: borda.entregas.get(opcoes.name)! };
  },
}));

import { ConnectionHealthDot } from "@/components/connections/ConnectionHealthDot";
import { useConversationCounts } from "./useConversationCounts";
import { useConversationsRealtime } from "./useConversationsRealtime";
import { useMessagesRealtime } from "./useMessagesRealtime";
import { useRascunhoAssistido } from "./useRascunhoAssistido";
import { useRetention } from "./useRetention";
import { useConversationNotes } from "./useConversationNotes";
import { usePassagensDaConversa } from "./usePassagensDaConversa";
import { useParticipantesDaConversa } from "./useParticipantesDaConversa";

const filtros = {};
let qc: QueryClient;
let visibilidade: DocumentVisibilityState;
const avancar = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const chamadas = () => {
  const urls = borda.get.mock.calls.map(([url]) => String(url));
  const contar = (trecho: string) => urls.filter((url) => url.includes(trecho)).length;
  return {
    contadores: contar("/conversations/counts"), canais: contar("/channel-sessions"),
    lista: contar("/conversations?"), mensagens: contar("/messages?"),
    rascunhos: contar("/draft-reply"), avisos: contar("/retention"),
    notas: contar("/notes"), passagens: contar("/passagens"), participantes: contar("/participants"),
  };
};
async function montar(ativo = true) {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity, refetchOnWindowFocus: false } } });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={qc}><ConnectionHealthDot />{children}</QueryClientProvider>
  );
  const hook = renderHook(() => {
    useConversationCounts("org-teste");
    useConversationsRealtime(filtros, "org-teste");
    const mensagens = useMessagesRealtime("conversa-teste");
    const rascunhos = useRascunhoAssistido("conversa-teste", ativo);
    useRetention("conversa-teste");
    useConversationNotes("conversa-teste");
    usePassagensDaConversa("conversa-teste");
    useParticipantesDaConversa("conversa-teste");
    return { mensagens, rascunhos };
  }, { wrapper });
  await avancar(20);
  borda.get.mockClear();
  return hook;
}
beforeEach(() => {
  vi.useFakeTimers();
  visibilidade = "visible";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibilidade });
  borda.canais.clear(); borda.entregas.clear(); borda.podeConsultar = true;
  let versao = 0;
  borda.get.mockReset().mockImplementation(async (url: string) => {
    if (url.endsWith("/draft-reply")) return { data: { drafts: [] } };
    if (url.endsWith("/participants")) return { data: { participantes: [] } };
    if (url.includes("/messages?")) return { data: [{ id: `mensagem-${++versao}` }], meta: { has_more: false } };
    return { data: [], meta: { has_more: false, cursor: null } };
  });
});
afterEach(() => { cleanup(); qc?.clear(); vi.useRealTimers(); });

describe("Inbox consultada a cada dois minutos", () => {
  it("mede seis minutos de consultas e não cria canais de atualização", async () => {
    await montar();
    await avancar(360_000);
    process.stdout.write(`INBOX_POLL_MEASUREMENT ${JSON.stringify(chamadas())}\n`);
    expect(chamadas()).toEqual({ contadores: 3, canais: 3, lista: 3, mensagens: 3, rascunhos: 3, avisos: 3, notas: 3, passagens: 3, participantes: 3 });
    expect([...borda.canais.values()]).not.toContain(true);
  });
  it("novidades lidas por consulta não são falhas de entrega em tempo real", async () => {
    const hook = await montar();
    await avancar(120_020);
    expect(hook.result.current.mensagens.data?.pages[0]?.data[0]?.id).toBe("mensagem-2");
    expect(hook.result.current.mensagens.seguranca.divergencias).toBe(0);
  });
  it("ações explícitas recarregam rascunhos e mensagens imediatamente", async () => {
    const hook = await montar();
    act(() => {
      void hook.result.current.rascunhos.invalidar();
      void qc.invalidateQueries({ queryKey: ["messages", "conversa-teste"] });
    });
    await avancar(20);
    expect(chamadas().rascunhos).toBe(1);
    expect(chamadas().mensagens).toBe(1);
  });
  it("aba oculta não faz consultas periódicas", async () => {
    await montar();
    visibilidade = "hidden";
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    await avancar(360_000);
    expect(Object.values(chamadas()).every((valor) => valor === 0)).toBe(true);
  });
  it("nota e permissões continuam impedindo consultas desnecessárias", async () => {
    borda.podeConsultar = false;
    await montar(false);
    await avancar(120_020);
    const medidas = chamadas();
    expect([medidas.rascunhos, medidas.notas, medidas.passagens, medidas.participantes]).toEqual([0, 0, 0, 0]);
  });
});
