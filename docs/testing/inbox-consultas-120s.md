# Consultas periódicas da Inbox em dois minutos

Nesta instalação, esta etapa foi substituída pela [consulta programada sem atualizações de mensagens em tempo real](inbox-consulta-programada.md). O restante deste documento registra a política anterior, que ainda preservava essas assinaturas.

Destino: núcleo. Os hooks e componentes existentes compõem a operação comum de mensagens; não há recurso opcional novo.

Contadores, verificações de segurança da lista e da conversa e consultas de estado dos canais usam 120 segundos. O indicador de conexões na navegação também usa esse intervalo porque observa a mesma consulta da Inbox. Manter ali 30 segundos conservaria a carga mesmo com o seletor mais lento. O aviso de número fora do ar segue a mesma cadência. A Central de Conexões mantém seu intervalo próprio de 10 segundos; quadro e linha do tempo mantêm o padrão de segurança de 45 segundos.

As inscrições, filtros por organização/conversa e callbacks do Realtime não mudam. O agrupamento de eventos continua em 150 ms. A conferência de segurança pausa em aba oculta e ocorre imediatamente ao retornar. Se o Realtime falhar com a aba continuamente visível, a atualização de segurança pode demorar até dois minutos. Contadores e estado dos canais também podem ficar até dois minutos defasados sem outra invalidação.

## Verificação e medição controlada

`hooks/inbox/intervalos-ociosos.test.tsx` monta os hooks reais e o indicador de conexões com QueryClient real, relógio controlado e respostas HTTP simuladas. Não simula o intervalo nem a rede de segurança. Em seis minutos ociosos, excluindo a primeira carga, o código anterior fez 12 consultas de contadores, 12 de canais, oito de lista e oito de mensagens: 40. Com os novos intervalos, faz três de cada origem: 12, redução de 70% nesse conjunto. Por origem: 75% para contadores/canais e 62,5% para lista/mensagens. Isso mede chamadas do cliente, não CPU, memória ou custo total do banco.

Os outros casos entregam eventos de conversa e mensagem e comprovam atualização em 160 ms, sem aguardar o temporizador. Também comprovam ausência de consultas extras em aba oculta e retorno imediato. Os testes existentes de reconexão, atualização na lista, estabilidade de chave, recarga sem skeleton e troca de número compõem a regressão focada.

## Continuidade e limites

Entrada: os mesmos webhooks e eventos existentes. Saída: lista, conversa, contadores e indicador de conexão existentes na navegação. Não foi criada rota, tabela, permissão, auditoria de leitura nem configuração nova. O laço de recuperação continua sendo `useRefetchDeSeguranca`, sua detecção de divergências e a conferência ao voltar para a aba. Não há peça nova no mapa de arquitetura. As ações de envio e as validações no servidor continuam existentes.

Em produção, comparar janelas novas de `pg_stat_statements`, registrando `stats_reset` e descartando janelas com reinício. As consultas globais incluem outras telas, abas e rotinas, portanto sua variação não pode ser atribuída integralmente à Inbox. A medição controlada e a observação global devem ser identificadas separadamente.
