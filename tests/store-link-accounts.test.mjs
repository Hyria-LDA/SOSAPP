import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {PGlite} from '@electric-sql/pglite';

const migration = name => readFileSync(new URL(`../supabase/migrations/${name}`, import.meta.url), 'utf8');
const accountMigration = '20261208140000_store_link_accounts.sql';
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

test('single-link store accounts enforce isolation while preserving the advertising portal', async t => {
  const db = new PGlite();
  const admin = uuid(1), legacy = uuid(2), accountA = uuid(3), accountB = uuid(4);
  const normal = uuid(5), extra = uuid(6), seller = uuid(7), legacyOther = uuid(8);
  const partnerA = uuid(101), partnerB = uuid(102), partnerUnused = uuid(103);
  const emailA = 'link-a@example.invalid', emailB = 'link-b@example.invalid';
  const call = async (sql, args = []) => (await db.query(sql, args)).rows[0]?.value;
  const fails = async (sql, args = []) => assert.rejects(db.query(sql, args));
  async function who(user, role = 'authenticated') {
    await db.exec('RESET ROLE');
    await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [user || '']);
    assert.ok(['authenticated', 'anon', 'service_role'].includes(role));
    await db.exec(`SET ROLE ${role}`);
  }
  async function root() {
    await db.exec('RESET ROLE');
    await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
  }
  async function noRows(sql, args = []) {
    try { assert.equal((await db.query(sql, args)).rows.length, 0); }
    catch (error) { if (error.code !== '42501') throw error; }
  }
  async function addUser(id, email, {marker = true, roles = ['user'], onboarded} = {}) {
    await root();
    await db.query('INSERT INTO auth.users(id,email,raw_app_meta_data) VALUES($1,$2,$3)',
      [id, email, marker ? {store_link_provisioning: true} : {}]);
    for (const role of roles) await db.query('INSERT INTO user_roles(user_id,role) VALUES($1,$2)', [id, role]);
    if (onboarded !== undefined) {
      await db.query('INSERT INTO empresas(owner_id,onboarded) VALUES($1,$2)', [id, onboarded]);
    }
  }
  async function legacySnapshot() {
    await root();
    const snapshot = {};
    for (const table of ['vendedores_parceiros', 'vendedor_cliques', 'vendedor_instalacoes',
      'indicacoes', 'cadastro_origens', 'banner_empresas', 'store_contracts', 'store_banners',
      'store_banner_history', 'advertising_requests']) {
      snapshot[table] = await call(`SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY to_jsonb(r)::text),'[]') AS value FROM public.${table} r`);
    }
    return snapshot;
  }

  try {
    // Same objects and foreign-key direction as production. The application migrations
    // below supply the actual legacy portal RPCs, policies, Storage rules and wrappers.
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
      CREATE SCHEMA auth; CREATE SCHEMA storage;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
        $$SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      CREATE TABLE auth.users(id uuid PRIMARY KEY,email text UNIQUE,raw_app_meta_data jsonb DEFAULT '{}');
      CREATE TYPE app_role AS ENUM ('admin','user','vendedor');
      CREATE TYPE empresa_status AS ENUM ('ativa','pendente','suspensa','bloqueada');
      CREATE TABLE user_roles(user_id uuid REFERENCES auth.users ON DELETE CASCADE,
        role app_role,UNIQUE(user_id,role));
      CREATE FUNCTION has_role(_user uuid,_role app_role) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
        SET search_path=pg_catalog,public AS
        $$SELECT EXISTS(SELECT 1 FROM user_roles WHERE user_id=_user AND role=_role)$$;
      ALTER TABLE user_roles ENABLE ROW LEVEL SECURITY;
      CREATE POLICY own_roles ON user_roles FOR SELECT TO authenticated
        USING(user_id=auth.uid() OR has_role(auth.uid(),'admin'));
      CREATE POLICY admin_roles ON user_roles FOR ALL TO authenticated
        USING(has_role(auth.uid(),'admin')) WITH CHECK(has_role(auth.uid(),'admin'));
      CREATE TABLE banner_empresas(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),nome text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now());
      ALTER TABLE banner_empresas ENABLE ROW LEVEL SECURITY;
      CREATE POLICY old_admin ON banner_empresas TO authenticated
        USING(has_role(auth.uid(),'admin')) WITH CHECK(has_role(auth.uid(),'admin'));
      CREATE TABLE vendedores_parceiros(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid UNIQUE REFERENCES auth.users ON DELETE CASCADE,nome text NOT NULL,email text,
        telefone text,codigo text NOT NULL UNIQUE,comissao_valor numeric DEFAULT 50,ativo boolean DEFAULT true,
        observacoes text,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now());
      ALTER TABLE vendedores_parceiros ENABLE ROW LEVEL SECURITY;
      CREATE POLICY admin_partners ON vendedores_parceiros TO authenticated
        USING(has_role(auth.uid(),'admin')) WITH CHECK(has_role(auth.uid(),'admin'));
      CREATE TABLE empresas(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        owner_id uuid UNIQUE REFERENCES auth.users ON DELETE CASCADE,onboarded boolean DEFAULT false,
        status empresa_status DEFAULT 'pendente',nome_empresa text,cidade text,estado text);
      ALTER TABLE empresas ENABLE ROW LEVEL SECURITY;
      CREATE POLICY own_company ON empresas TO authenticated
        USING(owner_id=auth.uid() OR has_role(auth.uid(),'admin'))
        WITH CHECK(owner_id=auth.uid() OR has_role(auth.uid(),'admin'));
      CREATE TABLE cadastro_origens(empresa_id uuid PRIMARY KEY REFERENCES empresas ON DELETE CASCADE,
        vendedor_id uuid REFERENCES vendedores_parceiros ON DELETE SET NULL,codigo text,
        created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE indicacoes(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        empresa_id uuid UNIQUE REFERENCES empresas ON DELETE CASCADE,
        vendedor_id uuid REFERENCES vendedores_parceiros ON DELETE CASCADE,codigo text,
        created_at timestamptz NOT NULL DEFAULT now(),primeira_conversao_em timestamptz,
        comissao_valor numeric DEFAULT 0,paga boolean DEFAULT false);
      CREATE TABLE vendedor_cliques(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        vendedor_id uuid REFERENCES vendedores_parceiros ON DELETE CASCADE,codigo text,
        referer text,user_agent text,visitor_hash text,visit_day date,created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE vendedor_instalacoes(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        vendedor_id uuid REFERENCES vendedores_parceiros ON DELETE CASCADE,codigo text,
        installation_id text,plataforma text,created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE materiais(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        empresa_id uuid REFERENCES empresas ON DELETE CASCADE);
      CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
      CREATE TABLE storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),bucket_id text,name text,
        owner_id text DEFAULT auth.uid()::text,owner uuid DEFAULT auth.uid());
      ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
      CREATE POLICY legacy_storage ON storage.objects TO anon,authenticated USING(true) WITH CHECK(true);
      GRANT USAGE ON SCHEMA public,auth,storage TO anon,authenticated,service_role;
      GRANT ALL ON ALL TABLES IN SCHEMA public,storage TO authenticated,service_role;
      GRANT SELECT ON ALL TABLES IN SCHEMA public,storage TO anon;
      GRANT SELECT ON auth.users TO service_role;
      -- Assert the new migration removes unsafe inherited privileges, rather than
      -- relying on the absence of grants in an otherwise empty test database.
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO authenticated;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO anon;
    `);
    for (const table of ['cadastro_origens', 'indicacoes', 'vendedor_cliques', 'vendedor_instalacoes']) {
      await db.exec(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;
        CREATE POLICY admin_read ON ${table} FOR SELECT TO authenticated USING(has_role(auth.uid(),'admin'));`);
    }
    await db.exec(migration('20260930100000_store_partner_role.sql'));
    await db.exec(migration('20260930101000_store_portal.sql'));
    await db.exec(migration('20261001100000_store_multiple_referrals.sql'));
    await db.exec(migration('20261018120000_simplify_store_portal.sql'));
    await db.exec(`CREATE TABLE banners(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      anunciante_id uuid REFERENCES banner_empresas,titulo text,imagem_url text,ativo boolean DEFAULT true,
      views integer DEFAULT 0,clicks integer DEFAULT 0,data_inicio timestamptz,data_fim timestamptz,
      target_scope text DEFAULT 'all',target_uf text,target_city text,banner_format text DEFAULT 'horizontal',
      exibir_abertura boolean DEFAULT false);`);
    await db.exec(migration('20261108120000_advertising_central.sql'));
    await addUser(admin, 'admin@example.invalid', {marker: false, roles: ['admin']});
    await addUser(normal, 'normal@example.invalid', {marker: false, onboarded: true});
    await addUser(seller, 'seller@example.invalid', {marker: false, roles: ['vendedor']});
    await addUser(legacy, 'legacy@example.invalid', {marker: false});
    await db.query('UPDATE auth.users SET raw_app_meta_data=$1 WHERE id=$2', [{store_provisioning: true}, legacy]);
    await who(null, 'service_role');
    const legacyStore = await call('SELECT store_provision($1,$2,$3,$4) AS value',
      [legacy, 'legacy@example.invalid', 'Legacy advertiser', 'LEGACY']);
    await who(admin);
    const contract = await call('SELECT store_save_contract($1,$2) AS value', [legacyStore, {
      name: 'Existing contract', start_date: '2026-01-01', end_date: '2026-12-31',
      segment: 'MDF', region: '', cities: [], states: [], banners_per_week: 1, status: 'enabled',
    }]);
    await root();
    const legacyBanner = await call(`INSERT INTO store_banners(store_id,contract_id,week_number,
      title,image_path,start_date,end_date,segment,region) VALUES($1,$2,1,'Existing banner',$3,
      '2026-01-01','2026-01-07','MDF','') RETURNING id AS value`, [legacyStore, contract, `${legacyStore}/private/banner.jpg`]);
    await db.query(`INSERT INTO store_banner_history(store_id,banner_id,actor_id,action,snapshot)
      VALUES($1,$2,$3,'created',$4)`, [legacyStore, legacyBanner, legacy, {title: 'Historical creative'}]);
    await db.query("INSERT INTO storage.objects(bucket_id,name,owner_id,owner) VALUES('store-media',$1,$2,$3)",
      [`${legacyStore}/private/banner.jpg`, legacy, legacy]);
    await db.query(`INSERT INTO vendedores_parceiros(id,user_id,nome,email,codigo,comissao_valor,ativo)
      VALUES($1,$2,'Existing A','contact-a@example.invalid','EXISTING_A',42,true),
      ($3,NULL,'Existing B','contact-b@example.invalid','EXISTING_B',19,true),
      ($4,NULL,'Unused link',NULL,'UNUSED',0,true)`, [partnerA, seller, partnerB, partnerUnused]);
    // Each event belongs to the existing partner ID. Origin-only rows deliberately
    // do not count as indicacoes, and conversion dates differ from signup dates.
    for (let i = 0; i < 7; i++) {
      await db.query('INSERT INTO empresas(id,onboarded,status,nome_empresa) VALUES($1,$2,$3,$4)',
        [uuid(200 + i), i !== 1, 'ativa', `Referral ${i}`]);
    }
    await db.query(`INSERT INTO indicacoes(empresa_id,vendedor_id,created_at,primeira_conversao_em)
      VALUES($1,$2,((store_today())::timestamp AT TIME ZONE 'America/Sao_Paulo')+interval '15 minutes',
        ((store_today())::timestamp AT TIME ZONE 'America/Sao_Paulo')+interval '20 minutes'),
      ($3,$2,((store_today())::timestamp AT TIME ZONE 'America/Sao_Paulo')-interval '30 minutes',NULL),
      ($4,$2,now()-interval '40 days',((store_today())::timestamp AT TIME ZONE 'America/Sao_Paulo')-interval '30 minutes'),
      ($5,$6,now(),now()),($7,$6,now(),now()),($8,$6,now(),now())`,
      [uuid(200), partnerA, uuid(201), uuid(202), uuid(203), partnerB, uuid(204), uuid(205)]);
    await db.query('INSERT INTO cadastro_origens(empresa_id,vendedor_id,codigo) VALUES($1,$2,$3),($4,$2,$3)',
      [uuid(200), partnerA, 'EXISTING_A', uuid(206)]);
    await db.query(`INSERT INTO vendedor_instalacoes(vendedor_id,plataforma,created_at)
      VALUES($1,'android',((store_today())::timestamp AT TIME ZONE 'America/Sao_Paulo')+interval '15 minutes'),
      ($1,'ios',((store_today())::timestamp AT TIME ZONE 'America/Sao_Paulo')-interval '30 minutes'),
      ($1,'android',((store_today()-29)::timestamp AT TIME ZONE 'America/Sao_Paulo')+interval '12 hours'),
      ($1,'ios',((store_today()-30)::timestamp AT TIME ZONE 'America/Sao_Paulo')+interval '12 hours'),
      ($2,'ios',now()),($2,'ios',now()),($2,'android',now())`, [partnerA, partnerB]);
    await db.query('INSERT INTO vendedor_cliques(vendedor_id,codigo) VALUES($1,$2)', [partnerA, 'EXISTING_A']);
    await addUser(accountA, emailA, {onboarded: false});
    await addUser(accountB, emailB, {onboarded: false});
    await addUser(extra, 'extra@example.invalid', {onboarded: false});
    await db.exec(migration(accountMigration));
    const baseline = await legacySnapshot();

    await t.test('provisions only the selected existing link and keeps Auth/contact identities separate', async () => {
      await who(null, 'service_role');
      await call('SELECT store_link_provision($1,$2,$3) AS value', [partnerA, accountA, emailA]);
      await call('SELECT store_link_provision($1,$2,$3) AS value', [partnerB, accountB, emailB]);
      await root();
      const accounts = (await db.query('SELECT * FROM store_link_accounts ORDER BY partner_id')).rows;
      assert.equal(accounts.length, 2);
      assert.equal(accounts[0].partner_id, partnerA);
      assert.equal(accounts[0].user_id, accountA);
      assert.equal(accounts[0].login, emailA);
      assert.equal(accounts[0].active, true);
      assert.deepEqual((await db.query('SELECT role::text AS role FROM user_roles WHERE user_id=$1', [accountA])).rows,
        [{role: 'store_partner'}]);
      assert.equal(await call('SELECT count(*)::int AS value FROM empresas WHERE owner_id IN ($1,$2)', [accountA, accountB]), 0);
      assert.equal(await call('SELECT count(*)::int AS value FROM banner_empresas WHERE user_id IN ($1,$2)', [accountA, accountB]), 0);
      assert.deepEqual(await legacySnapshot(), baseline);
    });

    await t.test('reports one link only, with exact totals and São Paulo daily boundaries', async () => {
      await who(accountA);
      const report = await call('SELECT store_link_report() AS value');
      assert.equal(report.partner_id, partnerA);
      assert.equal(report.name, 'Existing A');
      assert.equal(report.code, 'EXISTING_A');
      assert.equal(report.partner_active, true);
      assert.equal(report.login, emailA);
      assert.deepEqual(Object.fromEntries(['downloads', 'downloads_android', 'downloads_ios', 'registrations', 'completed', 'subscribers']
        .map(key => [key, report.metrics[key]])), {
        downloads: 4, downloads_android: 2, downloads_ios: 2, registrations: 3, completed: 2, subscribers: 2,
      });
      const daily = report.metrics.daily;
      assert.equal(daily.length, 30);
      assert.deepEqual(daily.at(-1), {date: await call('SELECT store_today()::text AS value'), downloads: 1, registrations: 1, subscribers: 1});
      assert.equal(daily.at(-2).downloads, 1);
      assert.equal(daily.at(-2).registrations, 1);
      assert.equal(daily.at(-2).subscribers, 1);
      assert.equal(daily[0].downloads, 1);
      assert.equal(daily.reduce((sum, day) => sum + day.downloads, 0), 3);
      assert.equal(daily.reduce((sum, day) => sum + day.registrations, 0), 2);
      assert.equal(daily.reduce((sum, day) => sum + day.subscribers, 0), 2);
      assert.deepEqual(await call('SELECT store_link_report($1) AS value', [partnerA]), report);
      await fails('SELECT store_link_report($1)', [partnerB]);
      await fails('SELECT store_link_report($1)', [partnerUnused]);
      await who(accountB);
      assert.equal((await call('SELECT store_link_report() AS value')).partner_id, partnerB);
      await fails('SELECT store_link_report($1)', [partnerA]);
    });

    await t.test('new accounts cannot read legacy contracts, other links, raw referrals or private creatives', async () => {
      await who(accountA);
      assert.equal(await call('SELECT store_can_access($1) AS value', [legacyStore]), false);
      await fails('SELECT store_snapshot($1)', [legacyStore]);
      await fails('SELECT store_snapshot()');
      await fails('SELECT store_referrals($1)', [legacyStore]);
      await fails('SELECT store_referral_metrics($1,$2)', [legacyStore, partnerA]);
      await fails('SELECT store_save_profile($1,$2)', [legacyStore, {phone: 'forged'}]);
      await fails('SELECT store_reserve_banner($1,1)', [contract]);
      await fails('SELECT store_link_referral($1,$2)', [legacyStore, 'EXISTING_A']);
      await fails('SELECT store_admin_list()');
      await fails('SELECT advertising_admin_list()');
      await fails("INSERT INTO advertising_requests(store_id,kind,message) VALUES($1,'region','forged')", [legacyStore]);
      await fails('INSERT INTO empresas(owner_id) VALUES(auth.uid())');
      for (const table of ['banner_empresas', 'store_contracts', 'store_banners', 'store_banner_history',
        'store_referral_links', 'vendedores_parceiros', 'vendedor_cliques', 'vendedor_instalacoes', 'indicacoes', 'cadastro_origens']) {
        await noRows(`SELECT * FROM ${table}`);
      }
      await noRows('SELECT * FROM storage.objects');
      assert.equal(await call('SELECT store_file_access($1,true) AS value', [`${legacyStore}/logo/forged.png`]), false);
      await noRows('SELECT * FROM store_link_accounts WHERE partner_id=$1', [partnerB]);
      await noRows('UPDATE store_link_accounts SET partner_id=$1 WHERE user_id=auth.uid() RETURNING partner_id', [partnerUnused]);
      await noRows('UPDATE store_link_accounts SET active=false WHERE user_id=auth.uid() RETURNING partner_id');
    });

    await t.test('only administrators list all links and enable access; disabling does not stop tracking', async () => {
      for (const user of [normal, accountA, legacy]) {
        await who(user);
        await fails('SELECT store_link_admin_list()');
        await fails('SELECT store_link_set_active($1,false)', [partnerB]);
      }
      await who(admin);
      const rows = await call('SELECT store_link_admin_list() AS value');
      assert.ok(Array.isArray(rows));
      const entryA = rows.find(row => (row.partner_id ?? row.id) === partnerA);
      const unused = rows.find(row => (row.partner_id ?? row.id) === partnerUnused);
      assert.ok(entryA?.account);
      assert.equal(entryA.account.login, emailA);
      assert.equal(unused?.account, null);
      assert.equal((await call('SELECT store_link_report($1) AS value', [partnerB])).partner_id, partnerB);
      await call('SELECT store_link_set_active($1,false) AS value', [partnerA]);
      await who(accountA);
      await fails('SELECT store_link_report()');
      await fails('SELECT store_link_report($1)', [partnerB]);
      await who(admin);
      await fails('SELECT store_link_set_active($1,NULL)', [partnerA]);
      await fails('SELECT store_link_set_active($1,false)', [partnerUnused]);
      await call('SELECT store_link_set_active($1,true) AS value', [partnerA]);
      await who(accountA);
      assert.equal((await call('SELECT store_link_report() AS value')).partner_id, partnerA);
      assert.deepEqual(await legacySnapshot(), baseline);
    });

    await t.test('anonymous and ordinary accounts fail closed; an unmapped legacy store keeps its portal', async () => {
      await who(null, 'anon');
      for (const sql of ['SELECT store_link_report()', 'SELECT store_link_admin_list()',
        'SELECT store_link_provision(NULL,NULL,NULL)', 'SELECT store_link_account_target(NULL,NULL)',
        'SELECT store_link_set_active(NULL,false)']) await fails(sql);
      await noRows('SELECT * FROM store_link_accounts');
      await who(normal);
      await fails('SELECT store_link_report()');
      await fails('SELECT store_link_report($1)', [partnerA]);
      await who(legacy);
      assert.equal(await call('SELECT store_link_report() AS value'), null);
      await fails('SELECT store_link_report($1)', [partnerA]);
      assert.equal((await call('SELECT store_snapshot() AS value')).store.id, legacyStore);
      assert.equal((await call('SELECT store_snapshot() AS value')).contracts[0].id, contract);
    });

    await t.test('provisioning is service-only and rejects reused links, identities and nonexclusive accounts', async () => {
      await who(admin);
      await fails('SELECT store_link_provision($1,$2,$3)', [partnerUnused, extra, 'extra@example.invalid']);
      await who(accountA);
      await fails('SELECT store_link_provision($1,$2,$3)', [partnerUnused, extra, 'extra@example.invalid']);
      await who(null, 'service_role');
      await fails('SELECT store_link_provision($1,$2,$3)', [partnerA, extra, 'extra@example.invalid']);
      await fails('SELECT store_link_provision($1,$2,$3)', [partnerUnused, accountA, emailA]);
      await fails('SELECT store_link_provision($1,$2,$3)', [partnerUnused, extra, 'wrong@example.invalid']);
      await fails('SELECT store_link_provision($1,$2,$3)', [uuid(999), extra, 'extra@example.invalid']);
      const badAccounts = [
        [uuid(20), 'no-marker@example.invalid', {marker: false}],
        [uuid(21), 'privileged@example.invalid', {roles: ['user', 'admin']}],
        [uuid(22), 'vendor@example.invalid', {roles: ['user', 'vendedor']}],
        [uuid(23), 'woodshop@example.invalid', {onboarded: true}],
      ];
      for (const [user, email, options] of badAccounts) {
        await addUser(user, email, options);
        await who(null, 'service_role');
        await fails('SELECT store_link_provision($1,$2,$3)', [partnerUnused, user, email]);
      }
      const unfinishedShop = uuid(24);
      await addUser(unfinishedShop, 'unfinished-shop@example.invalid', {onboarded: false});
      await db.query('INSERT INTO materiais(empresa_id) SELECT id FROM empresas WHERE owner_id=$1', [unfinishedShop]);
      await who(null, 'service_role');
      await fails('SELECT store_link_provision($1,$2,$3)', [partnerUnused, unfinishedShop, 'unfinished-shop@example.invalid']);
      await root();
      assert.equal(await call('SELECT count(*)::int AS value FROM materiais m JOIN empresas e ON e.id=m.empresa_id WHERE e.owner_id=$1', [unfinishedShop]), 1);
      const assignedSeller = uuid(25);
      await addUser(assignedSeller, 'assigned-seller@example.invalid');
      await db.query('UPDATE vendedores_parceiros SET user_id=$1 WHERE id=$2', [assignedSeller, partnerUnused]);
      await who(null, 'service_role');
      await fails('SELECT store_link_provision($1,$2,$3)', [partnerUnused, assignedSeller, 'assigned-seller@example.invalid']);
      await root();
      await db.query('UPDATE vendedores_parceiros SET user_id=NULL WHERE id=$1', [partnerUnused]);
      await addUser(legacyOther, 'legacy-other@example.invalid');
      await db.query('INSERT INTO banner_empresas(nome,user_id) VALUES($1,$2)', ['Legacy association', legacyOther]);
      await who(null, 'service_role');
      await fails('SELECT store_link_provision($1,$2,$3)', [partnerUnused, legacyOther, 'legacy-other@example.invalid']);
      await root();
      assert.equal(await call('SELECT count(*)::int AS value FROM store_link_accounts'), 2);
      assert.equal(await call('SELECT count(*)::int AS value FROM empresas WHERE owner_id=$1', [extra]), 1);
      assert.equal(await call('SELECT count(*)::int AS value FROM empresas WHERE owner_id=$1 AND onboarded', [uuid(23)]), 1);
      await db.query('DELETE FROM banner_empresas WHERE user_id=$1', [legacyOther]);
      assert.deepEqual(await legacySnapshot(), baseline);
    });

    await t.test('password-target lookup is service-only, validates the actor and rechecks exclusivity', async () => {
      await who(admin);
      await fails('SELECT store_link_account_target($1,$2)', [partnerA, admin]);
      await who(accountA);
      await fails('SELECT store_link_account_target($1,$2)', [partnerA, admin]);
      await who(null, 'service_role');
      await fails('SELECT store_link_account_target($1,$2)', [partnerA, normal]);
      await fails('SELECT store_link_account_target($1,NULL)', [partnerA]);
      await fails('SELECT store_link_account_target($1,$2)', [partnerUnused, admin]);
      const target = await call('SELECT store_link_account_target($1,$2) AS value', [partnerA, admin]);
      assert.equal(target?.user_id ?? target, accountA);
      await root();
      await db.query("INSERT INTO user_roles(user_id,role) VALUES($1,'admin')", [accountA]);
      await who(null, 'service_role');
      await fails('SELECT store_link_account_target($1,$2)', [partnerA, admin]);
      await fails('SELECT store_link_account_target($1,$2)', [partnerA, accountA]);
      await root();
      await db.query("DELETE FROM user_roles WHERE user_id=$1 AND role='admin'", [accountA]);
      await db.query("INSERT INTO user_roles(user_id,role) VALUES($1,'vendedor')", [accountA]);
      await who(null, 'service_role');
      await fails('SELECT store_link_account_target($1,$2)', [partnerA, admin]);
      await root();
      await db.query("DELETE FROM user_roles WHERE user_id=$1 AND role='vendedor'", [accountA]);
      await db.query('INSERT INTO empresas(owner_id,onboarded) VALUES($1,true)', [accountA]);
      await who(null, 'service_role');
      await fails('SELECT store_link_account_target($1,$2)', [partnerA, admin]);
      await root();
      await db.query('DELETE FROM empresas WHERE owner_id=$1', [accountA]);
      await db.query("DELETE FROM user_roles WHERE user_id=$1 AND role='store_partner'", [accountA]);
      await who(accountA);
      await fails('SELECT store_link_report()');
      await who(null, 'service_role');
      await fails('SELECT store_link_account_target($1,$2)', [partnerA, admin]);
      await root();
      await db.query("INSERT INTO user_roles(user_id,role) VALUES($1,'store_partner')", [accountA]);
    });

    await t.test('the migration can be reapplied without changing accounts, reports or legacy records', async () => {
      await who(accountA);
      const before = await call('SELECT store_link_report() AS value');
      await root();
      const accounts = (await db.query('SELECT * FROM store_link_accounts ORDER BY partner_id')).rows;
      await db.exec(migration(accountMigration));
      assert.deepEqual((await db.query('SELECT * FROM store_link_accounts ORDER BY partner_id')).rows, accounts);
      await who(accountA);
      assert.deepEqual(await call('SELECT store_link_report() AS value'), before);
      assert.deepEqual(await legacySnapshot(), baseline);
    });

    await t.test('deleting a new Auth login removes only its access, preserving partners, attribution and advertising', async () => {
      await root();
      await fails('DELETE FROM vendedores_parceiros WHERE id=$1', [partnerA]);
      await db.query('DELETE FROM auth.users WHERE id=$1', [accountA]);
      assert.equal(await call('SELECT count(*)::int AS value FROM store_link_accounts WHERE partner_id=$1', [partnerA]), 0);
      assert.equal(await call('SELECT count(*)::int AS value FROM store_link_accounts WHERE partner_id=$1', [partnerB]), 1);
      assert.equal(await call('SELECT user_id AS value FROM vendedores_parceiros WHERE id=$1', [partnerA]), seller);
      assert.deepEqual(await legacySnapshot(), baseline);
      await who(accountB);
      assert.equal((await call('SELECT store_link_report() AS value')).partner_id, partnerB);
      await who(legacy);
      assert.equal((await call('SELECT store_snapshot() AS value')).store.id, legacyStore);
    });
  } finally {
    await db.close();
  }
});
