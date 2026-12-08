-- Anúncios de assinantes continuam visíveis enquanto o plano estiver vigente.
-- Execute este arquivo inteiro no SQL Editor ANTES de publicar o frontend.
-- Não altera datas/status de anúncios e não envia notificações durante a instalação.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- A concessão vigente pode vir da loja de aplicativos ou da administração.
-- Planos legados inativos para novas vendas continuam válidos para seus assinantes.
-- O plano referenciado prevalece sobre texto legado; Free nunca herda o benefício.
CREATE OR REPLACE FUNCTION public.company_has_active_subscription(_empresa_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.empresas e
    LEFT JOIN public.planos p ON p.id = e.plano_id
    WHERE e.id = _empresa_id
      AND e.status = 'ativa'
      AND lower(btrim(coalesce(p.slug, nullif(e.plano, ''), 'free'))) IN
        ('tx', 'ultra', 'premium', 'brilhante')
      AND (e.plano_vencimento IS NULL OR e.plano_vencimento > now())
  );
$$;

-- Centraliza apenas a validade temporal. Status e permissões continuam separados.
CREATE OR REPLACE FUNCTION public.material_within_validity(_empresa_id uuid, _created_at timestamptz)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
  SELECT coalesce(_created_at > now() - interval '30 days', false)
    OR public.company_has_active_subscription(_empresa_id);
$$;

-- Campo calculado para filtrar no servidor antes de limite/paginação, inclusive
-- quando o proprietário ou administrador pode ler anúncios expirados pela RLS.
-- Parâmetro sem nome evita expor esta função como RPC no PostgREST.
CREATE OR REPLACE FUNCTION public.material_is_current(public.materiais)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
  SELECT coalesce(($1).status = 'ativo'
    AND public.material_within_validity(($1).empresa_id, ($1).created_at), false);
$$;

REVOKE ALL ON FUNCTION public.company_has_active_subscription(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.material_within_validity(uuid,timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.material_is_current(public.materiais) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.company_has_active_subscription(uuid),
  public.material_within_validity(uuid,timestamptz), public.material_is_current(public.materiais)
  TO anon, authenticated, service_role;

DROP POLICY IF EXISTS "Materiais ativos visíveis" ON public.materiais;
CREATE POLICY "Materiais ativos visíveis" ON public.materiais FOR SELECT TO authenticated
USING (
  (status = 'ativo' AND public.material_within_validity(empresa_id, created_at))
  OR EXISTS (SELECT 1 FROM public.empresas e WHERE e.id = empresa_id AND e.owner_id = auth.uid())
  OR public.has_role(auth.uid(), 'admin')
);
DROP POLICY IF EXISTS "Materiais ativos públicos (anon)" ON public.materiais;
CREATE POLICY "Materiais ativos públicos (anon)" ON public.materiais FOR SELECT TO anon
USING (status = 'ativo' AND public.material_within_validity(empresa_id, created_at));

-- A assinatura de cinco argumentos não pode oferecer defaults nos primeiros
-- quatro: isso torna a chamada legada de três argumentos ambígua no PostgreSQL.
-- Recriação transacional, sem CASCADE: dependências desconhecidas interrompem
-- a instalação inteira, preservando a versão anterior e todos os dados.
DROP FUNCTION IF EXISTS public.materiais_perto_de_voce(double precision,double precision,integer,double precision,text);
CREATE OR REPLACE FUNCTION public.materiais_perto_de_voce(
  _lat double precision, _lon double precision,
  _limit integer, _raio_km double precision, _seed text DEFAULT ''
)
RETURNS TABLE (
  id uuid, padrao text, fabricante text, preco numeric, cidade text, estado text,
  latitude double precision, longitude double precision, distancia_km double precision,
  plano_slug text, plano_vigente boolean
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT m.id, m.padrao, m.fabricante, m.preco, m.cidade, m.estado, m.latitude, m.longitude,
    CASE WHEN _lat IS NOT NULL AND _lon IS NOT NULL AND m.latitude IS NOT NULL AND m.longitude IS NOT NULL
      THEN public.haversine_km(_lat, _lon, m.latitude, m.longitude) ELSE NULL END,
    p.slug,
    (p.slug = 'free' OR e.plano_vencimento IS NULL OR e.plano_vencimento > now())
  FROM public.materiais m
  JOIN public.empresas e ON e.id = m.empresa_id
  LEFT JOIN public.planos p ON p.id = e.plano_id
  WHERE m.status = 'ativo'
    AND public.material_within_validity(m.empresa_id, m.created_at)
    AND (_lat IS NULL OR _lon IS NULL OR m.latitude IS NULL OR m.longitude IS NULL
      OR public.haversine_km(_lat, _lon, m.latitude, m.longitude) <= _raio_km)
  ORDER BY
    CASE WHEN (p.slug = 'free' OR e.plano_vencimento IS NULL OR e.plano_vencimento > now()) THEN
      CASE p.slug WHEN 'premium' THEN 1 WHEN 'ultra' THEN 2 WHEN 'tx' THEN 3 WHEN 'free' THEN 4 ELSE 5 END
    ELSE 6 END,
    md5(m.id::text || COALESCE(_seed, ''))
  LIMIT _limit;
$$;

-- Compatibilidade com clientes antigos que ainda chamam três argumentos.
CREATE OR REPLACE FUNCTION public.materiais_perto_de_voce(
  _lat double precision DEFAULT NULL, _lon double precision DEFAULT NULL, _limit integer DEFAULT 6
)
RETURNS TABLE (
  id uuid, padrao text, fabricante text, preco numeric, cidade text, estado text,
  latitude double precision, longitude double precision, distancia_km double precision, plano_slug text
)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, public
AS $$
  SELECT m.id, m.padrao, m.fabricante, m.preco, m.cidade, m.estado,
    m.latitude, m.longitude, m.distancia_km, m.plano_slug
  FROM public.materiais_perto_de_voce(_lat, _lon, _limit, 999999::double precision, ''::text) m;
$$;

CREATE OR REPLACE FUNCTION public.material_search_order(
 _order text,_lat double precision DEFAULT NULL,_lng double precision DEFAULT NULL,
 _radius double precision DEFAULT 50,_manufacturer uuid DEFAULT NULL,_pattern uuid DEFAULT NULL,
 _thickness numeric[] DEFAULT NULL,_length numeric DEFAULT 0,_width numeric DEFAULT 0,_rotate boolean DEFAULT false
) RETURNS TABLE(id uuid) LANGUAGE sql STABLE SECURITY INVOKER SET search_path=public,pg_temp AS $$
 WITH candidates AS (
 SELECT m.id,m.preco,m.created_at,
 CASE WHEN _lat BETWEEN -90 AND 90 AND _lng BETWEEN -180 AND 180
  AND m.latitude BETWEEN -90 AND 90 AND m.longitude BETWEEN -180 AND 180 THEN
  12742 * asin(sqrt(least(1.0,greatest(0.0,
    power(sin(radians(m.latitude-_lat)/2),2) + cos(radians(_lat))*cos(radians(m.latitude))*power(sin(radians(m.longitude-_lng)/2),2)
  )))) END AS distance
 FROM public.materiais m
 WHERE m.status='ativo' AND public.material_within_validity(m.empresa_id, m.created_at)
 AND (_manufacturer IS NULL OR m.fabricante_id=_manufacturer)
 AND (_pattern IS NULL OR m.padrao_id=_pattern)
 AND (_thickness IS NULL OR cardinality(_thickness)=0 OR m.espessura_mm=ANY(_thickness))
 AND ((m.comprimento_cm>=greatest(0,_length) AND m.largura_cm>=greatest(0,_width))
  OR (_rotate AND m.comprimento_cm>=greatest(0,_width) AND m.largura_cm>=greatest(0,_length)))
 ) SELECT id FROM candidates
 WHERE _order IN ('preco','distancia') AND (coalesce(_radius,0)<=0 OR distance IS NULL OR distance<=least(_radius,50))
 ORDER BY CASE WHEN _order='preco' THEN preco END ASC NULLS LAST,
 CASE WHEN _order='distancia' THEN distance END ASC NULLS LAST,created_at DESC,id
 LIMIT 120;
$$;

-- Renovação continua manual para Free. Aceita também o status expirado legado.
-- Não renova anúncios que ainda estão vigentes nem reativa estados de moderação.
CREATE OR REPLACE FUNCTION public.renew_material(_material_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  uid uuid := auth.uid();
  mat public.materiais%ROWTYPE;
  st jsonb;
  limite integer;
  atual integer;
  nome_plano text;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '42501'; END IF;

  SELECT m.* INTO mat FROM public.materiais m
  JOIN public.empresas e ON e.id = m.empresa_id
  WHERE m.id = _material_id AND e.owner_id = uid FOR UPDATE OF m;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Anuncio nao encontrado ou sem permissao.' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM public.empresas e WHERE e.id = mat.empresa_id
    AND e.status IN ('bloqueada', 'suspensa')) THEN
    RAISE EXCEPTION 'Empresa suspensa ou bloqueada não pode renovar anúncios.' USING ERRCODE = '42501';
  END IF;
  IF mat.status NOT IN ('ativo', 'expirado')
    OR (mat.status = 'ativo' AND public.material_is_current(mat)) THEN
    RAISE EXCEPTION 'Somente anuncios expirados podem ser renovados.' USING ERRCODE = 'check_violation';
  END IF;

  st := public.get_user_plan_status(uid);
  limite := (st->'plano'->>'max_anuncios')::integer;
  atual := (st->'uso'->>'anuncios')::integer;
  nome_plano := st->'plano'->>'nome';
  IF limite <> -1 AND atual >= limite THEN
    RAISE EXCEPTION 'Limite de anuncios do plano % atingido (%/%).', nome_plano, atual, limite
      USING ERRCODE = 'check_violation';
  END IF;

  UPDATE public.materiais SET status = 'ativo', created_at = now(), updated_at = now()
  WHERE id = _material_id;
  RETURN jsonb_build_object('ok', true, 'uso_anuncios', atual + 1, 'limite', limite);
END;
$$;

-- A rotina antiga, se estiver agendada, também preserva anúncios dos assinantes.
-- Alertas continuam com seu ciclo original; não altera a validade da assinatura.
CREATE OR REPLACE FUNCTION public.expirar_ciclo_30d()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE qa integer; ql integer;
BEGIN
  WITH upd AS (
    UPDATE public.materiais SET status = 'expirado'
    WHERE status = 'ativo' AND NOT public.material_within_validity(empresa_id, created_at)
    RETURNING id
  ) SELECT count(*) INTO qa FROM upd;
  WITH upd AS (
    UPDATE public.alertas SET ativo = false
    WHERE ativo = true AND created_at < now() - interval '30 days'
    RETURNING id
  ) SELECT count(*) INTO ql FROM upd;
  RETURN jsonb_build_object('anuncios_expirados', qa, 'alertas_expirados', ql);
END;
$$;

-- Buscas automáticas e fila usam a mesma validade, preservando o atraso de 30 minutos.
CREATE OR REPLACE FUNCTION public.release_due_match_notifications()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  released_count integer;
BEGIN
  WITH due AS (
    DELETE FROM public.match_notifications_queue q
    WHERE q.deliver_at <= now()
    RETURNING q.*
  ), inserted AS (
    INSERT INTO public.notificacoes(user_id, tipo, titulo, mensagem, material_id, pedido_id)
    SELECT d.user_id, d.tipo, d.titulo, d.mensagem, d.material_id, d.pedido_id
    FROM due d
    JOIN public.materiais m ON m.id = d.material_id
    JOIN public.pedidos_material p ON p.id = d.pedido_id
    WHERE m.status = 'ativo'
      AND public.material_within_validity(m.empresa_id, m.created_at)
      AND p.status = 'ativo'
    RETURNING 1
  )
  SELECT count(*) INTO released_count FROM inserted;

  RETURN released_count;
END;
$$;

CREATE OR REPLACE FUNCTION public.match_materiais_on_pedido()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  mat record;
  dist double precision;
  notification_message text;
  user_is_brilhante boolean := public.is_brilhante_user(NEW.user_id);
BEGIN
  IF NEW.status <> 'ativo' THEN RETURN NEW; END IF;

  FOR mat IN
    SELECT m.*, e.owner_id AS seller_user_id, e.latitude AS emp_lat, e.longitude AS emp_lon
    FROM public.materiais m
    JOIN public.empresas e ON e.id = m.empresa_id
    WHERE m.status = 'ativo'
      AND public.material_within_validity(m.empresa_id, m.created_at)
      AND lower(m.padrao) = lower(NEW.padrao)
      AND m.espessura_mm = NEW.espessura_mm
      AND (NEW.fabricante IS NULL OR m.fabricante IS NULL OR lower(m.fabricante) = lower(NEW.fabricante))
      AND (
        (m.comprimento_cm >= NEW.comprimento_min_cm AND m.largura_cm >= NEW.largura_min_cm)
        OR (
          COALESCE(NEW.medidas_invertiveis, false)
          AND m.comprimento_cm >= NEW.largura_min_cm
          AND m.largura_cm >= NEW.comprimento_min_cm
        )
      )
  LOOP
    IF mat.seller_user_id = NEW.user_id THEN CONTINUE; END IF;

    dist := NULL;
    IF NEW.latitude IS NOT NULL AND NEW.longitude IS NOT NULL
      AND mat.emp_lat IS NOT NULL AND mat.emp_lon IS NOT NULL THEN
      dist := public.haversine_km(NEW.latitude, NEW.longitude, mat.emp_lat, mat.emp_lon);
      IF dist > NEW.raio_km THEN CONTINUE; END IF;
    END IF;

    notification_message := format('%s - %s - %smm - %sx%scm%s',
      COALESCE(mat.fabricante, '-'), mat.padrao, mat.espessura_mm,
      mat.comprimento_cm, mat.largura_cm,
      CASE WHEN dist IS NOT NULL THEN ' - ' || round(dist::numeric, 1) || ' km' ELSE '' END);

    IF user_is_brilhante THEN
      INSERT INTO public.notificacoes(user_id, tipo, titulo, mensagem, material_id, pedido_id)
      VALUES (NEW.user_id, 'match_comprador',
        'Encontramos um material compativel com seu pedido', notification_message, mat.id, NEW.id);
    ELSE
      INSERT INTO public.match_notifications_queue
        (user_id, tipo, titulo, mensagem, material_id, pedido_id, deliver_at)
      VALUES (NEW.user_id, 'match_comprador',
        'Encontramos um material compativel com seu pedido', notification_message,
        mat.id, NEW.id, now() + interval '30 minutes')
      ON CONFLICT (user_id, material_id, pedido_id) DO NOTHING;
    END IF;
  END LOOP;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.match_pedidos_on_material()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  ped record;
  seller_user_id uuid;
  dist double precision;
  emp_lat double precision;
  emp_lon double precision;
  notification_message text;
BEGIN
  IF NOT public.material_is_current(NEW) THEN
    RETURN NEW;
  END IF;
  -- Aprovação/reativação e renovação real podem gerar matches. Edições de um
  -- anúncio que já estava vigente (incluindo assinantes antigos) não reenviam.
  IF TG_OP = 'UPDATE' AND OLD.status = 'ativo' AND NOT (
    NOT public.material_within_validity(OLD.empresa_id, OLD.created_at)
    AND NEW.created_at > OLD.created_at
  ) THEN
    RETURN NEW;
  END IF;

  SELECT owner_id, latitude, longitude
    INTO seller_user_id, emp_lat, emp_lon
  FROM public.empresas
  WHERE id = NEW.empresa_id;

  FOR ped IN
    SELECT *
    FROM public.pedidos_material
    WHERE status = 'ativo'
      AND lower(padrao) = lower(NEW.padrao)
      AND espessura_mm = NEW.espessura_mm
      AND (fabricante IS NULL OR NEW.fabricante IS NULL OR lower(fabricante) = lower(NEW.fabricante))
      AND (
        (NEW.comprimento_cm >= comprimento_min_cm AND NEW.largura_cm >= largura_min_cm)
        OR (
          COALESCE(medidas_invertiveis, false)
          AND NEW.comprimento_cm >= largura_min_cm
          AND NEW.largura_cm >= comprimento_min_cm
        )
      )
  LOOP
    IF seller_user_id IS NOT NULL AND ped.user_id = seller_user_id THEN CONTINUE; END IF;

    dist := NULL;
    IF ped.latitude IS NOT NULL AND ped.longitude IS NOT NULL
      AND emp_lat IS NOT NULL AND emp_lon IS NOT NULL THEN
      dist := public.haversine_km(ped.latitude, ped.longitude, emp_lat, emp_lon);
      IF dist > ped.raio_km THEN CONTINUE; END IF;
    END IF;

    notification_message := format('%s - %s - %smm - %sx%scm%s',
      COALESCE(NEW.fabricante, '-'), NEW.padrao, NEW.espessura_mm,
      NEW.comprimento_cm, NEW.largura_cm,
      CASE WHEN dist IS NOT NULL THEN ' - ' || round(dist::numeric, 1) || ' km' ELSE '' END);

    IF public.is_brilhante_user(ped.user_id) THEN
      INSERT INTO public.notificacoes(user_id, tipo, titulo, mensagem, material_id, pedido_id)
      VALUES (ped.user_id, 'match_comprador',
        'Encontramos um material compativel com seu pedido', notification_message, NEW.id, ped.id);
    ELSE
      INSERT INTO public.match_notifications_queue
        (user_id, tipo, titulo, mensagem, material_id, pedido_id, deliver_at)
      VALUES (ped.user_id, 'match_comprador',
        'Encontramos um material compativel com seu pedido', notification_message,
        NEW.id, ped.id, now() + interval '30 minutes')
      ON CONFLICT (user_id, material_id, pedido_id) DO NOTHING;
    END IF;
  END LOOP;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.renew_material(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.renew_material(uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.materiais_perto_de_voce(double precision,double precision,integer,double precision,text),
  public.materiais_perto_de_voce(double precision,double precision,integer),
  public.material_search_order(text,double precision,double precision,double precision,uuid,uuid,numeric[],numeric,numeric,boolean)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.materiais_perto_de_voce(double precision,double precision,integer,double precision,text),
  public.materiais_perto_de_voce(double precision,double precision,integer),
  public.material_search_order(text,double precision,double precision,double precision,uuid,uuid,numeric[],numeric,numeric,boolean)
  TO anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.expirar_ciclo_30d(), public.release_due_match_notifications(),
  public.match_materiais_on_pedido(), public.match_pedidos_on_material() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expirar_ciclo_30d(), public.release_due_match_notifications(),
  public.match_materiais_on_pedido(), public.match_pedidos_on_material() TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
