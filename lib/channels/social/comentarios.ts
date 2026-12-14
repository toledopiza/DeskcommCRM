import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { contatoDaRedeSocial, type ZernioIngestResult } from "../zernio/ingest";

const texto = z.string().min(1).max(512);
const comentarioSchema = z.object({
  event: z.literal("comment.received"),
  test: z.boolean().optional(),
  account: z.object({ id: texto, platform: z.literal("instagram"), username: texto.optional() }),
  comment: z.object({
    id: texto,
    platform: z.literal("instagram"),
    platformPostId: texto,
    text: z.string().max(10_000),
    createdAt: z.iso.datetime({ offset: true }),
    author: z.object({
      id: texto,
      username: texto.optional(),
      name: texto.optional(),
      isOwnAccount: z.boolean().optional(),
    }),
  }),
  post: z.object({ permalink: z.url().nullish() }),
});

/** O ID do comentário, e não o da entrega: retry e recuperação compartilham a nota. */
export function idDaNotaDoComentario(
  org: string,
  session: string,
  account: string,
  comment: string,
) {
  const bytes = createHash("sha256")
    .update(JSON.stringify(["instagram.comment", org, session, account, comment]))
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x80;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Comentário público é contexto interno: não abre janela de DM nem dispara o agente. */
export async function ingerirComentarioInstagram(
  db: SupabaseClient,
  org: string,
  session: string,
  account: string,
  payload: unknown,
): Promise<ZernioIngestResult> {
  const parsed = comentarioSchema.safeParse(payload);
  if (!parsed.success) throw new Error("social_comment_payload_invalid");
  const p = parsed.data;
  if (p.account.id !== account) return { status: "ignored", reason: "comentario_de_outra_conta" };
  const { author } = p.comment;
  if (
    p.test ||
    author.isOwnAccount === true ||
    (author.username &&
      p.account.username &&
      author.username.toLowerCase() === p.account.username.toLowerCase())
  )
    return { status: "ignored", reason: "comentario_proprio_ou_de_teste" };

  const noteId = idDaNotaDoComentario(org, session, account, p.comment.id);
  const { data: existing, error: readError } = await db
    .from("conversation_notes")
    .select("id, conversation_id")
    .eq("organization_id", org)
    .eq("id", noteId)
    .maybeSingle();
  if (readError) throw new Error("social_comment_note_lookup_failed");
  if (existing) return { status: "duplicate", conversationId: existing.conversation_id };

  const contact = await contatoDaRedeSocial(
    db,
    org,
    `instagram:${account}:${author.id}`,
    author.name ?? author.username ?? null,
    { platform: "instagram", participantId: author.id },
  );
  // A RPC serializa a criação por contato e sessão. Não inventamos uma thread de
  // DM: a primeira DM verdadeira preencherá provider_conversation_id no fluxo normal.
  const { data: conversation, error: conversationError } = await db.rpc(
    "fn_upsert_wa_conversation",
    {
      p_org: org,
      p_contact: contact,
      p_session: session,
    },
  );
  if (conversationError || typeof conversation !== "string")
    throw new Error("social_comment_conversation_failed");
  const { error: channelError } = await db
    .from("conversations")
    .update({ channel: "instagram" })
    .eq("organization_id", org)
    .eq("id", conversation);
  if (channelError) throw new Error("social_comment_channel_failed");

  let link: string | null = null;
  if (p.post.permalink) {
    const url = new URL(p.post.permalink);
    if (
      url.protocol === "https:" &&
      ["instagram.com", "www.instagram.com"].includes(url.hostname) &&
      !url.username &&
      !url.password
    ) {
      url.searchParams.set("comment_id", p.comment.id);
      link = url.toString();
    }
  }
  const body = [
    `Comentário público no Instagram${author.username ? ` · @${author.username}` : ""}`,
    p.comment.text,
    `Publicado em: ${p.comment.createdAt}`,
    link ?? `Publicação: ${p.comment.platformPostId} · Comentário: ${p.comment.id}`,
  ].join("\n\n");
  const { error: noteError } = await db.from("conversation_notes").insert({
    id: noteId,
    organization_id: org,
    conversation_id: conversation,
    body,
    created_by_user_id: null,
    created_by_name: "Instagram · comentário público",
    created_at: p.comment.createdAt,
  });
  if (noteError?.code === "23505") return { status: "duplicate", conversationId: conversation };
  if (noteError) throw new Error("social_comment_note_insert_failed");
  await audit({
    action: "conversation.note_added",
    organizationId: org,
    resourceType: "conversation_note",
    resourceId: noteId,
    metadata: {
      conversation_id: conversation,
      source: "instagram.comment.received",
      comment_id: p.comment.id,
      platform_post_id: p.comment.platformPostId,
    },
  });
  return { status: "ingested", conversationId: conversation };
}
