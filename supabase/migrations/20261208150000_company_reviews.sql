-- Avaliações de atendimento, sem afirmar compra verificada.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
-- O histórico é importado só na primeira instalação, nunca em reaplicações.
SELECT set_config('sos.company_reviews_backfill', (to_regclass('public.company_review_contacts') IS NULL)::text, true);
DO $$ BEGIN
 IF to_regprocedure('public.material_is_current(public.materiais)') IS NULL THEN
  RAISE EXCEPTION 'Execute primeiro 20261208120000_subscriber_material_validity.sql (validade dos anúncios).';
 END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.company_review_contacts (
 company_id uuid NOT NULL REFERENCES public.empresas(id) ON DELETE CASCADE,
 reviewer_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 contacted_at timestamptz NOT NULL DEFAULT now(), dismissed_at timestamptz,
 PRIMARY KEY(company_id,reviewer_id)
);
CREATE INDEX IF NOT EXISTS company_review_contacts_reviewer ON public.company_review_contacts(reviewer_id,contacted_at DESC);
CREATE TABLE IF NOT EXISTS public.company_reviews (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 company_id uuid NOT NULL REFERENCES public.empresas(id) ON DELETE CASCADE,
 reviewer_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 stars integer NOT NULL CHECK(stars BETWEEN 1 AND 5),
 comment text NOT NULL DEFAULT '' CHECK(length(comment)<=1000),
 seller_reply text NOT NULL DEFAULT '' CHECK(length(seller_reply)<=1000),
 hidden boolean NOT NULL DEFAULT false, hidden_reason text, revision integer NOT NULL DEFAULT 1,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 reply_updated_at timestamptz,
 UNIQUE(company_id,reviewer_id)
);
CREATE INDEX IF NOT EXISTS company_reviews_public ON public.company_reviews(company_id,created_at DESC,id) WHERE NOT hidden;
CREATE TABLE IF NOT EXISTS public.company_review_reports (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 review_id uuid NOT NULL REFERENCES public.company_reviews(id) ON DELETE CASCADE,
 reporter_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 1 AND 1000), review_revision integer NOT NULL,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN('pending','kept','hidden')),
 decision_note text, decided_by uuid REFERENCES auth.users(id) ON DELETE SET NULL, decided_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(review_id,reporter_id)
);
CREATE INDEX IF NOT EXISTS company_review_reports_pending ON public.company_review_reports(status,created_at DESC,id);
CREATE TABLE IF NOT EXISTS public.company_review_moderation_log (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 report_id uuid REFERENCES public.company_review_reports(id) ON DELETE SET NULL,
 review_id uuid REFERENCES public.company_reviews(id) ON DELETE SET NULL,
 actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
 hidden boolean NOT NULL, note text NOT NULL CHECK(length(btrim(note)) BETWEEN 10 AND 1000),
 created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.company_review_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_review_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_review_moderation_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.company_review_contacts,public.company_reviews,public.company_review_reports,public.company_review_moderation_log FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.company_review_contacts,public.company_reviews,public.company_review_reports,public.company_review_moderation_log TO service_role;

CREATE OR REPLACE FUNCTION public.company_review_customer(_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT _user IS NOT NULL AND EXISTS(SELECT 1 FROM public.empresas WHERE owner_id=_user AND onboarded AND status='ativa')
 AND NOT EXISTS(SELECT 1 FROM public.user_roles WHERE user_id=_user AND role::text IN('admin','moderator','vendedor','store_partner'))
$$;

CREATE OR REPLACE FUNCTION public.capture_company_review_contact() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE cid uuid;
BEGIN
 IF NEW.viewer_id IS NULL OR NEW.viewer_id IS DISTINCT FROM auth.uid() OR NOT public.company_review_customer(NEW.viewer_id) THEN RETURN NEW; END IF;
 SELECT m.empresa_id INTO cid FROM public.materiais m JOIN public.empresas e ON e.id=m.empresa_id
 WHERE m.id=NEW.material_id AND e.owner_id<>NEW.viewer_id AND e.status='ativa' AND public.material_is_current(m);
 IF cid IS NOT NULL THEN
  INSERT INTO public.company_review_contacts(company_id,reviewer_id,contacted_at) VALUES(cid,NEW.viewer_id,now())
  ON CONFLICT(company_id,reviewer_id) DO NOTHING;
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS capture_company_review_contact ON public.material_contatos;
CREATE TRIGGER capture_company_review_contact AFTER INSERT ON public.material_contatos FOR EACH ROW EXECUTE FUNCTION public.capture_company_review_contact();

-- Mantém a evidência ao excluir um anúncio e aproveita contatos já registrados.
-- Não dispara notificações e não preenche notas fictícias.
INSERT INTO public.company_review_contacts(company_id,reviewer_id,contacted_at)
 SELECT m.empresa_id,c.viewer_id,min(c.created_at)
 FROM public.material_contatos c JOIN public.materiais m ON m.id=c.material_id JOIN public.empresas e ON e.id=m.empresa_id
 WHERE current_setting('sos.company_reviews_backfill',true)='true'
  AND public.company_review_customer(c.viewer_id) AND e.owner_id<>c.viewer_id AND e.status='ativa'
 GROUP BY m.empresa_id,c.viewer_id ON CONFLICT(company_id,reviewer_id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.guard_company_review_average() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE expected numeric;
BEGIN
 IF TG_OP='UPDATE' AND NEW.avaliacao IS NOT DISTINCT FROM OLD.avaliacao THEN RETURN NEW; END IF;
 SELECT coalesce(round(avg(stars)::numeric,2),0) INTO expected FROM public.company_reviews WHERE company_id=NEW.id AND NOT hidden;
 IF coalesce(NEW.avaliacao,0)<>expected THEN RAISE EXCEPTION 'A nota é calculada pelas avaliações dos clientes.' USING ERRCODE='42501'; END IF;
 NEW.avaliacao:=expected;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS guard_company_review_average ON public.empresas;
CREATE TRIGGER guard_company_review_average BEFORE INSERT OR UPDATE OF avaliacao ON public.empresas FOR EACH ROW EXECUTE FUNCTION public.guard_company_review_average();

CREATE OR REPLACE FUNCTION public.refresh_company_review_average() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE cid uuid;
BEGIN
 cid:=CASE WHEN TG_OP='DELETE' THEN OLD.company_id ELSE NEW.company_id END;
 -- A RPC também trava a empresa antes de gravar. Esta trava cobre exclusões pelo Auth.
 PERFORM 1 FROM public.empresas WHERE id=cid FOR UPDATE;
 UPDATE public.empresas SET avaliacao=(SELECT coalesce(round(avg(stars)::numeric,2),0) FROM public.company_reviews WHERE company_id=cid AND NOT hidden) WHERE id=cid;
 RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS refresh_company_review_average ON public.company_reviews;
CREATE TRIGGER refresh_company_review_average AFTER INSERT OR DELETE OR UPDATE OF stars,hidden ON public.company_reviews FOR EACH ROW EXECUTE FUNCTION public.refresh_company_review_average();

-- Mudanças de conteúdo permitem uma nova denúncia após uma decisão anterior.
CREATE OR REPLACE FUNCTION public.version_company_review() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 NEW.revision:=OLD.revision + CASE WHEN NEW.stars IS DISTINCT FROM OLD.stars OR NEW.comment IS DISTINCT FROM OLD.comment OR NEW.seller_reply IS DISTINCT FROM OLD.seller_reply THEN 1 ELSE 0 END;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS version_company_review ON public.company_reviews;
CREATE TRIGGER version_company_review BEFORE UPDATE ON public.company_reviews FOR EACH ROW EXECUTE FUNCTION public.version_company_review();

-- Não retorna identificadores de usuários, contato pessoal ou motivo privado da moderação.
CREATE OR REPLACE FUNCTION public.company_review_json(_r public.company_reviews) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('id',_r.id,'stars',_r.stars,'comment',_r.comment,
 'author_name',coalesce((SELECT nullif(btrim(nome_empresa),'') FROM public.empresas WHERE owner_id=_r.reviewer_id),'Cliente'),
 'created_at',_r.created_at,'updated_at',_r.updated_at,'seller_reply',_r.seller_reply,'reply_updated_at',_r.reply_updated_at,
 'hidden',_r.hidden,
 'can_reply',NOT _r.hidden AND EXISTS(SELECT 1 FROM public.empresas WHERE id=_r.company_id AND owner_id=auth.uid() AND status='ativa'),
 'can_report',NOT _r.hidden AND auth.uid() IS NOT NULL AND auth.uid()<>_r.reviewer_id
  AND (public.company_review_customer(auth.uid()) OR EXISTS(SELECT 1 FROM public.empresas WHERE id=_r.company_id AND owner_id=auth.uid()))
  AND NOT EXISTS(SELECT 1 FROM public.company_review_reports WHERE review_id=_r.id AND reporter_id=auth.uid() AND (status='pending' OR review_revision=_r.revision)))
$$;

CREATE OR REPLACE FUNCTION public.company_review_snapshot(_company uuid,_offset integer DEFAULT 0) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE owner uuid; mine public.company_reviews; total bigint; average numeric; allowed boolean;
BEGIN
 IF _offset IS NULL OR _offset<0 OR _offset>100000 THEN RAISE EXCEPTION 'Página inválida.' USING ERRCODE='22023'; END IF;
 SELECT owner_id INTO owner FROM public.empresas WHERE id=_company AND (status='ativa' OR owner_id=auth.uid() OR public.has_role(auth.uid(),'admin'));
 IF NOT FOUND THEN RAISE EXCEPTION 'Empresa indisponível.' USING ERRCODE='42501'; END IF;
 SELECT * INTO mine FROM public.company_reviews WHERE company_id=_company AND reviewer_id=auth.uid();
 SELECT count(*),round(avg(stars)::numeric,1) INTO total,average FROM public.company_reviews WHERE company_id=_company AND NOT hidden;
 allowed:=public.company_review_customer(auth.uid()) AND owner<>auth.uid() AND NOT coalesce(mine.hidden,false)
  AND (mine.id IS NOT NULL OR EXISTS(SELECT 1 FROM public.company_review_contacts WHERE company_id=_company AND reviewer_id=auth.uid()));
 RETURN jsonb_build_object('company_id',_company,'average',average,'count',total,'is_owner',coalesce(owner=auth.uid(),false),'can_review',coalesce(allowed,false),
 'own_review',CASE WHEN mine.id IS NULL THEN NULL ELSE public.company_review_json(mine)||jsonb_build_object('hidden_reason',mine.hidden_reason) END,
 'reviews',coalesce((SELECT jsonb_agg(public.company_review_json(r::public.company_reviews) ORDER BY r.created_at DESC,r.id) FROM
  (SELECT * FROM public.company_reviews WHERE company_id=_company AND NOT hidden ORDER BY created_at DESC,id LIMIT 20 OFFSET _offset) r),'[]'::jsonb),
 'has_more',total>_offset+20);
END $$;

CREATE OR REPLACE FUNCTION public.submit_company_review(_company uuid,_stars integer,_comment text DEFAULT '') RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE uid uuid:=auth.uid(); owner uuid; rid uuid; blocked boolean;
BEGIN
 IF NOT public.company_review_customer(uid) THEN RAISE EXCEPTION 'Finalize seu cadastro e mantenha sua empresa ativa para avaliar.' USING ERRCODE='42501'; END IF;
 IF _stars IS NULL OR _stars NOT BETWEEN 1 AND 5 OR length(coalesce(_comment,''))>1000 THEN RAISE EXCEPTION 'Escolha de 1 a 5 estrelas e um comentário de até 1000 caracteres.' USING ERRCODE='22023'; END IF;
 SELECT owner_id INTO owner FROM public.empresas WHERE id=_company AND status='ativa' FOR UPDATE;
 IF NOT FOUND OR owner=uid THEN RAISE EXCEPTION 'Não é possível avaliar esta empresa.' USING ERRCODE='42501'; END IF;
 SELECT id,hidden INTO rid,blocked FROM public.company_reviews WHERE company_id=_company AND reviewer_id=uid FOR UPDATE;
 IF coalesce(blocked,false) THEN RAISE EXCEPTION 'Esta avaliação foi ocultada pela administração e não pode ser republicada.' USING ERRCODE='42501'; END IF;
 IF rid IS NULL AND NOT EXISTS(SELECT 1 FROM public.company_review_contacts WHERE company_id=_company AND reviewer_id=uid) THEN
  RAISE EXCEPTION 'É necessário ter um contato registrado com esta empresa.' USING ERRCODE='42501';
 END IF;
 INSERT INTO public.company_reviews(company_id,reviewer_id,stars,comment) VALUES(_company,uid,_stars,btrim(coalesce(_comment,'')))
 ON CONFLICT(company_id,reviewer_id) DO UPDATE SET stars=excluded.stars,comment=excluded.comment,updated_at=now()
 RETURNING id INTO rid;
 RETURN rid;
END $$;

CREATE OR REPLACE FUNCTION public.reply_company_review(_review uuid,_reply text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE cid uuid;
BEGIN
 IF auth.uid() IS NULL OR length(btrim(coalesce(_reply,''))) NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION 'Escreva uma resposta de até 1000 caracteres.' USING ERRCODE='22023'; END IF;
 SELECT company_id INTO cid FROM public.company_reviews WHERE id=_review;
 PERFORM 1 FROM public.empresas WHERE id=cid AND owner_id=auth.uid() AND status='ativa' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Somente a empresa avaliada pode responder.' USING ERRCODE='42501'; END IF;
 UPDATE public.company_reviews SET seller_reply=btrim(_reply),reply_updated_at=now() WHERE id=_review AND NOT hidden;
 IF NOT FOUND THEN RAISE EXCEPTION 'Avaliação indisponível.' USING ERRCODE='42501'; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.report_company_review(_review uuid,_reason text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE r public.company_reviews; rid uuid;
BEGIN
 IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Faça login para denunciar.' USING ERRCODE='42501'; END IF;
 IF length(btrim(coalesce(_reason,''))) NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION 'Informe o motivo da denúncia, com até 1000 caracteres.' USING ERRCODE='22023'; END IF;
 SELECT * INTO r FROM public.company_reviews WHERE id=_review AND NOT hidden;
 IF NOT FOUND OR r.reviewer_id=auth.uid() OR NOT (public.company_review_customer(auth.uid()) OR EXISTS(SELECT 1 FROM public.empresas WHERE id=r.company_id AND owner_id=auth.uid()))
  OR NOT EXISTS(SELECT 1 FROM public.empresas WHERE id=r.company_id AND (status='ativa' OR owner_id=auth.uid())) THEN
  RAISE EXCEPTION 'Não é possível denunciar esta avaliação.' USING ERRCODE='42501';
 END IF;
 INSERT INTO public.company_review_reports(review_id,reporter_id,reason,review_revision) VALUES(_review,auth.uid(),btrim(_reason),r.revision)
 ON CONFLICT(review_id,reporter_id) DO UPDATE SET reason=excluded.reason,review_revision=excluded.review_revision,
  status='pending',decision_note=NULL,decided_by=NULL,decided_at=NULL,created_at=now()
 WHERE public.company_review_reports.status<>'pending' AND public.company_review_reports.review_revision<>excluded.review_revision
 RETURNING id INTO rid;
 IF rid IS NULL THEN RAISE EXCEPTION 'Você já denunciou esta avaliação.' USING ERRCODE='23505'; END IF;
 RETURN rid;
END $$;

CREATE OR REPLACE FUNCTION public.pending_company_reviews() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT public.company_review_customer(auth.uid()) THEN RETURN '[]'::jsonb; END IF;
 RETURN coalesce((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.contacted_at DESC,c.company_id) FROM (
  SELECT e.id AS company_id,coalesce(nullif(btrim(e.nome_empresa),''),'Empresa') AS company_name,c.contacted_at
  FROM public.company_review_contacts c JOIN public.empresas e ON e.id=c.company_id
  WHERE c.reviewer_id=auth.uid() AND c.dismissed_at IS NULL AND e.owner_id<>auth.uid() AND e.status='ativa'
   AND NOT EXISTS(SELECT 1 FROM public.company_reviews WHERE company_id=c.company_id AND reviewer_id=auth.uid())
  ORDER BY c.contacted_at DESC,c.company_id LIMIT 3
 ) c),'[]'::jsonb);
END $$;
CREATE OR REPLACE FUNCTION public.dismiss_company_review(_company uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Faça login.' USING ERRCODE='42501'; END IF;
 UPDATE public.company_review_contacts SET dismissed_at=now() WHERE company_id=_company AND reviewer_id=auth.uid();
END $$;

CREATE OR REPLACE FUNCTION public.admin_company_review_reports(_status text DEFAULT 'pending',_offset integer DEFAULT 0) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE total bigint; result jsonb;
BEGIN
 IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(),'admin') THEN RAISE EXCEPTION 'Acesso negado.' USING ERRCODE='42501'; END IF;
 IF _status IS NULL OR _status NOT IN('pending','kept','hidden','all') OR _offset IS NULL OR _offset<0 OR _offset>100000 THEN RAISE EXCEPTION 'Filtro inválido.' USING ERRCODE='22023'; END IF;
 SELECT count(*) INTO total FROM public.company_review_reports WHERE _status='all' OR status=_status;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',d.id,'review_id',r.id,'reason',d.reason,'status',d.status,'created_at',d.created_at,'decision_note',d.decision_note,
  'company_id',e.id,'company_name',e.nome_empresa,'author_name',coalesce(a.nome_empresa,'Cliente'),'reporter_name',coalesce(p.nome_empresa,'Cliente'),
  'stars',r.stars,'comment',r.comment,'seller_reply',r.seller_reply,'review_hidden',r.hidden) ORDER BY d.created_at DESC,d.id),'[]'::jsonb) INTO result
 FROM (SELECT * FROM public.company_review_reports WHERE _status='all' OR status=_status ORDER BY created_at DESC,id LIMIT 20 OFFSET _offset) d
 JOIN public.company_reviews r ON r.id=d.review_id JOIN public.empresas e ON e.id=r.company_id
 LEFT JOIN public.empresas a ON a.owner_id=r.reviewer_id LEFT JOIN public.empresas p ON p.owner_id=d.reporter_id;
 RETURN jsonb_build_object('items',result,'has_more',total>_offset+20);
END $$;

CREATE OR REPLACE FUNCTION public.moderate_company_review(_report uuid,_hide boolean,_note text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE rid uuid; cid uuid;
BEGIN
 IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(),'admin') THEN RAISE EXCEPTION 'Acesso negado.' USING ERRCODE='42501'; END IF;
 IF _hide IS NULL OR length(btrim(coalesce(_note,''))) NOT BETWEEN 10 AND 1000 THEN RAISE EXCEPTION 'Explique a decisão em 10 a 1000 caracteres.' USING ERRCODE='22023'; END IF;
 SELECT d.review_id,r.company_id INTO rid,cid FROM public.company_review_reports d JOIN public.company_reviews r ON r.id=d.review_id WHERE d.id=_report;
 IF NOT FOUND THEN RAISE EXCEPTION 'Denúncia não encontrada.' USING ERRCODE='22023'; END IF;
 PERFORM 1 FROM public.empresas WHERE id=cid FOR UPDATE;
 UPDATE public.company_reviews SET hidden=_hide,hidden_reason=CASE WHEN _hide THEN btrim(_note) ELSE NULL END WHERE id=rid;
 UPDATE public.company_review_reports SET review_revision=(SELECT revision FROM public.company_reviews WHERE id=rid),status=CASE WHEN _hide THEN 'hidden' ELSE 'kept' END,decision_note=btrim(_note),decided_by=auth.uid(),decided_at=now()
  WHERE review_id=rid AND (status='pending' OR id=_report);
 INSERT INTO public.company_review_moderation_log(report_id,review_id,actor_id,hidden,note) VALUES(_report,rid,auth.uid(),_hide,btrim(_note));
END $$;

REVOKE ALL ON FUNCTION public.company_review_customer(uuid),public.capture_company_review_contact(),public.guard_company_review_average(),public.refresh_company_review_average(),public.company_review_json(public.company_reviews),public.version_company_review() FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.company_review_snapshot(uuid,integer),public.submit_company_review(uuid,integer,text),public.reply_company_review(uuid,text),public.report_company_review(uuid,text),public.pending_company_reviews(),public.dismiss_company_review(uuid),public.admin_company_review_reports(text,integer),public.moderate_company_review(uuid,boolean,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.company_review_snapshot(uuid,integer) TO anon,authenticated;
GRANT EXECUTE ON FUNCTION public.submit_company_review(uuid,integer,text),public.reply_company_review(uuid,text),public.report_company_review(uuid,text),public.pending_company_reviews(),public.dismiss_company_review(uuid),public.admin_company_review_reports(text,integer),public.moderate_company_review(uuid,boolean,text) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
