import { beforeAll, expect, it } from "vitest";
import { countAs, sql } from "./gov-helpers";

const org = "11990000-0000-4000-8000-000000000001";
const otherOrg = "11990000-0000-4000-8000-000000000002";
const user = "11990000-0000-4000-8000-000000000011";
const otherUser = "11990000-0000-4000-8000-000000000012";
const session = "11990000-0000-4000-8000-000000000021";
const contact = "11990000-0000-4000-8000-000000000031";
const note = "11990000-0000-8000-8000-000000000041";
let conversation: string;

beforeAll(() => {
  sql(`insert into auth.users (id,email) values
    ('${user}','comment-a@invariant.test'), ('${otherUser}','comment-b@invariant.test');
    insert into organizations (id,slug,legal_name,display_name) values
    ('${org}','comment-a','Comment A','Comment A'), ('${otherOrg}','comment-b','Comment B','Comment B');
    insert into user_organizations (user_id,organization_id,role,accepted_at) values
    ('${user}','${org}','manager',now()), ('${otherUser}','${otherOrg}','manager',now());
    insert into channel_sessions (id,organization_id,provider,zernio_account_id,webhook_secret_encrypted,metadata) values
    ('${session}','${org}','zernio_social','aaaaaaaaaaaaaaaaaaaaaaaa','\\x00'::bytea,'{"social_platform":"instagram"}');
    insert into contacts (id,organization_id,social_identity,source) values
    ('${contact}','${org}','instagram:aaaaaaaaaaaaaaaaaaaaaaaa:person-1','social');`);
  conversation = sql(`select fn_upsert_wa_conversation('${org}','${contact}','${session}');`);
  sql(`update conversations set channel='instagram' where id='${conversation}' and organization_id='${org}';
    insert into conversation_notes (id,organization_id,conversation_id,body,created_by_name,created_at)
    values ('${note}','${org}','${conversation}','Comentário público no Instagram: Eu quero',
    'Instagram · comentário público','2026-12-13T18:36:29Z');`);
});

it("nota pública é legível no tenant certo e invisível no outro", () => {
  expect(countAs(user, `select count(*) from conversation_notes where id='${note}'`)).toBe(1);
  expect(countAs(otherUser, `select count(*) from conversation_notes where id='${note}'`)).toBe(0);
});

it("não abre janela de DM, não inventa thread e não dispara turno de IA", () => {
  expect(
    sql(`select count(*) from conversations where id='${conversation}' and channel='instagram'
    and provider_conversation_id is null and last_inbound_at is null`),
  ).toBe("1");
  expect(sql(`select count(*) from messages where conversation_id='${conversation}'`)).toBe("0");
  expect(
    sql(`select count(*) from event_log where organization_id='${org}'
    and event_type='ai_agent.dispatch_requested'`),
  ).toBe("0");
});

it("primeira DM encontra a mesma conversa e a mesma ficha", () => {
  expect(sql(`select fn_upsert_wa_conversation('${org}','${contact}','${session}');`)).toBe(
    conversation,
  );
  expect(
    sql(`select count(*) from conversations where organization_id='${org}'
    and contact_id='${contact}' and channel_session_id='${session}'`),
  ).toBe("1");
});

it("chave da nota barra duplicação e preserva horário original", () => {
  expect(() =>
    sql(`insert into conversation_notes (id,organization_id,conversation_id,body)
    values ('${note}','${org}','${conversation}','reentrega');`),
  ).toThrow();
  expect(
    sql(`select count(*) from conversation_notes where id='${note}'
    and created_at='2026-12-13T18:36:29Z'`),
  ).toBe("1");
});
