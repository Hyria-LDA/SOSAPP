-- ETAPA FINAL: execute SÓ DEPOIS da função upload-image e da nova versão do app.
-- Bloqueia upload direto, inclusive nomes/MIME falsificados. A função usa
-- service_role SOMENTE após autenticar, conferir permissão e verificar a imagem.
BEGIN;
SET LOCAL lock_timeout='5s';
DO $$ BEGIN
 IF to_regprocedure('public.can_upload_app_image(text,text)') IS NULL THEN
  RAISE EXCEPTION 'Execute primeiro 20261213120000_image_upload_security.sql.';
 END IF;
END $$;
DROP POLICY IF EXISTS app_images_require_verified_insert ON storage.objects;
CREATE POLICY app_images_require_verified_insert ON storage.objects AS RESTRICTIVE FOR INSERT TO anon,authenticated
WITH CHECK(bucket_id NOT IN ('materiais','logos','banners','store-media','padroes'));
DROP POLICY IF EXISTS app_images_require_verified_update ON storage.objects;
CREATE POLICY app_images_require_verified_update ON storage.objects AS RESTRICTIVE FOR UPDATE TO anon,authenticated
USING(bucket_id NOT IN ('materiais','logos','banners','store-media','padroes'))
WITH CHECK(bucket_id NOT IN ('materiais','logos','banners','store-media','padroes'));
COMMIT;
