# Proteção de formulários e imagens — 13/12/2026

## Estado da entrega

Código e scripts preparados e testados localmente. **Não foi executado SQL, publicado código ou alterado arquivo/dado no Supabase de produção nesta etapa.** Não basta fazer push no GitHub: há uma Edge Function nova e dois passos no banco.

## O que foi verificado e alterado

- Os formulários revisados usam os métodos do cliente Supabase e RPCs com argumentos separados. Não foi identificada concatenação de texto do formulário em comandos SQL executáveis nos caminhos revisados. Os quatro EXECUTE de gerenciamento de arquivos em `store_prepare_user_deletion` usam `USING`; os outros EXECUTE encontrados fazem alterações administrativas de migração. Não foi criada uma falsa proteção baseada em remover apóstrofos, palavras SQL ou caracteres legítimos.
- Novo limite de texto no banco para dados cadastrais, descrições e campos de materiais/buscas. Alterações em outros campos de registros antigos continuam possíveis mesmo se o registro já tiver texto acima do limite. Descrições permitem até 8.000 caracteres; a migração especifica os demais limites.
- Removida a permissão de criar objetos no esquema public dos papéis comuns. Não muda dados nem dá permissões adicionais de leitura.
- As sete chamadas de upload do aplicativo passam pela função `upload-image`: foto/miniatura de sobra, logo da empresa, banner administrativo e três envios do portal lojista.
- A função valida a sessão no servidor, consulta a permissão com o JWT do solicitante e verifica o destino, tamanho real do corpo, formato raster, dimensões, extensão e MIME. Reconfere a permissão antes de gravar. Não aceita usuário/empresa fornecidos no corpo como prova de autorização. Não permite sobrescrever arquivos existentes nem retorna detalhes internos do banco.
- Materiais só podem receber imagens no caminho do anúncio pertencente ao usuário, respeitando empresas bloqueadas/suspensas; logos usam a pasta do usuário; banners e catálogo exigem administrador; lojistas continuam sujeitos ao contrato, reserva e permissões existentes.
- O app decodifica e regrava as imagens como WebP/JPEG, descartando o conteúdo e os metadados originais. SVG/documentos/executáveis não são aceitos como fontes. Corrigido também o fallback de navegadores que não geram WebP para não declarar um MIME diferente do arquivo real.
- O servidor permite JPG/PNG/WebP: logos até 2 MiB; demais áreas até 10 MiB. O limite de entrada antes da compressão é de até 20 MiB (ou o limite menor já existente em cada formulário); imagens com mais de 40 milhões de pixels ou lado acima de 16.384 pixels são recusadas.
- Não há fallback de upload direto se a função falhar. O SQL final bloqueia INSERT/UPDATE diretos nos cinco buckets para anon/authenticated, inclusive com políticas permissivas antigas. Não altera leitura, moderação ou exclusão autorizada.

## Publicar nesta ordem

1. No SQL Editor do Supabase, executar **o conteúdo completo** de `supabase/migrations/20261213120000_image_upload_security.sql`. Esta é a preparação, sem bloquear o fluxo antigo de imagens válidas. Aguardar sucesso.
2. No Terminal, dentro da pasta do aplicativo, publicar apenas a função nova:

   ```sh
   npx supabase functions deploy upload-image --project-ref yzbfjqeltqgqpqecmwdv
   ```

   O `supabase/config.toml` já está configurado. A função valida o JWT explicitamente com `getUser`. SUPABASE_URL, SUPABASE_ANON_KEY e SUPABASE_SERVICE_ROLE_KEY são variáveis internas do ambiente Supabase; não coloque a chave privada no app, no GitHub ou no chat.
3. Subir as alterações no GitHub e aguardar a Vercel concluir. Reabrir o app/site para carregar a nova versão. Testar uma sobra com foto, a logo e um banner com as contas apropriadas. O wrapper nativo desta cópia carrega o site online; não há alteração de plugin nativo nesta entrega.
4. **Somente depois de confirmar os envios da nova versão**, executar o conteúdo completo de `supabase/manual/20261213_require_verified_image_uploads.sql`. Este passo é indispensável: até ele ser aplicado, o caminho direto antigo continua disponível dentro das regras da etapa 1. Clientes que ainda mantiverem a página antiga aberta precisarão recarregar para enviar imagens.
5. Executar `supabase/manual/20261213_check_image_security.sql` para conferir as regras instaladas. Repetir um envio normal após o bloqueio. Uma sobra sem foto continua permitida.

Não ativar a etapa 4 antes da função e do código novo. A função não é publicada automaticamente pela Vercel. Não é necessário republicar as outras Edge Functions.

## Recuperação

Se houver problema de compatibilidade após o bloqueio, `supabase/manual/20261213_restore_direct_image_uploads.sql` remove **somente a exigência de passagem pelo novo endpoint**, preservando tipos/tamanho e controle de pastas da etapa 1. Isso reabre o fluxo antigo e reduz a proteção; usar somente para recuperação. Não corrige uma Edge Function ausente para clientes que já usam a versão nova: nesse caso publique/corrija a função ou reverta o código web. Nenhum script apaga arquivos ou anúncios.

## Validação local

111 testes passaram, cobrindo arquivos disfarçados, cabeçalhos truncados, tipos/extensões incompatíveis, tamanho real sem Content-Length, dimensões excessivas, caminhos ambíguos, sessão inválida, revogação de acesso, falha fechada do cliente, permissões e bloqueio de uploads diretos em PostgreSQL/PGlite. Também foram executados os testes de moderação, anúncios com/sem foto e limpeza em caso de falha, portal lojista, publicidade e avaliações. A verificação TypeScript e o build web passaram.

## Limites e próximos cuidados

- Não há garantia de risco zero. A inspeção no servidor verifica estrutura do contêiner de imagem, não faz decodificação completa dos pixels nem antivírus. Imagens construídas especialmente ainda podem passar por inspeção estrutural; os mecanismos de renderização e dependências precisam continuar atualizados. A regravação no navegador é uma camada adicional, não substitui a validação do servidor.
- Nenhum arquivo antigo foi escaneado, removido ou regravado. Dados históricos não foram alterados.
- Credenciais administrativas/service_role continuam privilegiadas por definição. Elas devem permanecer somente no servidor. Não foi feita auditoria completa de todas as configurações/rotinas atualmente implantadas em produção.
- URLs de upload assinadas emitidas anteriormente podem continuar válidas até expirar; não emitir novas URLs que contornem a função. Esta versão do app não emite URLs de upload assinadas.
- Esta entrega não adiciona cotas por usuário, limitação de requisições ou antivírus externo. O limite por arquivo não impede abuso de volume por um usuário autorizado.

## Referências

- [PostgreSQL: comandos dinâmicos com parâmetros USING](https://www.postgresql.org/docs/current/plpgsql-statements.html#PLPGSQL-STATEMENTS-EXECUTING-DYN)
- [Supabase: permissões de Storage e RLS](https://supabase.com/docs/guides/storage/security/access-control)
- [Supabase: limites por bucket](https://supabase.com/docs/guides/storage/uploads/file-limits)
- [Supabase: permissões e uploads assinados](https://supabase.com/docs/guides/storage/security/permissions)
