import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {PGlite} from '@electric-sql/pglite';

const migration = name => readFileSync(new URL(`../supabase/migrations/${name}`, import.meta.url), 'utf8');
const reviewMigration = '20261208150000_company_reviews.sql';
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

test('company reputation is based on verified contacts and protected database averages', async t => {
  const db = new PGlite();
  const seller = uuid(1), otherSeller = uuid(2), buyer = uuid(3), buyerB = uuid(4);
  const noContact = uuid(5), incomplete = uuid(6), suspended = uuid(7);
  const admin = uuid(8), vendor = uuid(9), store = uuid(10), legacyBuyer = uuid(11);
  const company = uuid(101), otherCompany = uuid(102);
  const material = uuid(201), otherMaterial = uuid(202), deletedMaterial = uuid(203);
  const call = async (sql, args = []) => (await db.query(sql, args)).rows[0]?.value;
  const snapshot = (target = company, offset = 0) => call('SELECT company_review_snapshot($1,$2) AS value', [target,offset]);
  const submit = (stars = 5, comment = '', target = company) => call('SELECT submit_company_review($1,$2,$3) AS value', [target,stars,comment]);
  const report = (review, reason = 'Comentário ofensivo e sem relação com o atendimento.') =>
    call('SELECT report_company_review($1,$2) AS value', [review,reason]);

  async function root() {
    await db.exec('RESET ROLE');
    await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
  }
  async function who(user, role = 'authenticated') {
    assert.ok(['authenticated', 'anon', 'service_role'].includes(role));
    await db.exec('RESET ROLE');
    await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [user || '']);
    await db.exec(`SET ROLE ${role}`);
  }
  async function denied(sql, args = []) {
    await rejected(sql, args, ['42501']);
  }
  async function invalid(sql, args = []) {
    await rejected(sql, args, ['22023', '23514', '23505', 'P0001']);
  }
  async function rejected(sql, args, codes) {
    await db.exec('SAVEPOINT expected_rejection');
    try { await assert.rejects(db.query(sql, args), error => codes.includes(error.code)); }
    finally {
      await db.exec('ROLLBACK TO SAVEPOINT expected_rejection');
      await db.exec('RELEASE SAVEPOINT expected_rejection');
    }
  }
  async function scenario(name, run) {
    await t.test(name, async () => {
      await root();
      await db.exec('BEGIN');
      try { await run(); }
      finally {
        await db.exec('ROLLBACK');
        await root();
      }
    });
  }
  async function addUser(number, {status = 'ativa', onboarded = true, role} = {}) {
    const user = uuid(number);
    await root();
    await db.query('INSERT INTO auth.users(id,email) VALUES ($1,$2)', [user, `person-${number}@example.invalid`]);
    await db.query(`UPDATE empresas SET id=$1,nome_empresa=$2,responsavel=$3,status=$4,onboarded=$5
      WHERE owner_id=$6`, [uuid(number + 100), `Empresa ${number}`, `Pessoa ${number}`, status, onboarded, user]);
    if (role) await db.query('INSERT INTO user_roles(user_id,role) VALUES($1,$2)', [user, role]);
    return user;
  }

  try {
    await db.exec(`
      CREATE ROLE authenticated NOLOGIN; CREATE ROLE anon NOLOGIN;
      CREATE ROLE service_role NOLOGIN BYPASSRLS;
      CREATE SCHEMA auth; CREATE SCHEMA storage;
      CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,raw_user_meta_data jsonb DEFAULT '{}');
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
        $$SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      CREATE TABLE storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),bucket_id text,name text,owner uuid);
      ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
      CREATE FUNCTION storage.foldername(text) RETURNS text[] LANGUAGE sql IMMUTABLE AS
        $$SELECT string_to_array($1,'/')$$;
      GRANT USAGE ON SCHEMA public,auth,storage TO authenticated,anon,service_role;
    `);
    // Load the actual company, material, contact and notification schemas and RLS.
    await db.exec(migration('20260612123614_8ad51b80-2abb-4dd2-8241-5b4beac29c61.sql'));
    await db.exec(migration('20260612134721_946d9a63-931b-4600-8974-ba88e3299f7a.sql'));
    await db.exec(migration('20260612160616_917766be-a6b1-4699-81f2-bb04d2d91ad4.sql'));
    await db.exec("ALTER TYPE app_role ADD VALUE 'vendedor'");
    await db.exec(migration('20260930100000_store_partner_role.sql'));
    await db.exec(`
      ALTER TABLE empresas ADD COLUMN plano_id uuid REFERENCES planos;
      ALTER TABLE empresas ADD COLUMN premium_trial_fim timestamptz;
      ALTER TABLE planos ADD COLUMN slug text;
      UPDATE planos SET slug='free' WHERE nome='Free';
    `);
    await db.exec(migration('20260913211500_protect_company_plan_fields.sql'));
    await db.exec(migration('20260911100000_active_companies_only_ad_whatsapp.sql'));
    await db.exec(migration('20261002213000_secure_empresas_publica_view.sql'));
    const validity = migration('20261208120000_subscriber_material_validity.sql');
    await db.exec(validity.slice(validity.indexOf('CREATE OR REPLACE FUNCTION'), validity.indexOf('DROP POLICY')));
    for (const n of [1,2,3,4,5,11]) await addUser(n);
    await addUser(6, {status: 'pendente', onboarded: false});
    await addUser(7, {status: 'suspensa'});
    await addUser(8, {role: 'admin'});
    await addUser(9, {role: 'vendedor'});
    await addUser(10, {role: 'store_partner'});
    await db.query(`INSERT INTO materiais(id,empresa_id,padrao,espessura_mm,comprimento_cm,largura_cm,preco)
      VALUES($1,$4,'Branco',18,100,50,10),($2,$5,'Carvalho',18,100,50,15),($3,$4,'Cinza',18,100,50,20)`,
    [material, otherMaterial, deletedMaterial, company, otherCompany]);
    // Old contacts include valid history, self-contact and users who are ineligible.
    // Their anonymous rows must not accidentally grant anyone a review permission.
    for (const user of [buyer,buyerB,seller,incomplete,suspended,admin,vendor,store,null]) {
      await db.query('INSERT INTO material_contatos(material_id,viewer_id) VALUES($1,$2)', [material,user]);
    }
    await db.query('INSERT INTO material_contatos(material_id,viewer_id) VALUES($1,$2)', [deletedMaterial,legacyBuyer]);
    // Simulate broad inherited Supabase defaults; the new tables must revoke them.
    await db.exec(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO authenticated;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO anon;`);
    await db.exec(migration(reviewMigration));

    // Scenarios below use transactions so every test starts from the same contacts.
    await scenario('backfills only eligible contacts without invented ratings or notifications', async () => {
      assert.deepEqual((await db.query('SELECT reviewer_id FROM company_review_contacts ORDER BY reviewer_id')).rows.map(r => r.reviewer_id),
        [buyer,buyerB,legacyBuyer]);
      assert.equal(await call('SELECT count(*)::int AS value FROM company_reviews'), 0);
      assert.equal(await call('SELECT count(*)::int AS value FROM notificacoes'), 0);
      await who(buyer);
      assert.deepEqual((await call('SELECT pending_company_reviews() AS value')).map(r => r.company_id), [company]);
      const state = await snapshot();
      assert.equal(state.average, null);
      assert.equal(state.count, 0);
      assert.equal(state.can_review, true);
      assert.equal(state.own_review, null);
    });

    await scenario('captures actual caller contact once, ignores anonymous/self/privileged contacts and keeps proof after deletion', async () => {
      await who(noContact);
      assert.equal((await snapshot()).can_review, false);
      await db.query(`INSERT INTO material_contatos(material_id,viewer_id,created_at)
        VALUES($1,$2,now()-interval '10 years')`, [material,noContact]);
      assert.equal((await snapshot()).can_review, true);
      await denied('INSERT INTO material_contatos(material_id,viewer_id) VALUES($1,$2)', [otherMaterial,buyer]);
      await db.query('INSERT INTO material_contatos(material_id,viewer_id) VALUES($1,NULL)', [otherMaterial]);
      assert.equal((await snapshot(otherCompany)).can_review, false);
      await root();
      const proof = (await db.query('SELECT * FROM company_review_contacts WHERE reviewer_id=$1', [noContact])).rows[0];
      assert.equal(proof.company_id, company);
      assert.ok(Date.now() - new Date(proof.contacted_at).valueOf() < 60_000);
      for (const user of [seller,incomplete,suspended,admin,vendor,store]) {
        await who(user);
        await db.query('INSERT INTO material_contatos(material_id,viewer_id) VALUES($1,$2)', [material,user]);
      }
      await root();
      assert.equal(await call('SELECT count(*)::int AS value FROM company_review_contacts'), 4);
      await db.query('DELETE FROM materiais WHERE id=$1', [deletedMaterial]);
      assert.equal(await call('SELECT count(*)::int AS value FROM material_contatos WHERE material_id=$1', [deletedMaterial]), 0);
      await who(legacyBuyer);
      assert.equal((await snapshot()).can_review, true);
      assert.equal((await call('SELECT pending_company_reviews() AS value')).length, 1);
      assert.ok(await submit(4, 'Contato antigo continua válido.'));
    });

    await scenario('only complete active customers can review another contacted company', async () => {
      await who(null, 'anon');
      assert.equal((await snapshot()).can_review, false);
      await denied('SELECT submit_company_review($1,5,\'\')', [company]);
      await denied('SELECT pending_company_reviews()');
      for (const user of [seller,noContact,incomplete,suspended,admin,vendor,store]) {
        await who(user);
        assert.equal((await snapshot()).can_review, false);
        await denied('SELECT submit_company_review($1,5,\'\')', [company]);
      }
      await root();
      await db.query("INSERT INTO user_roles(user_id,role) VALUES($1,'moderator')", [buyer]);
      await who(buyer);
      await denied('SELECT submit_company_review($1,5,\'\')', [company]);
      await root();
      await db.query("DELETE FROM user_roles WHERE user_id=$1 AND role='moderator'", [buyer]);
      await db.query("UPDATE empresas SET status='suspensa' WHERE id=$1", [company]);
      await who(buyer);
      await denied('SELECT submit_company_review($1,5,\'\')', [company]);
      await denied('SELECT company_review_snapshot($1)', [company]);
      await who(seller);
      assert.equal((await snapshot()).is_owner, true);
      await who(null, 'anon');
      await denied('SELECT company_review_snapshot($1)', [company]);
    });

    await scenario('new evidence requires a current ad while active paid subscriptions keep old ads eligible', async () => {
      for (const [status,days] of [['pausado',0],['vendido',0],['ativo',31]]) {
        await root();
        await db.query('UPDATE materiais SET status=$1,created_at=now()-($2::int*interval \'1 day\') WHERE id=$3', [status,days,material]);
        await who(noContact);
        await db.query('INSERT INTO material_contatos(material_id,viewer_id) VALUES($1,$2)', [material,noContact]);
        assert.equal((await snapshot()).can_review, false, `${status} / ${days} days`);
      }
      await root();
      await db.query("UPDATE empresas SET plano='brilhante',plano_vencimento=now()+interval '1 day' WHERE id=$1", [company]);
      await who(noContact);
      await db.query('INSERT INTO material_contatos(material_id,viewer_id) VALUES($1,$2)', [material,noContact]);
      assert.equal((await snapshot()).can_review, true);
      await root();
      await db.query("UPDATE empresas SET plano_vencimento=now()-interval '1 second' WHERE id=$1", [company]);
      await db.query('DELETE FROM company_review_contacts WHERE reviewer_id=$1', [noContact]);
      await who(noContact);
      await db.query('INSERT INTO material_contatos(material_id,viewer_id) VALUES($1,$2)', [material,noContact]);
      assert.equal((await snapshot()).can_review, false);
      await root();
      await db.query("UPDATE materiais SET created_at=now() WHERE id=$1", [material]);
      await db.query("UPDATE empresas SET status='suspensa' WHERE id=$1", [company]);
      await who(noContact);
      await db.query('INSERT INTO material_contatos(material_id,viewer_id) VALUES($1,$2)', [material,noContact]);
      await root();
      assert.equal(await call('SELECT count(*)::int AS value FROM company_review_contacts WHERE reviewer_id=$1', [noContact]), 0);
    });

    await scenario('upserts one review per customer and recalculates both the public and stored average', async () => {
      await who(buyer);
      for (const stars of [null,0,6]) await invalid('SELECT submit_company_review($1,$2,\'\')', [company,stars]);
      await invalid('SELECT submit_company_review($1,5,$2)', [company,'x'.repeat(1001)]);
      const first = await submit(5, '  Bom atendimento.  ');
      assert.equal((await snapshot()).own_review.comment, 'Bom atendimento.');
      await who(buyerB);
      const second = await submit(2, null);
      assert.notEqual(first, second);
      assert.equal((await snapshot()).average, 3.5);
      await who(buyer);
      assert.equal(await submit(4, 'x'.repeat(1000)), first);
      assert.equal((await snapshot()).count, 2);
      assert.equal((await snapshot()).average, 3);
      assert.equal((await call('SELECT pending_company_reviews() AS value')).length, 0);
      await root();
      assert.equal(Number(await call('SELECT avaliacao AS value FROM empresas WHERE id=$1', [company])), 3);
      assert.equal(await call('SELECT count(*)::int AS value FROM company_reviews WHERE company_id=$1', [company]), 2);
      await who(null, 'anon');
      const publicProfile = (await db.query('SELECT * FROM empresa_publica($1)', [company])).rows[0];
      assert.equal(Number(publicProfile.avaliacao), 3);
    });

    await scenario('public results are sanitized and sensitive tables and helper functions have no direct client access', async () => {
      await who(buyer);
      const review = await submit(5, 'Avaliação pública.');
      await who(null, 'anon');
      const state = await snapshot();
      assert.equal(state.own_review, null);
      assert.equal(state.reviews[0].id, review);
      assert.equal(state.reviews[0].author_name, 'Empresa 3');
      const exposed = JSON.stringify(state);
      for (const secret of [buyer,'person-3@example.invalid','reviewer_id','hidden_reason','reporter_id','decision_note']) {
        assert.equal(exposed.includes(secret), false, secret);
      }
      assert.equal(state.reviews[0].can_reply, false);
      assert.equal(state.reviews[0].can_report, false);
      for (const user of [null,buyer,seller,admin]) {
        await who(user, user ? 'authenticated' : 'anon');
        for (const table of ['company_reviews','company_review_contacts','company_review_reports','company_review_moderation_log']) {
          await denied(`SELECT * FROM ${table}`);
          await denied(`DELETE FROM ${table}`);
        }
        await denied('SELECT company_review_customer($1)', [buyer]);
      }
      await who(seller);
      await denied('UPDATE company_reviews SET stars=1,hidden=true WHERE id=$1', [review]);
      await denied('INSERT INTO company_reviews(company_id,reviewer_id,stars) VALUES($1,$2,5)', [otherCompany,seller]);
    });

    await scenario('company owners cannot forge an average while ordinary profile updates continue to work', async () => {
      await who(seller);
      await denied('UPDATE empresas SET avaliacao=5 WHERE id=$1', [company]);
      await db.query("UPDATE empresas SET nome_empresa='Nome atualizado',avaliacao=0 WHERE id=$1", [company]);
      await who(buyer);
      await submit(4);
      await who(seller);
      await denied('UPDATE empresas SET avaliacao=1 WHERE id=$1', [company]);
      await db.query("UPDATE empresas SET cidade='Curitiba',avaliacao=4 WHERE id=$1", [company]);
      await who(admin);
      await denied('UPDATE empresas SET avaliacao=5 WHERE id=$1', [company]);
      await root();
      await db.query('DELETE FROM empresas WHERE owner_id=$1', [noContact]);
      await who(noContact);
      await denied(`INSERT INTO empresas(owner_id,nome_empresa,onboarded,status,avaliacao)
        VALUES($1,'Empresa nova',true,'ativa',5)`, [noContact]);
      await db.query(`INSERT INTO empresas(owner_id,nome_empresa,onboarded,status)
        VALUES($1,'Empresa nova',true,'ativa')`, [noContact]);
      await root();
      assert.equal(Number(await call('SELECT avaliacao AS value FROM empresas WHERE owner_id=$1', [noContact])), 0);
    });

    await scenario('only the reviewed company can reply and reporting never hides or changes the review', async () => {
      await who(buyer);
      const review = await submit(1, 'Atendimento ruim.');
      await denied('SELECT reply_company_review($1,$2)', [review,'Resposta indevida.']);
      await denied('SELECT report_company_review($1,$2)', [review,'Denúncia própria.']);
      await who(otherSeller);
      await denied('SELECT reply_company_review($1,$2)', [review,'Resposta de outra empresa.']);
      await who(seller);
      assert.equal((await snapshot()).reviews[0].can_reply, true);
      for (const reply of ['', ' ', 'x'.repeat(1001)]) await invalid('SELECT reply_company_review($1,$2)', [review,reply]);
      await db.query('SELECT reply_company_review($1,$2)', [review,'  Vamos resolver o atendimento.  ']);
      await invalid('SELECT report_company_review($1,$2)', [review,'']);
      const reportId = await report(review);
      assert.ok(reportId);
      await invalid('SELECT report_company_review($1,$2)', [review,'Denúncia duplicada.']);
      const state = await snapshot();
      assert.equal(state.count, 1);
      assert.equal(state.average, 1);
      assert.equal(state.reviews[0].stars, 1);
      assert.equal(state.reviews[0].comment, 'Atendimento ruim.');
      assert.equal(state.reviews[0].seller_reply, 'Vamos resolver o atendimento.');
      assert.equal(state.reviews[0].can_report, false);
      await who(incomplete);
      await denied('SELECT report_company_review($1,$2)', [review,'Sem cadastro completo.']);
      await who(buyerB);
      assert.notEqual(await report(review), reportId);
      await denied('SELECT admin_company_review_reports()');
      await denied('SELECT moderate_company_review($1,true,$2)', [reportId,'Tentativa de ocultar sem ser administrador.']);
    });

    await scenario('admin decisions hide and restore averages with private reasons and an audit record', async () => {
      await who(buyer);
      const first = await submit(1, 'Texto denunciado.');
      await who(buyerB);
      await submit(5, 'Ótimo atendimento.');
      const reportB = await report(first);
      await who(seller);
      const reportSeller = await report(first);
      await who(admin);
      let queue = await call('SELECT admin_company_review_reports() AS value');
      assert.equal(queue.items.length, 2);
      assert.equal(queue.has_more, false);
      await invalid('SELECT moderate_company_review($1,true,$2)', [reportSeller,'Curta']);
      await invalid('SELECT moderate_company_review($1,NULL,$2)', [reportSeller,'Motivo suficientemente longo.']);
      const reason = 'Ocultada por ofensa sem relação com o atendimento.';
      await db.query('SELECT moderate_company_review($1,true,$2)', [reportSeller,reason]);
      assert.equal((await call('SELECT admin_company_review_reports() AS value')).items.length, 0);
      queue = await call("SELECT admin_company_review_reports('hidden') AS value");
      assert.equal(queue.items.length, 2);
      assert.ok(queue.items.every(item => item.decision_note === reason));
      await who(null, 'anon');
      let state = await snapshot();
      assert.equal(state.average, 5);
      assert.equal(state.count, 1);
      assert.equal(JSON.stringify(state).includes(reason), false);
      await who(buyer);
      state = await snapshot();
      assert.equal(state.own_review.hidden, true);
      assert.equal(state.own_review.hidden_reason, reason);
      assert.equal(state.can_review, false);
      await denied('SELECT submit_company_review($1,5,\'Republicada\')', [company]);
      await who(seller);
      assert.equal((await snapshot()).reviews.length, 1);
      await denied('SELECT reply_company_review($1,$2)', [first,'Tentativa após ocultação.']);
      await root();
      assert.equal(Number(await call('SELECT avaliacao AS value FROM empresas WHERE id=$1', [company])), 5);
      const log = (await db.query('SELECT * FROM company_review_moderation_log')).rows;
      assert.equal(log.length, 1);
      assert.equal(log[0].actor_id, admin);
      assert.equal(log[0].report_id, reportSeller);
      assert.equal(log[0].hidden, true);
      await who(admin);
      await db.query('SELECT moderate_company_review($1,false,$2)', [reportB,'Após revisão, o relato está de acordo com as regras.']);
      assert.equal((await snapshot()).average, 3);
      assert.equal((await snapshot()).count, 2);
      await root();
      assert.equal(Number(await call('SELECT avaliacao AS value FROM empresas WHERE id=$1', [company])), 3);
      assert.equal(await call('SELECT count(*)::int AS value FROM company_review_moderation_log'), 2);
      assert.equal(await call('SELECT hidden_reason AS value FROM company_reviews WHERE id=$1', [first]), null);
    });

    await scenario('a resolved report reopens only for changed content and preserves the decision audit', async () => {
      await who(buyer);
      const review = await submit(2, 'Relato inicial do atendimento.');
      await who(seller);
      const reportId = await report(review, 'Primeiro motivo para análise.');
      await who(admin);
      const firstDecision = 'Relato mantido por descrever uma experiência de atendimento.';
      await db.query('SELECT moderate_company_review($1,false,$2)', [reportId,firstDecision]);
      await root();
      const audit = (await db.query('SELECT * FROM company_review_moderation_log WHERE report_id=$1', [reportId])).rows;
      assert.equal(audit.length, 1);
      assert.equal(audit[0].note, firstDecision);
      assert.equal(audit[0].actor_id, admin);
      assert.equal(audit[0].hidden, false);
      const resolved = (await db.query('SELECT * FROM company_review_reports WHERE id=$1', [reportId])).rows[0];
      assert.equal(resolved.status, 'kept');
      assert.equal(resolved.review_revision, 1);
      await who(seller);
      assert.equal((await snapshot()).reviews[0].can_report, false);
      await rejected('SELECT report_company_review($1,$2)', [review,'Outro motivo para o mesmo conteúdo.'], ['23505']);
      await who(buyer);
      // Saving the same content, including whitespace normalization, must not
      // reopen a resolved report merely because updated_at changes.
      assert.equal(await submit(2, '  Relato inicial do atendimento.  '), review);
      await who(seller);
      assert.equal((await snapshot()).reviews[0].can_report, false);
      await rejected('SELECT report_company_review($1,$2)', [review,'Tentativa após salvar o mesmo texto.'], ['23505']);
      await root();
      assert.deepEqual((await db.query('SELECT * FROM company_review_reports WHERE id=$1', [reportId])).rows[0], resolved);
      assert.equal(await call('SELECT revision AS value FROM company_reviews WHERE id=$1', [review]), 1);
      await who(buyer);
      await submit(4, 'Relato inicial do atendimento.');
      await who(seller);
      assert.equal((await snapshot()).reviews[0].can_report, true);
      assert.equal(await report(review, 'Novo motivo após mudança da avaliação.'), reportId);
      assert.equal((await snapshot()).reviews[0].can_report, false);
      await root();
      const reopened = (await db.query('SELECT * FROM company_review_reports WHERE id=$1', [reportId])).rows[0];
      assert.equal(reopened.status, 'pending');
      assert.equal(reopened.review_revision, 2);
      assert.equal(reopened.reason, 'Novo motivo após mudança da avaliação.');
      assert.equal(reopened.decision_note, null);
      assert.equal(reopened.decided_by, null);
      assert.equal(reopened.decided_at, null);
      assert.equal(await call('SELECT count(*)::int AS value FROM company_review_reports WHERE review_id=$1 AND reporter_id=$2', [review,seller]), 1);
      assert.deepEqual((await db.query('SELECT * FROM company_review_moderation_log WHERE report_id=$1', [reportId])).rows, audit);
      await who(admin);
      const queue = await call('SELECT admin_company_review_reports() AS value');
      assert.equal(queue.items.length, 1);
      assert.equal(queue.items[0].id, reportId);
      assert.equal(queue.items[0].stars, 4);
      const secondDecision = 'Nova versão mantida após reanálise do conteúdo alterado.';
      await db.query('SELECT moderate_company_review($1,false,$2)', [reportId,secondDecision]);
      await root();
      const decisions = (await db.query('SELECT * FROM company_review_moderation_log WHERE report_id=$1', [reportId])).rows;
      assert.equal(decisions.length, 2);
      assert.deepEqual(decisions.find(item => item.id === audit[0].id), audit[0]);
      assert.equal(decisions.find(item => item.id !== audit[0].id).note, secondDecision);
      assert.equal(Number(await call('SELECT avaliacao AS value FROM empresas WHERE id=$1', [company])), 4);
    });

    await scenario('content changes do not duplicate pending reports and a decision covers the current version', async () => {
      await who(buyer);
      const review = await submit(3, 'Comentário original.');
      await who(seller);
      const reportId = await report(review);
      await who(buyer);
      await submit(3, 'Comentário alterado enquanto aguarda análise.');
      await who(seller);
      assert.equal((await snapshot()).reviews[0].can_report, false);
      await rejected('SELECT report_company_review($1,$2)', [review,'Já existe denúncia em análise.'], ['23505']);
      await root();
      assert.equal(await call('SELECT revision AS value FROM company_reviews WHERE id=$1', [review]), 2);
      assert.equal(await call('SELECT review_revision AS value FROM company_review_reports WHERE id=$1', [reportId]), 1);
      assert.equal(await call('SELECT count(*)::int AS value FROM company_review_reports'), 1);
      await who(admin);
      await db.query('SELECT moderate_company_review($1,false,$2)', [reportId,'Mantida considerando o comentário na versão mais recente.']);
      await root();
      assert.equal(await call('SELECT review_revision AS value FROM company_review_reports WHERE id=$1', [reportId]), 2);
      await who(seller);
      assert.equal((await snapshot()).reviews[0].can_report, false);
      await rejected('SELECT report_company_review($1,$2)', [review,'A versão atual já foi analisada.'], ['23505']);
      await who(buyer);
      await submit(3, 'Outra alteração do comentário depois da decisão.');
      await who(seller);
      assert.equal((await snapshot()).reviews[0].can_report, true);
      assert.equal(await report(review, 'Novo texto precisa de análise.'), reportId);
      await root();
      assert.equal(await call('SELECT review_revision AS value FROM company_review_reports WHERE id=$1', [reportId]), 3);
      assert.equal(await call('SELECT count(*)::int AS value FROM company_review_reports'), 1);
      assert.equal(await call('SELECT count(*)::int AS value FROM company_review_moderation_log'), 1);
    });

    await scenario('a changed seller reply allows re-reporting while identical replies and visibility decisions do not', async () => {
      await who(buyer);
      const review = await submit(5, 'Atendimento avaliado.');
      await who(seller);
      await db.query('SELECT reply_company_review($1,$2)', [review,'Nossa primeira resposta.']);
      await who(buyerB);
      const reportId = await report(review, 'Resposta precisa de análise.');
      await who(admin);
      await db.query('SELECT moderate_company_review($1,false,$2)', [reportId,'Resposta mantida após análise da administração.']);
      await who(seller);
      await db.query('SELECT reply_company_review($1,$2)', [review,'  Nossa primeira resposta.  ']);
      await who(buyerB);
      assert.equal((await snapshot()).reviews[0].can_report, false);
      await rejected('SELECT report_company_review($1,$2)', [review,'Mesmo texto continua resolvido.'], ['23505']);
      await root();
      assert.equal(await call('SELECT revision AS value FROM company_reviews WHERE id=$1', [review]), 2);
      await who(seller);
      await db.query('SELECT reply_company_review($1,$2)', [review,'Uma resposta nova e diferente.']);
      await who(buyerB);
      assert.equal((await snapshot()).reviews[0].can_report, true);
      assert.equal(await report(review, 'Resposta alterada precisa de nova análise.'), reportId);
      await who(admin);
      await db.query('SELECT moderate_company_review($1,true,$2)', [reportId,'Ocultada por problema na nova resposta apresentada.']);
      await db.query('SELECT moderate_company_review($1,false,$2)', [reportId,'Restaurada após nova revisão da decisão anterior.']);
      await root();
      assert.equal(await call('SELECT revision AS value FROM company_reviews WHERE id=$1', [review]), 3);
      assert.equal(await call('SELECT review_revision AS value FROM company_review_reports WHERE id=$1', [reportId]), 3);
      assert.equal(await call('SELECT count(*)::int AS value FROM company_review_reports'), 1);
      assert.equal(await call('SELECT count(*)::int AS value FROM company_review_moderation_log'), 3);
      await who(buyerB);
      assert.equal((await snapshot()).reviews[0].can_report, false);
      await rejected('SELECT report_company_review($1,$2)', [review,'Restaurar visibilidade não muda o conteúdo.'], ['23505']);
    });

    await scenario('dismissing a reminder affects only that customer and does not remove review eligibility', async () => {
      await who(buyer);
      await db.query('SELECT dismiss_company_review($1)', [company]);
      assert.deepEqual(await call('SELECT pending_company_reviews() AS value'), []);
      assert.equal((await snapshot()).can_review, true);
      await db.query('INSERT INTO material_contatos(material_id,viewer_id) VALUES($1,$2)', [material,buyer]);
      assert.deepEqual(await call('SELECT pending_company_reviews() AS value'), []);
      await who(buyerB);
      assert.equal((await call('SELECT pending_company_reviews() AS value')).length, 1);
      await who(store);
      assert.deepEqual(await call('SELECT pending_company_reviews() AS value'), []);
    });

    await scenario('reviewer deletion recomputes the real remaining average', async () => {
      await who(buyer);
      await submit(1);
      await who(buyerB);
      await submit(4);
      await root();
      await db.query('DELETE FROM auth.users WHERE id=$1', [buyer]);
      assert.equal(Number(await call('SELECT avaliacao AS value FROM empresas WHERE id=$1', [company])), 4);
      await who(null, 'anon');
      assert.equal((await snapshot()).average, 4);
      assert.equal((await snapshot()).count, 1);
      await root();
      await db.query('DELETE FROM auth.users WHERE id=$1', [buyerB]);
      assert.equal(Number(await call('SELECT avaliacao AS value FROM empresas WHERE id=$1', [company])), 0);
      await who(null, 'anon');
      assert.equal((await snapshot()).average, null);
      assert.equal((await snapshot()).count, 0);
    });

    await scenario('rounding is based on all visible reviews and reminders are limited to three companies', async () => {
      for (const [user,stars] of [[buyer,5],[buyerB,4],[legacyBuyer,1]]) {
        await who(user);
        await submit(stars);
      }
      await root();
      assert.equal(Number(await call('SELECT avaliacao AS value FROM empresas WHERE id=$1', [company])), 3.33);
      await who(null, 'anon');
      assert.equal((await snapshot()).average, 3.3);
      for (let n = 50; n < 54; n++) {
        await addUser(n);
        await db.query(`INSERT INTO materiais(id,empresa_id,padrao,espessura_mm,comprimento_cm,largura_cm,preco)
          VALUES($1,$2,'Teste',18,100,50,10)`, [uuid(n+200),uuid(n+100)]);
        await who(noContact);
        await db.query('INSERT INTO material_contatos(material_id,viewer_id) VALUES($1,$2)', [uuid(n+200),noContact]);
      }
      const pending = await call('SELECT pending_company_reviews() AS value');
      assert.equal(pending.length, 3);
      await db.query('SELECT dismiss_company_review($1)', [pending[0].company_id]);
      const next = await call('SELECT pending_company_reviews() AS value');
      assert.equal(next.length, 3);
      assert.equal(next.some(item => item.company_id === pending[0].company_id), false);
    });

    await scenario('public and administrative pagination is bounded and does not lose the viewer own review', async () => {
      const reviewIds = [];
      for (let n = 20; n < 42; n++) {
        const user = await addUser(n);
        await who(user);
        await db.query('INSERT INTO material_contatos(material_id,viewer_id) VALUES($1,$2)', [material,user]);
        reviewIds.push(await submit(4));
      }
      await who(uuid(20));
      const first = await snapshot();
      const second = await snapshot(company,20);
      assert.equal(first.reviews.length, 20);
      assert.equal(first.has_more, true);
      assert.equal(first.count, 22);
      assert.equal(second.reviews.length, 2);
      assert.equal(second.has_more, false);
      assert.equal(first.own_review.id, reviewIds[0]);
      assert.equal(new Set([...first.reviews,...second.reviews].map(r => r.id)).size, 22);
      await invalid('SELECT company_review_snapshot($1,-1)', [company]);
      await invalid('SELECT company_review_snapshot($1,100001)', [company]);
      await invalid('SELECT company_review_snapshot($1,NULL)', [company]);
      await who(seller);
      for (const review of reviewIds) await report(review);
      await who(admin);
      const reports = await call('SELECT admin_company_review_reports() AS value');
      const reportsNext = await call("SELECT admin_company_review_reports('pending',20) AS value");
      assert.equal(reports.items.length, 20);
      assert.equal(reports.has_more, true);
      assert.equal(reportsNext.items.length, 2);
      assert.equal(reportsNext.has_more, false);
      assert.equal(new Set([...reports.items,...reportsNext.items].map(r => r.id)).size, 22);
      await invalid("SELECT admin_company_review_reports('unsupported',0)");
      await invalid("SELECT admin_company_review_reports('all',-1)");
    });

    // This migration owns its BEGIN/COMMIT, so apply it outside scenario rollback.
    await t.test('migration reapplication preserves reviews, contact evidence and decisions without creating notifications', async () => {
      await who(buyer);
      const review = await submit(3, 'Histórico mantido.');
      await who(seller);
      const reportId = await report(review);
      await who(admin);
      await db.query('SELECT moderate_company_review($1,false,$2)', [reportId,'Mantida por descrever uma experiência de atendimento.']);
      await root();
      await db.query("UPDATE materiais SET status='pausado' WHERE id=$1", [material]);
      await who(noContact);
      await db.query('INSERT INTO material_contatos(material_id,viewer_id) VALUES($1,$2)', [material,noContact]);
      assert.equal((await snapshot()).can_review, false);
      await root();
      const tables = ['company_reviews','company_review_contacts','company_review_reports','company_review_moderation_log','notificacoes'];
      async function history() {
        const values = {};
        for (const table of tables) values[table] = await call(`SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY to_jsonb(r)::text),'[]') AS value FROM ${table} r`);
        return values;
      }
      const before = await history();
      await db.exec(migration(reviewMigration));
      assert.deepEqual(await history(), before);
      await who(buyer);
      assert.equal((await snapshot()).own_review.id, review);
      assert.equal((await snapshot()).average, 3);
      await who(noContact);
      assert.equal((await snapshot()).can_review, false, 'reapplication must not promote a rejected new contact to legacy evidence');
    });
  } finally {
    await db.close();
  }
});
