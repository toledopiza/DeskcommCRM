/**
 * Recupera UM comentário original como nota, sem reenviar webhook ou mensagem.
 * O JSON é o payload documentado de comment.received, obtido do provedor.
 * Sem --apply, só confere a sessão e calcula a chave da nota.
 */
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { z } from "zod";

async function main() {
  const { values } = parseArgs({
    options: {
      org: { type: "string" },
      session: { type: "string" },
      payload: { type: "string" },
      apply: { type: "boolean", default: false },
    },
  });
  const org = z.uuid().parse(values.org);
  const session = z.uuid().parse(values.session);
  const path = z.string().min(1).parse(values.payload);
  const payload: unknown = JSON.parse(await readFile(path, "utf8"));
  const reference = z
    .object({
      event: z.literal("comment.received"),
      account: z.object({ id: z.string().min(1), platform: z.literal("instagram") }),
      comment: z.object({ id: z.string().min(1) }),
    })
    .parse(payload);
  const { createAdminClient } = await import("../lib/supabase/admin");
  const db = createAdminClient();
  const { data, error } = await db
    .from("channel_sessions")
    .select("zernio_account_id, metadata")
    .eq("organization_id", org)
    .eq("id", session)
    .eq("provider", "zernio_social")
    .is("archived_at", null)
    .maybeSingle();
  if (
    error ||
    !data ||
    data.zernio_account_id !== reference.account.id ||
    (data.metadata as Record<string, unknown>)?.social_platform !== "instagram"
  )
    throw new Error("A sessão não corresponde à organização e à conta do comentário.");
  const { idDaNotaDoComentario } = await import("../lib/channels/social/comentarios");
  const note = idDaNotaDoComentario(org, session, reference.account.id, reference.comment.id);
  if (!values.apply) {
    process.stdout.write(JSON.stringify({ dry_run: true, note_id: note }) + "\n");
    return;
  }
  const { ingestSocialInbound } = await import("../lib/channels/social/ingest");
  const result = await ingestSocialInbound(db, org, session, payload);
  process.stdout.write(JSON.stringify({ ...result, note_id: note }) + "\n");
}

main().catch((error: unknown) => {
  process.stderr.write((error instanceof Error ? error.message : "Falha na recuperação.") + "\n");
  process.exitCode = 1;
});
