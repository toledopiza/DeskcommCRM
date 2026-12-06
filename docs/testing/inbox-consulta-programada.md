# Inbox consultada a cada dois minutos

Esta instalação da EVVE usa consultas periódicas de 120 segundos para mensagens, lista de conversas, rascunhos assistidos, avisos de retenção, notas, passagens e participantes. Contadores e estado dos canais já usam esse intervalo. A política foi solicitada pelo proprietário para reduzir o trabalho em uma instância Supabase Nano, aceitando até dois minutos de atraso na atualização automática.

As assinaturas desses dados ficam desativadas. O transporte compartilhado e seus padrões permanecem disponíveis às outras telas. A exceção deliberada é `useParticipacoesRealtime`: o evento de revogação de acesso limpa imediatamente o cache de conversa e mensagens. Ele protege dados já carregados quando a pessoa deixa de participar de um atendimento; não transporta atualizações de mensagens.

O helper de conferência conserva a pausa em aba oculta e a leitura imediata ao retornar. Na Inbox, sua detecção de perda de eventos fica desligada: uma novidade encontrada por consulta é esperada e não representa falha de um canal que foi desativado. O padrão de detecção das outras telas não muda. Invalidações feitas pelas ações explícitas continuam imediatas; uma sugestão gerada em segundo plano pode demorar até dois minutos para aparecer.

## Validação

`hooks/inbox/consulta-programada.test.tsx` monta os hooks reais e um QueryClient real, com relógio controlado e respostas HTTP simuladas. A medição cobre nove origens em seis minutos, sem eventos nem interação, excluindo a primeira carga. O transporte é simulado na borda; o teste separado de `tests/unit/realtime-bootstrap.test.tsx` comprova que um canal desativado não busca token, assina nem tenta reconectar.

O teste também verifica atualização imediata após invalidação explícita, pausa em aba oculta, respeito ao modo nota e às permissões e ausência de falso alerta de perda de evento. Os casos existentes de participação continuam protegendo a limpeza do cache quando há revogação de acesso. O teste de tela dos participantes usa a nova consulta periódica para alterações remotas e mantém convite/remoção atualizando imediatamente.

O controle executado na base anterior registrou 114 consultas periódicas: 90 de rascunhos, 12 de avisos e três de cada uma das quatro origens já espaçadas. As consultas auxiliares dependiam de eventos e não tiveram chamadas periódicas nesse controle ocioso. Depois da alteração, as nove origens fizeram três chamadas cada, totalizando 27: redução de aproximadamente 76,3% nesse conjunto. Rascunhos e avisos, isoladamente, passaram de 102 para seis chamadas, cerca de 94,1% menos. Os cinco canais de atualização observados nesse teste ficaram desativados; o canal de revogação de acesso é verificado separadamente.

Uma redução de requisições nesse teste não demonstra redução proporcional de CPU, RAM ou cobrança. A validação em produção precisa registrar a disponibilidade do Supabase, versões, imagens e preservação dos demais serviços. Abas abertas antes da publicação precisam recarregar para usar a nova política. Não é necessário enviar WhatsApp real para medir consultas de leitura.

Destino: ajuste de infraestrutura da instalação, com alterações pontuais no cliente; nenhum schema, RLS, webhook ou worker foi alterado. A base da imagem mantém Fathom e as correções anteriores dos crons. Não foi incorporada uma atualização do produto inteiro.
