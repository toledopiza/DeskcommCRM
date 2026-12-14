import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  contact: vi.fn(async () => "contact-1"),
  message: vi.fn(async () => ({ status: "ingested" })),
  audit: vi.fn(async () => {}),
}));
vi.mock("../zernio/ingest", () => ({
  contatoDaRedeSocial: h.contact,
  ingestZernioInbound: h.message,
}));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));

import { ingestSocialInbound } from "./ingest";
import { idDaNotaDoComentario } from "./comentarios";

const org = "org-1";
const session = "session-1";
const account = "account-1";
function payload() {
  return {
    event: "comment.received",
    account: { id: account, platform: "instagram", username: "marca" },
    comment: {
      id: "comment-1",
      platform: "instagram",
      platformPostId: "post-1",
      text: "Eu quero",
      createdAt: "2026-12-13T18:36:29Z",
      author: { id: "person-1", username: "interessado", isOwnAccount: false },
    },
    post: { permalink: "https://www.instagram.com/reel/exemplo/" },
  };
}

type Row = Record<string, unknown>;
function database(
  options: { unavailable?: boolean; noteError?: boolean; rpcError?: boolean } = {},
) {
  const notes = new Map<string, Row>();
  const writes: Array<{ table: string; row: Row; filters: Row }> = [];
  const rpcs: Row[] = [];
  const db = {
    from(table: string) {
      const filters: Row = {};
      let op = "select";
      let row: Row = {};
      const result = () => {
        if (op === "select") {
          if (table === "channel_sessions")
            return {
              data:
                !options.unavailable &&
                filters.organization_id === org &&
                filters.id === session &&
                filters.provider === "zernio_social" &&
                filters.archived_at === null
                  ? { zernio_account_id: account, metadata: { social_platform: "instagram" } }
                  : null,
              error: null,
            };
          const found = notes.get(filters.id as string);
          return {
            data: found?.organization_id === filters.organization_id ? found : null,
            error: null,
          };
        }
        writes.push({ table, row, filters: { ...filters } });
        if (table === "conversation_notes") {
          if (options.noteError) return { data: null, error: { code: "08006" } };
          if (notes.has(row.id as string)) return { data: null, error: { code: "23505" } };
          notes.set(row.id as string, { ...row });
        }
        return { data: null, error: null };
      };
      const q = {
        select: () => q,
        insert: (value: Row) => ((op = "insert"), (row = value), q),
        update: (value: Row) => ((op = "update"), (row = value), q),
        eq: (key: string, value: unknown) => ((filters[key] = value), q),
        is: (key: string, value: unknown) => ((filters[key] = value), q),
        maybeSingle: async () => result(),
        then: (resolve: (value: unknown) => unknown) => Promise.resolve(result()).then(resolve),
      };
      return q;
    },
    rpc: async (name: string, args: Row) => {
      expect(name).toBe("fn_upsert_wa_conversation");
      rpcs.push(args);
      return options.rpcError
        ? { data: null, error: { message: "offline" } }
        : { data: "conversation-1", error: null };
    },
  };
  return { db: db as never, notes, writes, rpcs };
}

beforeEach(() => vi.clearAllMocks());

describe("comentário público no histórico", () => {
  it("grava texto, origem, link e horário como nota, sem mensagem ou efeito de DM", async () => {
    const { db, notes, writes, rpcs } = database();
    const result = await ingestSocialInbound(db, org, session, payload());
    expect(result).toEqual({ status: "ingested", conversationId: "conversation-1" });
    const note = [...notes.values()][0]!;
    expect(note).toMatchObject({
      organization_id: org,
      conversation_id: "conversation-1",
      created_at: "2026-12-13T18:36:29Z",
      created_by_user_id: null,
    });
    expect(note.body).toContain("Comentário público no Instagram · @interessado");
    expect(note.body).toContain("Eu quero");
    expect(note.body).toContain("https://www.instagram.com/reel/exemplo/?comment_id=comment-1");
    expect(h.contact).toHaveBeenCalledWith(db, org, "instagram:account-1:person-1", "interessado", {
      platform: "instagram",
      participantId: "person-1",
    });
    expect(rpcs).toEqual([{ p_org: org, p_contact: "contact-1", p_session: session }]);
    expect(writes.find((w) => w.table === "conversations")).toEqual({
      table: "conversations",
      row: { channel: "instagram" },
      filters: { organization_id: org, id: "conversation-1" },
    });
    expect(writes.some((w) => w.table === "messages" || w.table === "event_log")).toBe(false);
    expect(h.message).not.toHaveBeenCalled();
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "conversation.note_added",
        organizationId: org,
        metadata: expect.objectContaining({ comment_id: "comment-1" }),
      }),
    );
  });

  it("retry e recuperação com outro ID de evento não duplicam a nota", async () => {
    const { db, notes } = database();
    await ingestSocialInbound(db, org, session, { ...payload(), id: "delivery-1" });
    expect(await ingestSocialInbound(db, org, session, { ...payload(), id: "delivery-2" })).toEqual(
      { status: "duplicate", conversationId: "conversation-1" },
    );
    expect(notes.size).toBe(1);
    expect(h.contact).toHaveBeenCalledTimes(1);
    expect(h.audit).toHaveBeenCalledTimes(1);
  });

  it("entregas concorrentes gravam uma nota e uma auditoria", async () => {
    const { db, notes } = database();
    const results = await Promise.all([
      ingestSocialInbound(db, org, session, payload()),
      ingestSocialInbound(db, org, session, payload()),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(["duplicate", "ingested"]);
    expect(notes.size).toBe(1);
    expect(h.audit).toHaveBeenCalledTimes(1);
  });

  it("separa deduplicação por organização, sessão e conta", () => {
    const ids = [
      idDaNotaDoComentario(org, session, account, "x"),
      idDaNotaDoComentario("other-org", session, account, "x"),
      idDaNotaDoComentario(org, "other-session", account, "x"),
      idDaNotaDoComentario(org, session, "other-account", "x"),
    ];
    expect(new Set(ids).size).toBe(4);
  });

  it.each(["outro tenant", "canal arquivado", "outra conta", "amostra", "resposta própria"])(
    "não grava nem resolve contato: %s",
    async (scenario) => {
      const { db, notes, rpcs } = database({ unavailable: scenario === "canal arquivado" });
      const input = payload();
      if (scenario === "outra conta") input.account.id = "other-account";
      if (scenario === "resposta própria") input.comment.author.isOwnAccount = true;
      const result = await ingestSocialInbound(
        db,
        scenario === "outro tenant" ? "other-org" : org,
        session,
        scenario === "amostra" ? { ...input, test: true } : input,
      );
      expect(result.status).toBe("ignored");
      expect(notes.size).toBe(0);
      expect(rpcs).toHaveLength(0);
      expect(h.contact).not.toHaveBeenCalled();
    },
  );

  it("payload inválido falha explicitamente para permitir reentrega", async () => {
    const { db } = database();
    await expect(
      ingestSocialInbound(db, org, session, { ...payload(), comment: {} }),
    ).rejects.toThrow("social_comment_payload_invalid");
  });

  it.each([{ noteError: true }, { rpcError: true }])(
    "falha de persistência não vira sucesso: %j",
    async (options) => {
      const { db, notes } = database(options);
      await expect(ingestSocialInbound(db, org, session, payload())).rejects.toThrow();
      expect(notes.size).toBe(0);
      expect(h.audit).not.toHaveBeenCalled();
    },
  );

  it("não transforma URL externa em link do Instagram", async () => {
    const { db, notes } = database();
    const input = payload();
    input.post.permalink = "https://instagram.com.attacker.invalid/post/";
    await ingestSocialInbound(db, org, session, input);
    expect([...notes.values()][0]?.body).not.toContain("attacker");
  });

  it("mantém o caminho normal das DMs", async () => {
    const { db, notes } = database();
    await ingestSocialInbound(db, org, session, {
      event: "message.received",
      account: { id: account, platform: "instagram" },
      message: {
        id: "dm-1",
        conversationId: "provider-thread",
        platform: "instagram",
        direction: "incoming",
        text: "Oi",
        sender: { id: "person-1" },
      },
    });
    expect(h.message).toHaveBeenCalledOnce();
    expect(notes.size).toBe(0);
  });
});
