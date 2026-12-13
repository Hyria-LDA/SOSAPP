-- ETAPA 1: preparar ANTES de publicar upload-image e o aplicativo.
-- Não exclui dados/arquivos, não muda a leitura nem a moderação existentes.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
REVOKE CREATE ON SCHEMA public FROM PUBLIC, anon, authenticated;

UPDATE storage.buckets SET
  file_size_limit = least(coalesce(file_size_limit, 10485760), CASE WHEN id='logos' THEN 2097152 ELSE 10485760 END),
  allowed_mime_types = ARRAY['image/jpeg','image/png','image/webp']
WHERE id IN ('materiais','logos','banners','store-media','padroes');

CREATE OR REPLACE FUNCTION public.can_upload_app_image(_bucket text, _name text)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public AS $$
DECLARE parts text[]; actor uuid := auth.uid();
BEGIN
  IF actor IS NULL OR _bucket IS NULL OR _name IS NULL OR length(_name)>512
    OR _name !~* '^[a-z0-9][a-z0-9._/-]*\.(jpg|jpeg|png|webp)$' THEN RETURN false; END IF;
  parts := string_to_array(_name,'/');
  IF EXISTS(SELECT 1 FROM unnest(parts) p WHERE p IN ('','.','..')) THEN RETURN false; END IF;
  IF _bucket IN ('banners','padroes') THEN RETURN public.has_role(actor,'admin'); END IF;
  IF _bucket='logos' THEN RETURN array_length(parts,1)=2 AND parts[1]=actor::text; END IF;
  IF _bucket='materiais' THEN
    RETURN array_length(parts,1)=3 AND EXISTS(
      SELECT 1 FROM public.materiais m JOIN public.empresas e ON e.id=m.empresa_id
      WHERE m.id::text=parts[2] AND (e.id::text=parts[1] OR actor::text=parts[1])
        AND e.owner_id=actor AND e.status NOT IN ('suspensa','bloqueada')
    );
  END IF;
  IF _bucket='store-media' THEN RETURN coalesce(public.store_file_access(_name,true),false); END IF;
  RETURN false;
END $$;
REVOKE ALL ON FUNCTION public.can_upload_app_image(text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_upload_app_image(text,text) TO authenticated, service_role;

-- Restrições cumulativas: políticas permissivas antigas não liberam outras pastas.
DROP POLICY IF EXISTS app_image_upload_scope ON storage.objects;
CREATE POLICY app_image_upload_scope ON storage.objects AS RESTRICTIVE FOR INSERT TO authenticated
WITH CHECK (bucket_id NOT IN ('materiais','logos','banners','store-media','padroes') OR public.can_upload_app_image(bucket_id,name));
DROP POLICY IF EXISTS app_image_update_scope ON storage.objects;
CREATE POLICY app_image_update_scope ON storage.objects AS RESTRICTIVE FOR UPDATE TO authenticated
USING (bucket_id NOT IN ('materiais','logos','banners','store-media','padroes') OR public.can_upload_app_image(bucket_id,name))
WITH CHECK (bucket_id NOT IN ('materiais','logos','banners','store-media','padroes') OR public.can_upload_app_image(bucket_id,name));

-- Limites no banco, inclusive para chamadas diretas à API. Texto é dado: não
-- removemos aspas/apóstrofos nem palavras SQL. Nenhum conteúdo vira comando.
CREATE OR REPLACE FUNCTION public.validate_app_form_text() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE limits jsonb; field record; current_data jsonb := to_jsonb(NEW); old_data jsonb;
BEGIN
  IF TG_OP='UPDATE' THEN old_data:=to_jsonb(OLD); END IF;
  limits := CASE TG_TABLE_NAME
    WHEN 'empresas' THEN '{"nome_empresa":500,"responsavel":500,"telefone":100,"whatsapp":100,"email":320,"endereco":1000,"cidade":200,"estado":100,"cep":30,"numero":100,"complemento":1000,"bairro":500}'::jsonb
    WHEN 'materiais' THEN '{"observacoes":8000,"padrao":500,"fabricante":500}'::jsonb
    WHEN 'pedidos_material' THEN '{"observacoes":8000,"padrao":500,"fabricante":500}'::jsonb
    ELSE '{}'::jsonb END;
  FOR field IN SELECT key,value::integer AS max_length FROM jsonb_each_text(limits) LOOP
    IF (TG_OP='INSERT' OR current_data->field.key IS DISTINCT FROM old_data->field.key)
      AND length(current_data->>field.key)>field.max_length THEN
      RAISE EXCEPTION USING ERRCODE='22001', MESSAGE=format('O campo %s permite até %s caracteres.',field.key,field.max_length);
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.validate_app_form_text() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS validate_app_form_text ON public.empresas;
CREATE TRIGGER validate_app_form_text BEFORE INSERT OR UPDATE ON public.empresas FOR EACH ROW EXECUTE FUNCTION public.validate_app_form_text();
DROP TRIGGER IF EXISTS validate_app_form_text ON public.materiais;
CREATE TRIGGER validate_app_form_text BEFORE INSERT OR UPDATE ON public.materiais FOR EACH ROW EXECUTE FUNCTION public.validate_app_form_text();
DROP TRIGGER IF EXISTS validate_app_form_text ON public.pedidos_material;
CREATE TRIGGER validate_app_form_text BEFORE INSERT OR UPDATE ON public.pedidos_material FOR EACH ROW EXECUTE FUNCTION public.validate_app_form_text();
NOTIFY pgrst, 'reload schema';
COMMIT;
