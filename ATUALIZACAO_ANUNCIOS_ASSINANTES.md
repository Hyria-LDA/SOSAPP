# Anúncios sem expiração para assinantes

## Nova regra

- Enquanto o plano pago estiver válido, os anúncios ativos não saem do ar por completar 30 dias. Inclui concessões manuais da administração e planos legados ainda vigentes.
- Se o plano vencer ou voltar para Free, passa a valer o prazo normal de 30 dias desde a publicação/última renovação. Não são concedidos mais 30 dias a partir do fim da assinatura.
- Anúncios ativos com mais de 30 dias voltam a aparecer para assinantes vigentes. A atualização não muda suas datas, não altera sua ordem de publicação e não dispara mensagens em massa.
- Vendidos, pausados, suspensos, em revisão ou arquivados não são reativados. Se o anúncio já tiver o status antigo `expirado` gravado no banco, ele aparece em **Estoque → Expirados** e pode ser renovado manualmente.
- Quantidade/ciclo de uso do plano e validade dos alertas continuam com as regras existentes.

## Como publicar

1. Abra `supabase/migrations/20261208120000_subscriber_material_validity.sql`.
2. Copie **todo o conteúdo do arquivo**, de `BEGIN` até `COMMIT`, incluindo as definições intermediárias. No Supabase, abra **SQL Editor → New query**, cole o conteúdo e execute. Não cole somente o nome/caminho do arquivo.
3. Para incluir a pausa e a busca por nome no estoque, abra também `supabase/migrations/20261208130000_pause_stock_materials.sql`, copie todo o conteúdo e execute em outra consulta no SQL Editor, **depois** do SQL anterior. Se reaplicar o SQL anterior futuramente, reaplique em seguida o SQL de pausa.
4. Depois do sucesso dos dois SQLs, publique os arquivos atualizados pelo GitHub/Vercel. Essa ordem é necessária: as telas novas consultam a regra que o SQL instala.
5. Recarregue o site/aplicativo para usar a versão nova. Caso o aplicativo distribua uma cópia local das telas, publique também a atualização nativa.

Não há Edge Functions novas para subir. O SQL pode ser reaplicado e não cria novos agendamentos.

## Conferência após publicar

- Em uma conta assinante válida, confira um anúncio ativo publicado há mais de 30 dias: deve aparecer em **Ativos**, na busca e no perfil público da empresa. Na página inicial, a exibição também depende da região e da rotação dos anúncios.
- Em uma conta Free, um anúncio com mais de 30 dias deve continuar em **Expirados**, com o botão para renovar.
- Anúncios vendidos e anúncios sob moderação devem manter sua situação.

A implementação foi validada localmente. A execução no banco de produção e a publicação dos arquivos são etapas separadas.

## Referência técnica

O filtro do servidor usa um [campo calculado do PostgREST](https://docs.postgrest.org/en/stable/references/api/computed_fields.html), calculado pela mesma regra da exposição pública. Assim ele é aplicado antes do limite e da paginação, inclusive nas consultas feitas pelo dono do anúncio e pelo administrador.

## Pausa e busca no estoque

- Use **Pausar anúncio** para guardar a peça na aba **Pausados**. Fotos, descrição, medidas e preço permanecem salvos para o proprietário; a peça deixa de aparecer para os outros clientes. A administração mantém o acesso de moderação.
- Na aba **Pausados**, use **Reativar anúncio** para voltar a anunciar, respeitando a situação da empresa e o limite do plano. Uma peça ainda válida mantém a data de publicação. Uma peça Free vencida inicia um novo ciclo de 30 dias ao ser reativada.
- Pausar e reativar no mesmo ciclo não repete avisos de material novo. Uma renovação de prazo segue as regras normais das notificações.
- A busca por nome considera o padrão e o fabricante, aceita texto sem acentos e funciona na aba selecionada. O texto e a ordenação ficam no endereço da página para serem preservados ao voltar de um anúncio.
- Nenhuma peça é pausada, reativada ou excluída automaticamente ao instalar esta atualização.

Para conferir, pause uma peça, procure-a usando outra conta e confirme que deixou de aparecer. Na conta proprietária, confira os dados em **Pausados**, teste a busca e reative a peça.

A busca usa o operador [imatch do PostgREST](https://docs.postgrest.org/en/stable/references/api/tables_views.html#operators), com os símbolos digitados tratados como texto literal. Os filtros de propriedade e situação são aplicados antes do retorno dos resultados.
