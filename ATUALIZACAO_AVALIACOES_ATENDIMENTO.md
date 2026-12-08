# Avaliações de atendimento das empresas

As avaliações são das empresas que anunciam sobras. São avaliações de contato e atendimento, **sem afirmar que houve uma compra verificada**. Clicar no WhatsApp não comprova conversa, pagamento ou entrega.

## O que muda

- Nota de 1 a 5 estrelas, comentário opcional e média com quantidade de avaliações no anúncio e no perfil público da empresa. Sem notas, aparece “Sem avaliações”.
- Pode avaliar quem tem cadastro completo, empresa ativa e um contato registrado pelo botão de WhatsApp de um anúncio disponível daquela empresa. Administradores, moderadores, vendedores parceiros e lojistas não entram nesse público.
- Uma avaliação por usuário e empresa, com possibilidade de edição. Ninguém pode avaliar a própria empresa.
- Após o contato, a página inicial mostra um convite discreto para avaliar. É possível dispensar o convite e avaliar depois pelo perfil da empresa. Não há envio automático de notificações.
- A empresa avaliada pode responder e denunciar conteúdo abusivo. Não pode editar a nota recebida nem excluir críticas.
- Em **Administração → Avaliações de atendimento**, o administrador analisa as denúncias e decide manter, ocultar ou restaurar a avaliação, sempre com justificativa. Uma denúncia não oculta nada automaticamente. Uma crítica negativa, por si só, não é motivo para ocultação.
- Avaliações ocultadas saem da média. O autor vê o motivo da moderação e não consegue republicá-las por edição. Ao restaurar, a nota volta à média.
- Se o conteúdo de uma avaliação já analisada mudar, ele pode ser denunciado novamente. Denúncias repetidas do mesmo conteúdo são bloqueadas e as decisões anteriores ficam registradas no banco.

## Como instalar

1. A migração anterior `supabase/migrations/20261208120000_subscriber_material_validity.sql` precisa estar instalada. Se você já a executou na atualização dos anúncios de assinantes, prossiga.
2. Abra `supabase/migrations/20261208150000_company_reviews.sql`, copie **todo o conteúdo** e execute no **SQL Editor do Supabase** do projeto correto. Não cole somente o nome ou o caminho do arquivo. Aguarde o resultado de sucesso.
3. Envie as alterações do aplicativo ao GitHub e aguarde o deploy da Vercel concluir. Atualize a página para carregar a nova versão.

Esta funcionalidade não adiciona Edge Functions nem agendamentos. Não é necessário publicar novas Edge Functions para as avaliações.

Na primeira instalação, contatos históricos ainda vinculados aos anúncios são aproveitados. Reexecutar a migração não importa esses contatos novamente. Contatos válidos novos ficam registrados mesmo se o anúncio for excluído posteriormente. Nenhuma nota é inventada ou importada de campos antigos.

## Conferência depois da publicação

Use duas contas distintas de clientes com cadastro completo e ativo, além da conta administradora:

1. Com a primeira conta, abra um anúncio disponível da segunda empresa e toque no botão de WhatsApp.
2. Volte à página inicial. O convite para avaliar deve aparecer; também é possível abrir as avaliações no perfil da empresa.
3. Envie estrelas e um comentário. Confira a nota no anúncio e no perfil. Edite a avaliação e confirme que a quantidade não aumenta.
4. Com a conta da empresa avaliada, abra seu perfil público pelo atalho de avaliações, responda à avaliação e, para testar a moderação, envie uma denúncia com justificativa.
5. Como administrador, abra **Avaliações de atendimento**, analise a denúncia e teste ocultar e restaurar. Confira a média e a quantidade após atualizar a tela do cliente.
6. Confirme que uma conta não consegue avaliar a própria empresa, avaliar sem contato registrado ou alterar a nota recebida.

## Validação local

A suíte `tests/company-reviews.test.mjs` executa a migração em PostgreSQL via PGlite e verifica permissões, contatos, avaliações, respostas, denúncias, moderação e reaplicação. As verificações locais não substituem a conferência acima no ambiente publicado.
