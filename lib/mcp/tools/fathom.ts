import { createHash } from "node:crypto";
import { z } from "zod";

import { createContactHandler } from "@/app/api/v1/contacts/_handler";
import { contactCreateSchema, type ContactCreate } from "@/lib/schemas";
import { buildLeadActivityRow } from "@/lib/leads/activity-emitter";
import type { McpContext, McpToolDefinition } from "../types";

export function stableFathomUuid(value: string): string {
  const bytes = createHash("sha1").update(value).digest().subarray(0, 16);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function contactForKey(ctx: McpContext, id: string, key: string) {
  const { data, error } = await ctx.supabase
    .from("contacts")
    .select("id, source_metadata")
    .eq("organization_id", ctx.organizationId)
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(`contact idempotency lookup failed: ${error.message}`);
  if (!data) return null;
  const metadata = data.source_metadata as Record<string, unknown> | null;
  if (metadata?.fathom_idempotency_key !== key) {
    throw new Error("idempotency_key_conflict");
  }
  return data.id as string;
}

const createContactShape = {
  name: z.string().min(1).max(200),
  email: z.string().email().optional(),
  phone: z.string().regex(/^\+[1-9]\d{7,14}$/).optional(),
  source: z.literal("fathom"),
  idempotency_key: z.string().min(1).max(200),
};

export const crmCreateContact: McpToolDefinition<typeof createContactShape> = {
  name: "crm_create_contact",
  description:
    "Cria contato de reunião Fathom na organização do token. Idempotente por idempotency_key. Não abre conversa nem emite evento de automação.",
  inputSchema: createContactShape,
  category: "write",
  requiresRole: "agent",
  requiresScope: "mcp:write",
  redigirParaAuditoria: (args: Record<string, unknown>) => ({
    ...args,
    name: "[redacted]",
    email: args.email ? "[redacted]" : undefined,
    phone: args.phone ? "[redacted]" : undefined,
  }),
  handler: async (input, ctx) => {
    const id = stableFathomUuid(`fathom-contact\0${ctx.organizationId}\0${input.idempotency_key}`);
    const prior = await contactForKey(ctx, id, input.idempotency_key);
    if (prior) return { contact_id: prior, created: false };

    const parsed = contactCreateSchema.parse({
      name: input.name,
      email: input.email,
      phone_number: input.phone,
      source: "fathom",
      source_metadata: { fathom_idempotency_key: input.idempotency_key },
    }) as ContactCreate;
    try {
      const result = await createContactHandler(
        ctx.supabase,
        { organization_id: ctx.organizationId, actor: ctx.actor, requestId: ctx.requestId },
        parsed,
        undefined,
        { porta: "integracao", contactId: id, emitCreatedEvent: false },
      );
      return { contact_id: result.contact.id, created: true };
    } catch (error) {
      // A primary-key conflict can mean a concurrent retry already committed.
      const committed = await contactForKey(ctx, id, input.idempotency_key);
      if (committed) return { contact_id: committed, created: false };
      throw error;
    }
  },
};

const addLeadNoteShape = {
  lead_id: z.string().uuid(),
  body: z.string().trim().min(1).max(20000),
  source: z.literal("fathom"),
  source_id: z.string().min(1).max(500),
};

async function leadNoteById(ctx: McpContext, id: string, leadId: string, sourceId: string) {
  const { data, error } = await ctx.supabase
    .from("crm_lead_activities")
    .select("id, lead_id, source_module, source_id, type")
    .eq("organization_id", ctx.organizationId)
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(`note idempotency lookup failed: ${error.message}`);
  if (!data) return false;
  if (
    data.lead_id !== leadId ||
    data.source_module !== "fathom" ||
    data.source_id !== sourceId ||
    data.type !== "note"
  ) throw new Error("idempotency_key_conflict");
  return true;
}

export const crmAddLeadNote: McpToolDefinition<typeof addLeadNoteShape> = {
  name: "crm_add_lead_note",
  description:
    "Anexa nota durável à timeline do negócio. Idempotente por organização, negócio e source_id Fathom. Retorna created=false em repetição.",
  inputSchema: addLeadNoteShape,
  category: "write",
  requiresRole: "agent",
  requiresScope: "mcp:write",
  redigirParaAuditoria: (args: Record<string, unknown>) => ({ ...args, body: "[redacted]" }),
  handler: async (input, ctx) => {
    const { data: lead, error: leadError } = await ctx.supabase
      .from("crm_leads")
      .select("id, contact_id")
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.lead_id)
      .maybeSingle();
    if (leadError) throw new Error(`lead lookup failed: ${leadError.message}`);
    if (!lead || (ctx.contatoDoTurno && lead.contact_id !== ctx.contatoDoTurno)) {
      throw new Error("not_found");
    }
    if (lead.contact_id) {
      const { data: contact, error } = await ctx.supabase
        .from("contacts")
        .select("is_personal")
        .eq("organization_id", ctx.organizationId)
        .eq("id", lead.contact_id)
        .maybeSingle();
      if (error) throw new Error(`contact lookup failed: ${error.message}`);
      if (contact?.is_personal === true) throw new Error("personal_contact_forbidden");
    }

    const id = stableFathomUuid(`fathom-note\0${ctx.organizationId}\0${input.lead_id}\0${input.source_id}`);
    if (await leadNoteById(ctx, id, input.lead_id, input.source_id)) {
      return { activity_id: id, created: false };
    }
    const row = {
      ...buildLeadActivityRow({
        organizationId: ctx.organizationId,
        leadId: input.lead_id,
        contactId: lead.contact_id,
        type: "note",
        sourceModule: "fathom",
        sourceId: input.source_id,
        actor: ctx.actor,
        reason: input.body,
        payload: { body: input.body, source: "fathom", source_id: input.source_id },
      }),
      id,
    };
    const { data: inserted, error } = await ctx.supabase
      .from("crm_lead_activities")
      .upsert(row, { onConflict: "id", ignoreDuplicates: true })
      .select("id");
    if (error) throw new Error(`note persistence failed: ${error.message}`);
    if (!(await leadNoteById(ctx, id, input.lead_id, input.source_id))) {
      throw new Error("note_persistence_unconfirmed");
    }
    return { activity_id: id, created: (inserted?.length ?? 0) > 0 };
  },
};
