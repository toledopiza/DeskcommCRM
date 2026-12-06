import { beforeEach, describe, expect, it, vi } from "vitest";

const createContactHandler = vi.hoisted(() => vi.fn());
vi.mock("@/app/api/v1/contacts/_handler", () => ({ createContactHandler }));
import { z } from "zod";

import { crmCreateContact, crmAddLeadNote, stableFathomUuid } from "./fathom";
import { abreConversaAoCriar } from "@/lib/contacts/conversa-ao-criar";

describe("Fathom MCP contracts", () => {
  beforeEach(() => createContactHandler.mockReset());

  it("uses isolated contact route: no WhatsApp conversation or contact.created automation", async () => {
    const ctx = {
      organizationId: "org-a",
      actor: { type: "api_token", id: "token-a" },
      requestId: "request-a",
      supabase: {
        from: () => ({
          select: () => ({
            eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
          }),
        }),
      },
    } as never;
    createContactHandler.mockResolvedValue({ contact: { id: "contact-a" }, action: "created" });
    const result = await crmCreateContact.handler!(
      { name: "Pessoa", source: "fathom", idempotency_key: "acct:recording" },
      ctx,
    );
    expect(result).toEqual({ contact_id: "contact-a", created: true });
    expect(createContactHandler.mock.calls[0]?.[4]).toMatchObject({
      porta: "integracao", emitCreatedEvent: false,
    });
    expect(abreConversaAoCriar("integracao")).toBe(false);
  });

  it("requires stable identity key and source for contact creation", () => {
    const schema = z.object(crmCreateContact.inputSchema);
    expect(schema.safeParse({ name: "Pessoa", source: "fathom", idempotency_key: "acct:rec" }).success).toBe(true);
    expect(schema.safeParse({ name: "Pessoa", source: "fathom" }).success).toBe(false);
    expect(schema.safeParse({ name: "Pessoa", source: "manual", idempotency_key: "x" }).success).toBe(false);
  });

  it("returns duplicate note without another insert, scoped to the token organization", async () => {
    const leadId = "11111111-2222-4333-8444-555555555555";
    const sourceId = "account:recording";
    const activityId = stableFathomUuid(`fathom-note\0org-a\0${leadId}\0${sourceId}`);
    let inserted = false;
    const makeQuery = (table: string) => {
      const filters: Record<string, unknown> = {};
      const query: Record<string, unknown> = {};
      query.select = () => query;
      query.eq = (key: string, value: unknown) => { filters[key] = value; return query; };
      query.maybeSingle = async () => table === "crm_leads"
        ? { data: filters.organization_id === "org-a" ? { id: leadId, contact_id: null } : null, error: null }
        : { data: filters.id === activityId ? {
            id: activityId, lead_id: leadId, source_module: "fathom", source_id: sourceId, type: "note",
          } : null, error: null };
      query.upsert = () => { inserted = true; return query; };
      return query;
    };
    const ctx = {
      organizationId: "org-a",
      actor: { type: "api_token", id: "token-a" },
      requestId: "request-a",
      supabase: { from: makeQuery },
    } as never;
    const result = await crmAddLeadNote.handler!(
      { lead_id: leadId, body: "Resumo", source: "fathom", source_id: sourceId },
      ctx,
    );
    expect(result).toEqual({ activity_id: activityId, created: false });
    expect(inserted).toBe(false);
  });

  it("refuses lead outside token organization before any note write", async () => {
    let inserted = false;
    const ctx = {
      organizationId: "org-a",
      actor: { type: "api_token", id: "token-a" },
      requestId: "request-a",
      supabase: {
        from: () => ({
          select: () => ({
            eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
          }),
          upsert: () => { inserted = true; },
        }),
      },
    } as never;
    await expect(crmAddLeadNote.handler!(
      { lead_id: "11111111-2222-4333-8444-555555555555", body: "Resumo", source: "fathom", source_id: "acct:r" },
      ctx,
    )).rejects.toThrow("not_found");
    expect(inserted).toBe(false);
  });

  it("accepts note source contract and makes durable ID deterministic", () => {
    const schema = z.object(crmAddLeadNote.inputSchema);
    const args = {
      lead_id: "11111111-2222-4333-8444-555555555555",
      body: "Resumo",
      source: "fathom",
      source_id: "account:recording",
    };
    expect(schema.safeParse(args).success).toBe(true);
    expect(stableFathomUuid("org:lead:account:recording")).toBe(stableFathomUuid("org:lead:account:recording"));
    expect(stableFathomUuid("org:lead:account:recording")).not.toBe(stableFathomUuid("org:lead:account:other"));
  });
});
