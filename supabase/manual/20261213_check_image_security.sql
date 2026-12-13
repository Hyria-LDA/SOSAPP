-- SOMENTE LEITURA. Não retorna chaves, arquivos, dados pessoais ou tokens.
SELECT id AS bucket, public AS publico, file_size_limit AS limite_bytes, allowed_mime_types AS tipos
FROM storage.buckets WHERE id IN ('materiais','logos','banners','store-media','padroes') ORDER BY id;
SELECT policyname, permissive, roles, cmd, qual, with_check
FROM pg_policies WHERE schemaname='storage' AND tablename='objects'
 AND policyname IN ('app_image_upload_scope','app_image_update_scope','app_images_require_verified_insert','app_images_require_verified_update') ORDER BY policyname;
SELECT to_regprocedure('public.can_upload_app_image(text,text)') IS NOT NULL AS funcao_de_permissao_instalada,
 to_regprocedure('public.validate_app_form_text()') IS NOT NULL AS validacao_de_texto_instalada,
 NOT has_schema_privilege('authenticated','public','CREATE') AS usuario_sem_criacao_de_objetos,
 NOT has_schema_privilege('anon','public','CREATE') AS visitante_sem_criacao_de_objetos;
-- O resultado acima verifica o banco. A Edge Function deve ser conferida
-- também no painel Functions e com um envio normal após a atualização.
