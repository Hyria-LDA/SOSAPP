-- Pausar/reativar anúncios do próprio estoque e buscar pelo padrão/fabricante.
-- Aplicar após 20261208120000_subscriber_material_validity.sql, antes do frontend.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- Exige a regra única de validade para não publicar anúncios Free já vencidos.
DO $$
BEGIN
  IF to_regprocedure('public.material_within_validity(uuid,timestamp with time zone)') IS NULL THEN
    RAISE EXCEPTION 'Execute primeiro 20261208120000_subscriber_material_validity.sql.';
  END IF;
END $$;

-- Campo calculado: filtra antes do limite da API e não altera os textos salvos.
-- O parâmetro sem nome mantém a função fora da lista de RPCs do PostgREST.
CREATE OR REPLACE FUNCTION public.stock_search_text(public.materiais)
RETURNS text LANGUAGE sql IMMUTABLE SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
  SELECT btrim(regexp_replace(lower(regexp_replace(
    normalize(coalesce(($1).padrao, '') || ' ' || coalesce(($1).fabricante, ''), NFD),
    U&'[\0300-\036f]', '', 'g'
  )), '\s+', ' ', 'g'));
$$;
REVOKE ALL ON FUNCTION public.stock_search_text(public.materiais) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.stock_search_text(public.materiais) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.set_my_material_paused(_material_id uuid, _paused boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  uid uuid := auth.uid();
  company_id uuid;
  company_status public.empresa_status;
  mat public.materiais%ROWTYPE;
  st jsonb;
  limite integer;
  atual integer;
  renew_cycle boolean := false;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Faça login para alterar o anúncio.' USING ERRCODE = '42501'; END IF;
  IF _paused IS NULL OR _material_id IS NULL THEN
    RAISE EXCEPTION 'Informe o anúncio e a ação desejada.' USING ERRCODE = '22023';
  END IF;

  -- A linha da empresa serializa retomadas simultâneas de anúncios diferentes.
  -- Apenas o proprietário pode usar esta RPC, inclusive quando é administrador.
  SELECT e.id, e.status INTO company_id, company_status
  FROM public.empresas e JOIN public.materiais m ON m.empresa_id = e.id
  WHERE m.id = _material_id AND e.owner_id = uid FOR UPDATE OF e;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Anúncio não encontrado ou sem permissão.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO mat FROM public.materiais
  WHERE id = _material_id AND empresa_id = company_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Anúncio não encontrado ou sem permissão.' USING ERRCODE = '42501';
  END IF;

  IF _paused THEN
    IF mat.status = 'pausado' THEN
      RETURN jsonb_build_object('ok', true, 'status', 'pausado', 'renewed', false);
    END IF;
    IF mat.status NOT IN ('ativo', 'expirado') THEN
      RAISE EXCEPTION 'Este anúncio não pode ser pausado.' USING ERRCODE = 'check_violation';
    END IF;
    UPDATE public.materiais SET status = 'pausado' WHERE id = mat.id;
    RETURN jsonb_build_object('ok', true, 'status', 'pausado', 'renewed', false);
  END IF;

  IF mat.status <> 'pausado' THEN
    RAISE EXCEPTION 'Somente anúncios pausados podem ser reativados por esta opção.' USING ERRCODE = 'check_violation';
  END IF;
  IF company_status <> 'ativa' THEN
    RAISE EXCEPTION 'Sua empresa precisa estar ativa para reativar anúncios.' USING ERRCODE = '42501';
  END IF;

  -- Pausados não consomem a cota atual; checar em TODA retomada evita excedê-la
  -- mesmo quando ainda não passaram 30 dias da publicação original.
  st := public.get_user_plan_status(uid);
  limite := (st->'plano'->>'max_anuncios')::integer;
  atual := (st->'uso'->>'anuncios')::integer;
  IF limite IS NULL OR atual IS NULL THEN
    RAISE EXCEPTION 'Não foi possível verificar o limite do plano. Tente novamente.';
  END IF;
  IF limite <> -1 AND atual >= limite THEN
    RAISE EXCEPTION 'Limite de anúncios do plano % atingido (%/%).', st->'plano'->>'nome', atual, limite
      USING ERRCODE = 'check_violation';
  END IF;

  renew_cycle := NOT public.material_within_validity(mat.empresa_id, mat.created_at);
  UPDATE public.materiais
  SET status = 'ativo', created_at = CASE WHEN renew_cycle THEN now() ELSE mat.created_at END
  WHERE id = mat.id;
  RETURN jsonb_build_object('ok', true, 'status', 'ativo', 'renewed', renew_cycle);
END;
$$;
REVOKE ALL ON FUNCTION public.set_my_material_paused(uuid,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_my_material_paused(uuid,boolean) TO authenticated;

-- Pausar e voltar ao mesmo ciclo não deve repetir avisos de material novo.
-- Preserva integralmente os filtros de cada trigger e os atrasos configurados.
-- Uma renovação real (data alterada) continua seguindo o fluxo de notificações.
DO $$
DECLARE
  signature text;
  definition text;
  patched text;
  guard text := $guard$BEGIN
  -- stock_silent_resume_guard
  IF TG_OP = 'UPDATE' AND OLD.status = 'pausado' AND NEW.status = 'ativo'
    AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at THEN
    RETURN NEW;
  END IF;
$guard$;
BEGIN
  FOREACH signature IN ARRAY ARRAY['public.match_pedidos_on_material()', 'public.match_alertas_on_material()'] LOOP
    -- Alguns projetos só instalaram o sistema novo de buscas, sem alertas legados.
    IF to_regprocedure(signature) IS NULL THEN CONTINUE; END IF;
    SELECT pg_get_functiondef(to_regprocedure(signature)) INTO definition;
    IF position('stock_silent_resume_guard' IN definition) > 0 THEN CONTINUE; END IF;
    patched := regexp_replace(definition, '\mBEGIN\M', guard, 'i');
    IF patched = definition THEN
      RAISE EXCEPTION 'Não foi possível preparar a retomada silenciosa em %. Nenhuma alteração aplicada.', signature;
    END IF;
    EXECUTE patched;
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';
COMMIT;
