import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fakes = vi.hoisted(() => ({
  get: vi.fn(),
  entrega: { current: null as number | null },
  canais: new Map<string, { onChange: (payload: unknown) => void; postgresChanges: { filter: string }; enabled: boolean }>(),
}));
vi.mock("@/lib/api/client", () => ({ apiClient: { get: (url: string) => fakes.get(url) } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("@/hooks/realtime/useRealtimeChannel", () => ({
  useRealtimeChannel: (opcoes: { name: string; onChange: (payload: unknown) => void; postgresChanges: { filter: string }; enabled: boolean }) => {
    fakes.canais.set(opcoes.name, opcoes);
    return { status: "subscribed", ultimaEntrega: fakes.entrega };
  },
}));

import { ConnectionHealthDot } from "@/components/connections/ConnectionHealthDot";
import { useConversationCounts } from "./useConversationCounts";
import { useConversationsRealtime } from "./useConversationsRealtime";
import { useMessagesRealtime } from "./useMessagesRealtime";

const FILTROS = {};
let visibilidade: DocumentVisibilityState;
let qc: QueryClient;
const avancar = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const chamadas = () => {
  const urls = fakes.get.mock.calls.map(([url]) => String(url));
  return {
    contadores: urls.filter((url) => url.startsWith("/api/v1/conversations/counts")).length,
    canais: urls.filter((url) => url === "/api/v1/channel-sessions").length,
    lista: urls.filter((url) => url.startsWith("/api/v1/conversations?")).length,
    mensagens: urls.filter((url) => url.startsWith("/api/v1/conversations/conversa-teste/messages?")).length,
  };
};

async function montar() {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity, refetchOnWindowFocus: false } } });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={qc}><ConnectionHealthDot />{children}</QueryClientProvider>
  );
  renderHook(() => {
    useConversationCounts("org-teste");
    useConversationsRealtime(FILTROS, "org-teste");
    useMessagesRealtime("conversa-teste");
  }, { wrapper });
  await avancar(1);
  fakes.get.mockClear();
}

beforeEach(() => {
  vi.useFakeTimers();
  visibilidade = "visible";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibilidade });
  fakes.canais.clear();
  fakes.entrega.current = null;
  fakes.get.mockReset().mockResolvedValue({ data: [], meta: { has_more: false, cursor: null } });
});
afterEach(() => { cleanup(); qc?.clear(); vi.useRealTimers(); });

describe("consultas extras da Inbox", () => {
  it("em seis minutos ociosos faz somente três consultas por origem", async () => {
    await montar();
    await avancar(360_000);
    expect(chamadas()).toEqual({ contadores: 3, canais: 3, lista: 3, mensagens: 3 });
  });

  it("não assina eventos de conversa e mensagem nem recarrega antes do intervalo", async () => {
    await montar();
    expect(fakes.canais.get("inbox-org-teste")).toMatchObject({ enabled: false, postgresChanges: { filter: "organization_id=eq.org-teste" } });
    expect(fakes.canais.get("messages-conversa-teste")).toMatchObject({ enabled: false, postgresChanges: { filter: "conversation_id=eq.conversa-teste" } });
    await act(async () => {
      for (const canal of fakes.canais.values()) {
        if (canal.enabled) canal.onChange({ eventType: "INSERT", new: { id: "nova" } });
      }
    });
    await avancar(160);
    expect(chamadas()).toEqual({ contadores: 0, canais: 0, lista: 0, mensagens: 0 });
  });

  it("pausa na aba oculta e confere lista e mensagens imediatamente ao voltar", async () => {
    await montar();
    visibilidade = "hidden";
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    await avancar(360_000);
    expect(chamadas()).toEqual({ contadores: 0, canais: 0, lista: 0, mensagens: 0 });
    visibilidade = "visible";
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    await avancar(1);
    expect(chamadas()).toEqual({ contadores: 0, canais: 0, lista: 1, mensagens: 1 });
  });
});
