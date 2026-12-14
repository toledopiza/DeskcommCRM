# Comentários públicos do Instagram no histórico

Destino: núcleo. A integração social já pertence ao núcleo; esta mudança completa sua entrada de contexto público sem alterar o atendimento por DM.

## Comportamento

`comment.received` entra pelo webhook autenticado da sessão social. A organização vem da sessão resolvida pelo token do caminho; a conta e a plataforma do payload precisam corresponder à sessão. Somente Instagram é habilitado nesta entrega.

`lib/channels/social/comentarios.ts` valida o comentário, resolve a ficha pelo identificador estável da plataforma usando o mesmo resolvedor das DMs e grava uma `conversation_notes`. A nota contém autoria, texto, horário original e link da publicação. O ID determinístico inclui organização, sessão, conta e comentário: reentregas, concorrência e recuperação do mesmo comentário convergem para uma nota.

A conversa é resolvida por contato e sessão, sem inventar `provider_conversation_id`. Uma DM posterior usa a mesma conversa e preenche sua thread real pelo fluxo já existente. O comentário não grava `messages`, não atualiza `last_inbound_at` e não passa pelos efeitos de entrada de mensagens. Assim, não abre janela de DM nem dispara turno do agente. Respostas da própria conta e amostras do provedor são ignoradas.

Falha ao resolver a ficha, criar a conversa ou persistir a nota gera erro; não é convertida em sucesso. O provedor pode reentregar. Uma nota persistida gera auditoria `conversation.note_added`; duplicatas não geram uma segunda auditoria.

## Ativação e recuperação

1. Instalar uma imagem que contenha a implementação antes de alterar a assinatura de eventos.
2. Em Conexões, usar **Ressincronizar webhook** no Instagram. A ação acrescenta `comment.received` aos eventos existentes, preserva o segredo e relê a configuração para conferir o efeito.
3. Novas conexões Instagram já incluem o evento. Outras redes permanecem com os eventos de DM existentes.
4. Comentários anteriores à assinatura não chegam retroativamente. A recuperação precisa ler o comentário original pelo provedor e usar a mesma ingestão e o mesmo ID determinístico. Não reenviar o evento para endpoints que possam disparar automações de mensagens.

Não há migration ou variável de ambiente nova. O registro usa o modelo de notas internas e sua RLS existentes.

O utilitário `scripts/recuperar-comentario-instagram.ts` recebe `--org`, `--session` e
`--payload` (arquivo JSON original, fora do Git). Por padrão, confere a sessão e
mostra apenas a chave da nota, sem escrever. Com `--apply`, usa a mesma ingestão
do webhook e sua deduplicação. Deve rodar no ambiente normal da aplicação, com
as credenciais de serviço já configuradas, sem imprimi-las ou copiá-las para o JSON.

## Integração com o sistema

| Pergunta        | Artefato concreto                                                                                 |
| --------------- | ------------------------------------------------------------------------------------------------- |
| Entrada         | `handleInboundWebhook` e `ingestSocialInbound`, após assinatura e resolução da sessão             |
| Saída           | `conversation_notes` e `conversation.note_added`                                                  |
| Tela e porta    | Inbox, conversa do contato, nota interna renderizada por `ChatThread`                             |
| Anti-morte      | Erros retornam ao webhook para reentrega; PK determinística protege o retry                       |
| Configuração    | Conexões, ação Ressincronizar webhook; falha de releitura recusa sucesso                          |
| Continuidade    | A nota dá contexto ao atendente; a DM mantém a thread e os efeitos próprios de mensagem           |
| Laço de retorno | Falha de persistência provoca reentrega; falta de confirmação da assinatura mantém a ação em erro |
| Mapa            | `docs/architecture/comentarios-instagram.architecture.json`                                       |

Limites: o comentário sozinho não autoriza enviar DM; não há resposta pública automática, criação de follow-up ou importação retroativa automática nesta mudança. A ingestão social existente responde após processar: sua tabela de arquivo de webhook ainda não aceita `zernio_social`, portanto não se habilita confirmação antecipada sem persistência durável.

## Verificação

- `comentarios.test.ts`: nota, autoria, link, horário, replay, concorrência, isolamento, evento de teste, resposta própria, erros e preservação de DMs.
- `ressincronizar.test.ts`: inclusão do evento sem perda dos anteriores, idempotência e recusa quando o provedor ignora a alteração.
- `tests/invariants/comentarios-instagram.test.ts`: RLS das notas, identidade da conversa, ausência de mensagem/turno e PK contra duplicação em Postgres descartável.
- A prova visual em ambiente fresco e a validação da assinatura real são verificações separadas; unitários com provedor simulado não as substituem.
