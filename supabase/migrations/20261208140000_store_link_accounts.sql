-- Um acesso de consulta por link existente de Vendedores Parceiros.
-- Não altera códigos, atribuições, publicidade nem acessos do portal anterior.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE TABLE IF NOT EXISTS public.store_link_accounts (
  partner_id uuid PRIMARY KEY REFERENCES public.vendedores_parceiros(id),
  user_id uuid NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  login text NOT NULL UNIQUE CHECK (login = lower(btrim(login)) AND length(login) BETWEEN 3 AND 254),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.store_link_accounts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.store_link_accounts FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.store_link_accounts TO service_role;

-- A lista nasce dos parceiros, inclusive os que ainda não têm login.
-- Não calcula todos os relatórios ao abrir a lista.
CREATE OR REPLACE FUNCTION public.store_link_admin_list() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Acesso negado.' USING ERRCODE = '42501';
  END IF;
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object(
    'partner_id',p.id, 'name',p.nome, 'code',p.codigo, 'partner_active',p.ativo,
    'account',CASE WHEN a.user_id IS NULL THEN NULL ELSE jsonb_build_object(
      'login',a.login,'active',a.active,'created_at',a.created_at) END
  ) ORDER BY p.nome,p.codigo,p.id)
  FROM public.vendedores_parceiros p LEFT JOIN public.store_link_accounts a ON a.partner_id=p.id), '[]'::jsonb);
END $$;

CREATE OR REPLACE FUNCTION public.store_link_report(_partner uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  uid uuid := auth.uid();
  pid uuid;
  access public.store_link_accounts%ROWTYPE;
  today_sp date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  result jsonb;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Faça login para consultar seu link.' USING ERRCODE = '42501'; END IF;
  IF public.has_role(uid,'admin') THEN
    pid := _partner;
    IF pid IS NULL THEN RAISE EXCEPTION 'Escolha o link que deseja consultar.' USING ERRCODE = '22023'; END IF;
  ELSE
    IF NOT public.has_role(uid,'store_partner') THEN RAISE EXCEPTION 'Acesso negado.' USING ERRCODE = '42501'; END IF;
    SELECT * INTO access FROM public.store_link_accounts WHERE user_id=uid;
    IF NOT FOUND THEN
      -- Somente contas legadas sem vínculo novo podem usar a tela anterior.
      IF _partner IS NOT NULL THEN RAISE EXCEPTION 'Acesso negado.' USING ERRCODE = '42501'; END IF;
      RETURN NULL;
    END IF;
    IF NOT access.active THEN RAISE EXCEPTION 'Acesso pausado. Entre em contato com o administrador.' USING ERRCODE = '42501'; END IF;
    IF _partner IS NOT NULL AND _partner<>access.partner_id THEN RAISE EXCEPTION 'Acesso negado.' USING ERRCODE = '42501'; END IF;
    pid := access.partner_id;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.vendedores_parceiros WHERE id=pid) THEN
    RAISE EXCEPTION 'Link não encontrado.' USING ERRCODE = '22023';
  END IF;

  -- Mesmas fontes do resumo administrativo de Vendedores Parceiros.
  -- Apenas totais: não entrega nomes, e-mails, telefones nem comissões dos indicados.
  WITH installs AS (
    SELECT plataforma,(created_at AT TIME ZONE 'America/Sao_Paulo')::date AS day
    FROM public.vendedor_instalacoes WHERE vendedor_id=pid
  ), registrations AS (
    SELECT i.empresa_id,(i.created_at AT TIME ZONE 'America/Sao_Paulo')::date AS day,
      (i.primeira_conversao_em AT TIME ZONE 'America/Sao_Paulo')::date AS converted_day,
      coalesce(e.onboarded,false) AS completed
    FROM public.indicacoes i LEFT JOIN public.empresas e ON e.id=i.empresa_id WHERE i.vendedor_id=pid
  ), daily_installs AS (
    SELECT day,count(*) AS total FROM installs WHERE day BETWEEN today_sp-29 AND today_sp GROUP BY day
  ), daily_registrations AS (
    SELECT day,count(*) AS total FROM registrations WHERE day BETWEEN today_sp-29 AND today_sp GROUP BY day
  ), daily_subscribers AS (
    SELECT converted_day AS day,count(*) AS total FROM registrations
    WHERE converted_day BETWEEN today_sp-29 AND today_sp GROUP BY converted_day
  )
  SELECT jsonb_build_object('partner_id',p.id,'name',p.nome,'code',p.codigo,'partner_active',p.ativo,
    'login',a.login,'metrics',jsonb_build_object(
      'downloads',(SELECT count(*) FROM installs),
      'downloads_android',(SELECT count(*) FROM installs WHERE plataforma='android'),
      'downloads_ios',(SELECT count(*) FROM installs WHERE plataforma='ios'),
      'registrations',(SELECT count(*) FROM registrations),
      'completed',(SELECT count(*) FROM registrations WHERE completed),
      'subscribers',(SELECT count(*) FROM registrations WHERE converted_day IS NOT NULL),
      'daily',(SELECT jsonb_agg(jsonb_build_object('date',d.day,'downloads',coalesce(i.total,0),
        'registrations',coalesce(r.total,0),'subscribers',coalesce(c.total,0)) ORDER BY d.day)
        FROM (SELECT today_sp-n AS day FROM generate_series(0,29) n) d
        LEFT JOIN daily_installs i USING(day) LEFT JOIN daily_registrations r USING(day) LEFT JOIN daily_subscribers c USING(day))
    )) INTO result
  FROM public.vendedores_parceiros p LEFT JOIN public.store_link_accounts a ON a.partner_id=p.id WHERE p.id=pid;
  RETURN result;
END $$;

-- Chamada exclusivamente pela Edge Function, após criar um NOVO login no Auth.
CREATE OR REPLACE FUNCTION public.store_link_provision(_partner uuid,_user uuid,_login text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE login_name text := lower(btrim(_login));
BEGIN
  IF _partner IS NULL OR _user IS NULL OR login_name IS NULL OR length(login_name) NOT BETWEEN 3 AND 254
    OR login_name !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN
    RAISE EXCEPTION 'Confira o link e o e-mail de acesso.' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.vendedores_parceiros WHERE id=_partner FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Link não encontrado.' USING ERRCODE = '22023'; END IF;
  IF EXISTS(SELECT 1 FROM public.store_link_accounts WHERE partner_id=_partner) THEN
    RAISE EXCEPTION 'Este link já possui um acesso. Use redefinir senha.' USING ERRCODE = '23505';
  END IF;
  PERFORM 1 FROM auth.users WHERE id=_user AND lower(email)=login_name
    AND raw_app_meta_data->>'store_link_provisioning'='true' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Use um novo login exclusivo para este link.' USING ERRCODE = '42501'; END IF;
  IF EXISTS(SELECT 1 FROM public.user_roles WHERE user_id=_user AND role::text<>'user')
    OR EXISTS(SELECT 1 FROM public.store_link_accounts WHERE user_id=_user)
    OR EXISTS(SELECT 1 FROM public.banner_empresas WHERE user_id=_user)
    OR EXISTS(SELECT 1 FROM public.vendedores_parceiros WHERE user_id=_user)
    OR EXISTS(SELECT 1 FROM public.empresas e WHERE e.owner_id=_user AND
      (coalesce(e.onboarded,false) OR EXISTS(SELECT 1 FROM public.materiais m WHERE m.empresa_id=e.id))) THEN
    RAISE EXCEPTION 'Esta conta já está em uso. Crie outro e-mail de acesso.' USING ERRCODE = '42501';
  END IF;
  DELETE FROM public.empresas WHERE owner_id=_user AND NOT coalesce(onboarded,false);
  DELETE FROM public.user_roles WHERE user_id=_user AND role='user';
  INSERT INTO public.user_roles(user_id,role) VALUES(_user,'store_partner');
  INSERT INTO public.store_link_accounts(partner_id,user_id,login) VALUES(_partner,_user,login_name);
  RETURN _partner;
END $$;

-- Nunca usa o user_id do vendedor, nem altera contas do portal de publicidade.
CREATE OR REPLACE FUNCTION public.store_link_account_target(_partner uuid,_actor uuid) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE target uuid;
BEGIN
  IF _actor IS NULL OR NOT public.has_role(_actor,'admin') THEN
    RAISE EXCEPTION 'Acesso negado.' USING ERRCODE = '42501';
  END IF;
  SELECT user_id INTO target FROM public.store_link_accounts WHERE partner_id=_partner;
  IF target IS NULL THEN RAISE EXCEPTION 'Este link ainda não possui login.' USING ERRCODE = '22023'; END IF;
  IF target=_actor OR NOT public.has_role(target,'store_partner')
    OR EXISTS(SELECT 1 FROM public.user_roles WHERE user_id=target AND role::text NOT IN ('user','store_partner'))
    OR EXISTS(SELECT 1 FROM public.empresas WHERE owner_id=target)
    OR EXISTS(SELECT 1 FROM public.banner_empresas WHERE user_id=target)
    OR EXISTS(SELECT 1 FROM public.vendedores_parceiros WHERE user_id=target) THEN
    RAISE EXCEPTION 'Conta protegida. Use um acesso exclusivo de consulta.' USING ERRCODE = '42501';
  END IF;
  RETURN target;
END $$;

CREATE OR REPLACE FUNCTION public.store_link_set_active(_partner uuid,_active boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(),'admin') THEN
    RAISE EXCEPTION 'Acesso negado.' USING ERRCODE = '42501';
  END IF;
  IF _active IS NULL THEN RAISE EXCEPTION 'Informe a situação do acesso.' USING ERRCODE = '22023'; END IF;
  UPDATE public.store_link_accounts SET active=_active WHERE partner_id=_partner;
  IF NOT FOUND THEN RAISE EXCEPTION 'Este link ainda não possui login.' USING ERRCODE = '22023'; END IF;
END $$;

REVOKE ALL ON FUNCTION public.store_link_admin_list(), public.store_link_report(uuid),
  public.store_link_set_active(uuid,boolean), public.store_link_provision(uuid,uuid,text),
  public.store_link_account_target(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.store_link_admin_list(), public.store_link_report(uuid),
  public.store_link_set_active(uuid,boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.store_link_provision(uuid,uuid,text),
  public.store_link_account_target(uuid,uuid) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
