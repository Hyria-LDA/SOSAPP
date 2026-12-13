-- Reversão de emergência da etapa FINAL: restaura somente os envios diretos
-- sujeitos às políticas de pasta/usuário, tipos e tamanho da etapa 1.
-- Remove a exigência de verificação no servidor. Não remove nem altera arquivos.
BEGIN;
DROP POLICY IF EXISTS app_images_require_verified_insert ON storage.objects;
DROP POLICY IF EXISTS app_images_require_verified_update ON storage.objects;
COMMIT;
