# Lojistas: um acesso de consulta por link

## Como fica

A aba **Administração → Lojistas** lista cada link já cadastrado em **Vendedores Parceiros** como um lojista, mesmo quando ainda não existe login. Ao abrir o link, o administrador define um e-mail de acesso e uma senha de 12 a 128 caracteres.

O e-mail pode ser interno, sem caixa postal. Ele é confirmado na criação, sem envio de mensagem. O cliente entra pela tela de login normal e segue para **/lojista**, onde consulta somente os resultados do link atribuído: downloads rastreados, cadastros, pagantes e evolução nos últimos 30 dias. Não recebe dados pessoais dos indicados, comissões, edição do link ou controles de publicidade.

Os totais seguem as fontes do resumo de Vendedores Parceiros. “Downloads” são instalações registradas pelo rastreamento, não todos os downloads das lojas Apple/Google. “Pagantes” conta quem já teve a primeira conversão registrada; não representa apenas assinaturas que estão ativas hoje. O gráfico usa datas de Brasília/São Paulo; os totais consideram todo o histórico.

Cada link pode ter um único acesso novo e cada acesso pertence a um único link. O administrador pode redefinir a senha ou pausar esse acesso. Pausar o acesso não desativa o link de divulgação nem apaga seus resultados.

Os códigos dos links, seus históricos e os dados de publicidade existentes são preservados. Os acessos do portal anterior continuam funcionando; a gestão anterior de campanhas permanece acessível por um atalho na administração. A mudança não transforma nem apaga contas existentes automaticamente.

## Publicação

1. No projeto, abra `supabase/migrations/20261208140000_store_link_accounts.sql`. Copie **todo o conteúdo**, cole em **Supabase → SQL Editor → New query** e execute. Não cole somente o nome do arquivo. O projeto deve ter as migrações anteriores do portal de lojistas instaladas.
2. Publique a nova Edge Function **store-link-admin**, usando os arquivos atualizados deste projeto. No Terminal, aberto na pasta do projeto:

   ```sh
   npx supabase functions deploy store-link-admin --project-ref yzbfjqeltqgqpqecmwdv
   ```

   Se solicitar login, execute `npx supabase login` e depois repita a publicação. O arquivo `supabase/config.toml` já inclui a configuração desta função. Ela verifica a sessão e a permissão de administrador no servidor.
3. Envie os arquivos alterados ao GitHub e aguarde o deploy do Vercel concluir.
4. Recarregue o site. Na administração, abra **Lojistas**, escolha um link e crie seu acesso com e-mail e senha.
5. Em outra janela do navegador, entre com esse login. Confira se aparecem o nome, código e resultados do link correto. A redefinição de senha de um e-mail sem caixa postal deve ser feita pelo administrador.

Nenhuma chave ou segredo novo precisa ser copiado para o aplicativo. O SQL e a Edge Function devem ser publicados antes da nova tela. Criar uma conta nesta tela não envia e-mails ou mensagens ao cliente; o administrador entrega o acesso pelo meio que escolher.

## Verificação

- Um lojista não consegue consultar outro parceiro mudando o endereço ou os parâmetros da consulta.
- Novas contas não recebem acesso aos contratos, banners, arquivos privados ou relatórios consolidados do portal anterior.
- O mesmo link não aceita dois acessos novos. Uma conta comum, administrativa ou de publicidade não é reaproveitada silenciosamente.
- Uma falha ao vincular tenta remover somente o login recém-criado naquela tentativa. Nunca remove o vendedor ou o histórico de indicação.
- Pausar o acesso bloqueia novas consultas do lojista, mantendo o relatório disponível ao administrador.

Os arquivos são preparados e testados localmente. A publicação no Supabase e no Vercel é uma etapa separada.
