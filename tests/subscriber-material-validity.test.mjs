import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { before, after, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import vm from "node:vm";
import ts from "typescript";

const db = new PGlite();
const migrationName = "20261208120000_subscriber_material_validity.sql";
const source = (name) => readFile(new URL(`../supabase/migrations/${name}`, import.meta.url), "utf8");
const uuid = (prefix, number) => `${prefix}0000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const user = (number) => uuid("0", number);
const company = (number) => uuid("1", number);
const material = (number) => uuid("2", number);
const outsider = user(90);
const admin = user(91);
const publicMaterialNumbers = [2, 4, 5, 6, 10, 18, 20];
const expectedPublicIds = publicMaterialNumbers.map(material).sort();
const fixtureMaterials = [
  // number, company, status, age in days
  [1, 1, "ativo", 90], [2, 2, "ativo", 90], [3, 3, "ativo", 90],
  [4, 4, "ativo", 90], [5, 5, "ativo", 90], [6, 6, "ativo", 90],
  [7, 7, "ativo", 90], [8, 8, "ativo", 90], [9, 9, "ativo", 90],
  [10, 1, "ativo", 5], [11, 2, "vendido", 90], [12, 2, "pausado", 90],
  [13, 2, "suspenso", 90], [14, 2, "em_revisao", 90],
  [15, 1, "expirado", 90], [16, 2, "expirado", 90], [17, 2, "arquivado", 90],
  [18, 3, "ativo", 5], [19, 10, "ativo", 90], [20, 11, "ativo", 90],
];
let migration;
let pauseMigration;
let normalizeStockSearch;
let stockSearchPattern;
let initialDates;

const query = async (sql, params = []) => (await db.query(sql, params)).rows;
const scalar = async (sql, params) => Object.values((await query(sql, params))[0])[0];
const ids = (rows, key = "id") => rows.map((row) => row[key]).sort();
async function scenario(run) {
  await db.exec("BEGIN");
  try { await run(); } finally { await db.exec("ROLLBACK"); }
}
async function become(uid, role = "authenticated") {
  await db.exec("SET LOCAL ROLE postgres");
  await db.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [uid || ""]);
  assert.ok(["postgres", "anon", "authenticated", "service_role"].includes(role));
  await db.exec(`SET LOCAL ROLE ${role}`);
}
const rejectRenewal = (uid, number, code = "23514") => assert.rejects(scenario(async () => {
  await become(uid);
  await db.query("SELECT public.renew_material($1)", [material(number)]);
}), (error) => error.code === code);
async function newPedido(uid = outsider, extra = {}) {
  const row = {
    user_id: uid, padrao: "Branco", fabricante: "Marca", espessura_mm: 18,
    comprimento_min_cm: 100, largura_min_cm: 50, latitude: 0, longitude: 0, ...extra,
  };
  const keys = Object.keys(row);
  return scalar(`INSERT INTO public.pedidos_material(${keys.join(",")})
    VALUES (${keys.map((_, index) => `$${index + 1}`).join(",")}) RETURNING id`, Object.values(row));
}

before(async () => {
  // Supabase infrastructure only; application schemas, policies and functions below
  // are loaded from real migrations, including plan usage and moderation guards.
  await db.exec(`
    CREATE ROLE authenticated NOLOGIN; CREATE ROLE anon NOLOGIN;
    CREATE ROLE service_role NOLOGIN BYPASSRLS;
    CREATE SCHEMA auth; CREATE SCHEMA storage;
    CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,raw_user_meta_data jsonb DEFAULT '{}');
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE TABLE storage.buckets(id text PRIMARY KEY, public boolean NOT NULL);
    INSERT INTO storage.buckets VALUES ('materiais',false);
    CREATE TABLE storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),bucket_id text,name text,owner uuid);
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    CREATE FUNCTION storage.foldername(text) RETURNS text[] LANGUAGE sql IMMUTABLE AS
      $$ SELECT string_to_array($1, '/') $$;
    GRANT USAGE ON SCHEMA public,auth,storage TO authenticated,anon,service_role;
    GRANT SELECT,INSERT,UPDATE,DELETE ON storage.objects TO authenticated,service_role;
    GRANT SELECT ON storage.objects TO anon;
  `);
  for (const name of [
    "20260612123614_8ad51b80-2abb-4dd2-8241-5b4beac29c61.sql",
    "20260612134721_946d9a63-931b-4600-8974-ba88e3299f7a.sql",
    "20260612160616_917766be-a6b1-4699-81f2-bb04d2d91ad4.sql",
    "20260616001006_9c0888ff-c2bf-44c7-a790-fc250625ce6c.sql",
    "20260618065136_420f294a-6c87-4004-98c6-2620d5f7dc44.sql",
    "20260618065830_fd4dcad7-0e44-49e4-9e2f-263dd8a20abb.sql",
    "20260621140950_9ecee62c-8a7f-47d9-9476-d64b6dc6986a.sql",
    "20260623160012_fc46f57b-eac2-404e-8330-f2bed8af2980.sql",
    "20260623171227_558e5f3b-5496-4df3-9adf-a4012e250a1b.sql",
    "20260623171743_a32b9780-047e-4e0c-89f6-67f334d4b466.sql",
    "20260713163000_plan_usage_30d_for_alerts_and_searches.sql",
    "20260830173000_expire_and_renew_materials.sql",
    "20260901200000_material_photo_thumbnails.sql",
    "20260919220000_protect_moderation.sql",
    "20261119140000_material_search_order.sql",
  ]) await db.exec(await source(name));
  await db.exec("ALTER TABLE public.pedidos_material ADD COLUMN medidas_invertiveis boolean NOT NULL DEFAULT false");
  // PGlite has no pg_cron extension. Scheduling alone is excluded; the real queue,
  // its RLS, notification functions and subsequent function migrations all run.
  const queueMigration = await source("20260830190000_prioritize_brilhante_match_notifications.sql");
  await db.exec(queueMigration.replace("CREATE EXTENSION IF NOT EXISTS pg_cron;", "").split("DO $$")[0]);
  for (const name of [
    "20260830213000_reduce_match_notification_delay_to_30_minutes.sql",
    "20260830230000_match_renewed_materials.sql",
    "20261024120000_fix_material_match_notifications.sql",
  ]) await db.exec(await source(name));
  await db.exec(`
    CREATE TRIGGER trg_match_materiais AFTER INSERT ON public.pedidos_material
      FOR EACH ROW EXECUTE FUNCTION public.match_materiais_on_pedido();
    GRANT SELECT ON public.materiais TO anon;
    INSERT INTO public.planos(slug,nome,preco,duracao_dias,max_anuncios,ativo)
      VALUES ('ultra','Brilhante',99,30,-1,true),('tx','TX legado',29,30,20,false);
    UPDATE public.planos SET max_anuncios=3 WHERE slug='free';
  `);
  for (const number of [...Array.from({ length: 11 }, (_, index) => index + 1), 90, 91]) {
    await db.query("INSERT INTO auth.users(id,email) VALUES ($1,$2)", [user(number), `${number}@example.test`]);
    await db.query(`UPDATE public.empresas SET id=$1,status='ativa',onboarded=true,latitude=0,longitude=0
      WHERE owner_id=$2`, [company(number), user(number)]);
  }
  await db.exec(`
    INSERT INTO public.user_roles(user_id,role) VALUES ('${admin}','admin');
    UPDATE public.empresas SET plano_id=(SELECT id FROM planos WHERE slug='ultra'),plano='ultra',
      plano_vencimento=now()+interval '10 days' WHERE id IN ('${company(2)}','${company(3)}','${company(7)}','${company(8)}','${company(9)}');
    UPDATE public.empresas SET plano_vencimento=now()-interval '1 second' WHERE id='${company(3)}';
    UPDATE public.empresas SET plano_id=null,plano='Brilhante',plano_vencimento=null WHERE id='${company(4)}';
    UPDATE public.empresas SET plano_id=(SELECT id FROM planos WHERE slug='tx'),plano='tx',plano_vencimento=now()+interval '10 days' WHERE id='${company(5)}';
    UPDATE public.empresas SET plano_id=(SELECT id FROM planos WHERE slug='premium'),plano='premium',plano_vencimento=null WHERE id='${company(6)}';
    UPDATE public.empresas SET status='bloqueada' WHERE id='${company(7)}';
    UPDATE public.empresas SET status='suspensa' WHERE id='${company(8)}';
    UPDATE public.empresas SET status='pendente' WHERE id='${company(9)}';
    UPDATE public.empresas SET plano='ultra' WHERE id='${company(10)}';
    UPDATE public.empresas SET plano_id=null,plano='pReMiUm',plano_vencimento=null WHERE id='${company(11)}';
  `);
  for (const [number, companyNumber, status, age] of fixtureMaterials) {
    await db.query(`INSERT INTO public.materiais(id,empresa_id,padrao,fabricante,espessura_mm,
      comprimento_cm,largura_cm,preco,status,created_at,latitude,longitude)
      VALUES ($1,$2,'Branco','Marca',18,100,50,$3,$4,now()-$5::integer*interval '1 day',0,0)`,
    [material(number), company(companyNumber), number, status, age]);
  }
  await db.exec(await source("20260616001017_fe85f662-deed-4a85-9cfb-560b8eb54589.sql"));
  initialDates = await query("SELECT id,status,created_at,updated_at FROM public.materiais ORDER BY id");
  migration = await source(migrationName);
  await db.exec(migration);
  pauseMigration = await source("20261208130000_pause_stock_materials.sql");
  await db.exec(pauseMigration);
  const helperExports = {};
  vm.runInNewContext(ts.transpileModule(
    await readFile(new URL("../src/lib/stock-search.ts", import.meta.url), "utf8"),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
  ).outputText, { exports: helperExports });
  ({ normalizeStockSearch, stockSearchPattern } = helperExports);
});
after(async () => { await db.close(); });

test("installation preserves every material date/status and sends no notifications", async () => {
  assert.deepEqual(await query("SELECT id,status,created_at,updated_at FROM public.materiais ORDER BY id"), initialDates);
  assert.equal(await scalar("SELECT count(*)::int FROM public.notificacoes"), 0);
  assert.equal(await scalar("SELECT count(*)::int FROM public.match_notifications_queue"), 0);
});

test("subscription eligibility includes active, manual, legacy and inactive-for-sale plans only", () => scenario(async () => {
  const expected = [false, true, false, true, true, true, false, false, false, false, true];
  for (let index = 0; index < expected.length; index += 1) {
    assert.equal(await scalar("SELECT public.company_has_active_subscription($1)", [company(index + 1)]), expected[index], `company ${index + 1}`);
  }
  assert.equal(await scalar("SELECT public.company_has_active_subscription($1)", [company(999)]), false);
  await db.query("UPDATE public.empresas SET plano_vencimento=now() WHERE id=$1", [company(2)]);
  assert.equal(await scalar("SELECT public.company_has_active_subscription($1)", [company(2)]), false);
  const meta = await query(`SELECT prosecdef,provolatile FROM pg_proc
    WHERE oid='public.company_has_active_subscription(uuid)'::regprocedure`);
  assert.deepEqual(meta, [{ prosecdef: true, provolatile: "s" }]);
}));

test("the exact 30-day boundary expires Free while an active subscription remains valid", () => scenario(async () => {
  for (const [number, expected] of [[1, false], [2, true]]) {
    assert.equal(await scalar("SELECT public.material_within_validity($1, now()-interval '30 days')", [company(number)]), expected);
  }
  assert.equal(await scalar("SELECT public.material_within_validity($1,now()-interval '30 days'+interval '1 second')", [company(1)]), true);
  assert.equal(await scalar("SELECT public.material_within_validity($1,now()-interval '30 days'-interval '1 second')", [company(1)]), false);
}));

for (const [label, uid, role] of [["anonymous", null, "anon"], ["other authenticated user", outsider, "authenticated"]]) {
  test(`${label} sees old paid and recent Free ads but no expired or moderated materials`, () => scenario(async () => {
    await become(uid, role);
    assert.deepEqual(ids(await query("SELECT id FROM public.materiais")), expectedPublicIds);
    assert.deepEqual(ids(await query("SELECT id FROM public.materiais m WHERE public.material_is_current(m)")), expectedPublicIds);
  }));
}

test("owners and administrators retain complete inventory visibility", () => scenario(async () => {
  for (const number of [1, 2]) {
    await become(user(number));
    const expected = fixtureMaterials.filter((row) => row[1] === number).map((row) => material(row[0])).sort();
    assert.deepEqual(ids(await query("SELECT id FROM public.materiais WHERE empresa_id=$1", [company(number)])), expected);
    assert.deepEqual(ids(await query("SELECT id FROM public.materiais m WHERE public.material_is_current(m)")), expectedPublicIds);
  }
  await become(admin);
  assert.equal((await query("SELECT id FROM public.materiais")).length, fixtureMaterials.length);
}));

for (const [label, uid, role] of [["visitor", null, "anon"], ["owner", user(1), "authenticated"], ["admin", admin, "authenticated"]]) {
  test(`Home and ordered search filter validity even for ${label}`, () => scenario(async () => {
    await become(uid, role);
    const home = await query("SELECT * FROM public.materiais_perto_de_voce(NULL::float8,NULL::float8,100,999999::float8,'seed'::text)");
    assert.deepEqual(ids(home), expectedPublicIds);
    const fourArgumentHome = await query("SELECT * FROM public.materiais_perto_de_voce(NULL::float8,NULL::float8,100,999999::float8)");
    assert.deepEqual(ids(fourArgumentHome), expectedPublicIds);
    for (const order of ["preco", "distancia"]) {
      assert.deepEqual(ids(await query("SELECT * FROM public.material_search_order($1,_radius=>0)", [order])), expectedPublicIds);
    }
    assert.equal((await query("SELECT * FROM public.material_search_order('preco',_thickness=>ARRAY[25]::numeric[])")).length, 0);
    const oldHome = await query("SELECT * FROM public.materiais_perto_de_voce(NULL::float8,NULL::float8,100)");
    assert.deepEqual(ids(oldHome), expectedPublicIds);
  }));
}

test("downgrade changes public eligibility immediately without changing the material's age or status", () => scenario(async () => {
  const before = await query("SELECT created_at,updated_at,status FROM public.materiais WHERE id=$1", [material(2)]);
  await db.query("UPDATE public.empresas SET plano_id=(SELECT id FROM planos WHERE slug='free'),plano='free',plano_vencimento=null WHERE id=$1", [company(2)]);
  assert.deepEqual(await query("SELECT created_at,updated_at,status FROM public.materiais WHERE id=$1", [material(2)]), before);
  await become(outsider);
  assert.equal((await query("SELECT id FROM public.materiais WHERE id=$1", [material(2)])).length, 0);
  await become(user(2));
  assert.equal((await query("SELECT id FROM public.materiais WHERE id=$1", [material(2)])).length, 1);
}));

test("expiration maintenance skips subscribers and preserves the existing alert cycle", () => scenario(async () => {
  await db.query("INSERT INTO public.alertas(user_id,ativo,created_at) VALUES ($1,true,now()-interval '31 days')", [user(1)]);
  const result = await scalar("SELECT public.expirar_ciclo_30d()");
  assert.equal(result.anuncios_expirados, 6);
  assert.equal(result.alertas_expirados, 1);
  for (const number of [2, 4, 5, 6, 10, 18, 20]) {
    assert.equal(await scalar("SELECT status FROM public.materiais WHERE id=$1", [material(number)]), "ativo");
  }
  for (const number of [1, 3, 7, 8, 9, 19]) {
    assert.equal(await scalar("SELECT status FROM public.materiais WHERE id=$1", [material(number)]), "expirado");
  }
  assert.deepEqual(await query("SELECT id,created_at FROM public.materiais ORDER BY id"), initialDates.map(({ id, created_at }) => ({ id, created_at })));
}));

for (const [label, number, ownerNumber] of [["virtually expired Free", 1, 1], ["physically expired Free", 15, 1], ["physically expired paid", 16, 2]]) {
  test(`the owner can manually renew a ${label} material`, () => scenario(async () => {
    await become(user(ownerNumber));
    const result = await scalar("SELECT public.renew_material($1)", [material(number)]);
    assert.equal(result.ok, true);
    assert.deepEqual(await query("SELECT status,created_at=now() AS new_date,updated_at=now() AS updated FROM public.materiais WHERE id=$1", [material(number)]),
      [{ status: "ativo", new_date: true, updated: true }]);
  }));
}
for (const number of [2, 10, 11, 12, 13, 14, 17]) {
  test(`renewal rejects a current or unavailable material ${number}`, () => rejectRenewal(user(number === 10 ? 1 : 2), number));
}
test("renewal rejects a non-owner", () => rejectRenewal(outsider, 1, "42501"));
for (const number of [7, 8]) {
  test(`renewal cannot bypass blocked/suspended company ${number}`, () => rejectRenewal(user(number), number, "42501"));
}
test("renewal respects the real 30-day plan usage limit including sold ads", async () => {
  await assert.rejects(scenario(async () => {
    await db.query(`INSERT INTO public.materiais(empresa_id,padrao,espessura_mm,comprimento_cm,largura_cm,preco,status)
      VALUES ($1,'Other',18,100,50,10,'vendido'),($1,'Other',18,100,50,10,'ativo')`, [company(1)]);
    await become(user(1));
    assert.equal((await scalar("SELECT public.get_user_plan_status($1)", [user(1)])).uso.anuncios, 3);
    await db.query("SELECT public.renew_material($1)", [material(1)]);
  }), (error) => error.code === "23514" && error.message.includes("Limite"));
});

test("new automatic searches match old paid materials while preserving the 30-minute delay", () => scenario(async () => {
  await newPedido();
  assert.deepEqual(ids(await query("SELECT material_id FROM public.match_notifications_queue"), "material_id"), expectedPublicIds);
  assert.equal(await scalar("SELECT bool_and(deliver_at=created_at+interval '30 minutes') FROM public.match_notifications_queue"), true);
  assert.equal(await scalar("SELECT count(*)::int FROM public.notificacoes"), 0);
  assert.equal(await scalar("SELECT public.release_due_match_notifications()"), 0);
  await db.exec("UPDATE public.match_notifications_queue SET deliver_at=now()-interval '1 second'");
  assert.equal(await scalar("SELECT public.release_due_match_notifications()"), expectedPublicIds.length);
  assert.deepEqual(ids(await query("SELECT material_id FROM public.notificacoes"), "material_id"), expectedPublicIds);
  assert.equal(await scalar("SELECT public.release_due_match_notifications()"), 0);
}));

test("delivery rechecks plan expiry, material status and canceled searches", () => scenario(async () => {
  const pedido = await newPedido();
  await db.query("UPDATE public.empresas SET plano_vencimento=now()-interval '1 second' WHERE id=$1", [company(2)]);
  await db.query("UPDATE public.materiais SET status='vendido' WHERE id=$1", [material(4)]);
  await db.exec("UPDATE public.match_notifications_queue SET deliver_at=now()");
  assert.equal(await scalar("SELECT public.release_due_match_notifications()"), expectedPublicIds.length - 2);
  const delivered = ids(await query("SELECT material_id FROM public.notificacoes"), "material_id");
  assert.ok(!delivered.includes(material(2)) && !delivered.includes(material(4)));
  await db.exec("DELETE FROM public.notificacoes");
  const another = await newPedido();
  assert.notEqual(another, pedido);
  await db.query("UPDATE public.pedidos_material SET status='cancelado' WHERE id=$1", [another]);
  await db.exec("UPDATE public.match_notifications_queue SET deliver_at=now()");
  assert.equal(await scalar("SELECT public.release_due_match_notifications()"), 0);
}));

test("paid buyers receive immediate matches and edits to valid paid ads do not resend", () => scenario(async () => {
  const buyerNumber = 90;
  await db.query("UPDATE public.empresas SET plano_id=(SELECT id FROM planos WHERE slug='ultra'),plano='ultra' WHERE id=$1", [company(buyerNumber)]);
  await newPedido(user(buyerNumber));
  assert.deepEqual(ids(await query("SELECT material_id FROM public.notificacoes"), "material_id"), expectedPublicIds);
  assert.equal(await scalar("SELECT count(*)::int FROM public.match_notifications_queue"), 0);
  await db.query("UPDATE public.materiais SET created_at=now(),status='ativo' WHERE id=$1", [material(2)]);
  assert.equal(await scalar("SELECT count(*)::int FROM public.notificacoes"), expectedPublicIds.length);
}));

test("notification matching keeps size, pattern, manufacturer, radius and ownership filters", () => scenario(async () => {
  for (const extra of [
    { comprimento_min_cm: 101 }, { largura_min_cm: 51 }, { espessura_mm: 25 },
    { padrao: "Preto" }, { fabricante: "Outra" }, { latitude: 30, longitude: 30 },
    { status: "cancelado" },
  ]) await newPedido(outsider, extra);
  assert.equal(await scalar("SELECT count(*)::int FROM public.match_notifications_queue"), 0);
  await newPedido(user(2));
  assert.ok(!ids(await query("SELECT material_id FROM public.notificacoes"), "material_id").includes(material(2)));
}));

const setPaused = (number, paused) => scalar("SELECT public.set_my_material_paused($1,$2)", [material(number), paused]);
async function expectPauseRejection(number, paused, code) {
  const before = await query("SELECT id,status,created_at,updated_at FROM public.materiais WHERE id=$1", [material(number)]);
  await db.exec("SAVEPOINT rejected_pause_transition");
  await assert.rejects(setPaused(number, paused), (error) => error.code === code);
  await db.exec("ROLLBACK TO SAVEPOINT rejected_pause_transition");
  assert.deepEqual(await query("SELECT id,status,created_at,updated_at FROM public.materiais WHERE id=$1", [material(number)]), before);
}

test("pausing hides the material everywhere public while preserving its stock row, age and photos", () => scenario(async () => {
  await db.query("INSERT INTO public.fotos_materiais(material_id,url) VALUES ($1,'company/material/real-photo.jpg')", [material(10)]);
  const photosBefore = await query("SELECT * FROM public.fotos_materiais WHERE material_id=$1", [material(10)]);
  const dateBefore = await scalar("SELECT created_at FROM public.materiais WHERE id=$1", [material(10)]);
  await become(user(1));
  assert.deepEqual(await setPaused(10, true), { ok: true, status: "pausado", renewed: false });
  assert.deepEqual(await query("SELECT id FROM public.materiais WHERE empresa_id=$1 AND status='pausado'", [company(1)]), [{ id: material(10) }]);
  assert.deepEqual(await scalar("SELECT created_at FROM public.materiais WHERE id=$1", [material(10)]), dateBefore);
  assert.deepEqual(await query("SELECT * FROM public.fotos_materiais WHERE material_id=$1", [material(10)]), photosBefore);
  for (const [uid, role] of [[outsider, "authenticated"], [null, "anon"]]) {
    await become(uid, role);
    assert.equal((await query("SELECT id FROM public.materiais WHERE id=$1", [material(10)])).length, 0);
    for (const rows of [
      await query("SELECT * FROM public.material_search_order('preco',_radius=>0)"),
      await query("SELECT * FROM public.materiais_perto_de_voce(NULL::float8,NULL::float8,100,999999::float8,'')"),
      await query("SELECT * FROM public.materiais_perto_de_voce(NULL::float8,NULL::float8,100)"),
    ]) assert.ok(!ids(rows).includes(material(10)));
  }
  await become(admin);
  assert.equal(await scalar("SELECT status FROM public.materiais WHERE id=$1", [material(10)]), "pausado");
}));

for (const number of [1, 15]) {
  test(`expired material ${number} can be paused without restarting its publication cycle`, () => scenario(async () => {
    const dateBefore = await scalar("SELECT created_at FROM public.materiais WHERE id=$1", [material(number)]);
    await become(user(1));
    assert.deepEqual(await setPaused(number, true), { ok: true, status: "pausado", renewed: false });
    const once = await query("SELECT status,created_at,updated_at FROM public.materiais WHERE id=$1", [material(number)]);
    assert.deepEqual(once[0].created_at, dateBefore);
    assert.deepEqual(await setPaused(number, true), { ok: true, status: "pausado", renewed: false });
    assert.deepEqual(await query("SELECT status,created_at,updated_at FROM public.materiais WHERE id=$1", [material(number)]), once);
  }));
}

for (const [number, ownerNumber, renewed] of [[10, 1, false], [1, 1, true], [2, 2, false]]) {
  test(`resuming material ${number} ${renewed ? "renews an expired Free cycle" : "preserves the valid original cycle"}`, () => scenario(async () => {
    const dateBefore = await scalar("SELECT created_at FROM public.materiais WHERE id=$1", [material(number)]);
    await become(user(ownerNumber));
    await setPaused(number, true);
    assert.deepEqual(await setPaused(number, false), { ok: true, status: "ativo", renewed });
    if (renewed) {
      assert.equal(await scalar("SELECT created_at=now() FROM public.materiais WHERE id=$1", [material(number)]), true);
    } else {
      assert.deepEqual(await scalar("SELECT created_at FROM public.materiais WHERE id=$1", [material(number)]), dateBefore);
    }
    await become(outsider);
    assert.equal((await query("SELECT id FROM public.materiais WHERE id=$1", [material(number)])).length, 1);
  }));
}

for (const number of [1, 10]) {
  test(`resuming material ${number} checks quota and preserves the paused row when quota is full`, () => scenario(async () => {
    await become(user(1));
    await setPaused(number, true);
    await become(null, "postgres");
    await db.query(`INSERT INTO public.materiais(empresa_id,padrao,espessura_mm,comprimento_cm,largura_cm,preco,status)
      SELECT $1,'Quota filler',18,100,50,10,'vendido' FROM generate_series(1,3)`, [company(1)]);
    await become(user(1));
    assert.ok((await scalar("SELECT public.get_user_plan_status($1)", [user(1)])).uso.anuncios >= 3);
    await expectPauseRejection(number, false, "23514");
    assert.equal(await scalar("SELECT status FROM public.materiais WHERE id=$1", [material(number)]), "pausado");
  }));
}

for (const [label, uid] of [["another user", outsider], ["an administrator who is not the owner", admin]]) {
  test(`${label} cannot pause or resume someone else's material`, () => scenario(async () => {
    await become(uid);
    await expectPauseRejection(2, true, "42501");
    await expectPauseRejection(12, false, "42501");
  }));
}
for (const number of [7, 8, 9]) {
  test(`company ${number} must be active before resuming`, () => scenario(async () => {
    await db.query("UPDATE public.materiais SET status='pausado' WHERE id=$1", [material(number)]);
    await become(user(number));
    await expectPauseRejection(number, false, "42501");
  }));
}
for (const number of [11, 13, 14, 17]) {
  test(`pause/resume cannot bypass the unavailable status of material ${number}`, () => scenario(async () => {
    await become(user(2));
    await expectPauseRejection(number, true, "23514");
    await expectPauseRejection(number, false, "23514");
  }));
}
test("resume rejects active and expired materials instead of silently publishing them", () => scenario(async () => {
  await become(user(1));
  await expectPauseRejection(10, false, "23514");
  await expectPauseRejection(15, false, "23514");
}));
test("pause RPC rejects missing authentication and null arguments", () => scenario(async () => {
  await become(null);
  await expectPauseRejection(10, true, "42501");
  await become(user(1));
  for (const params of [[material(10), null], [null, true]]) {
    await db.exec("SAVEPOINT invalid_pause_argument");
    await assert.rejects(db.query("SELECT public.set_my_material_paused($1,$2)", params), (error) => error.code === "22023");
    await db.exec("ROLLBACK TO SAVEPOINT invalid_pause_argument");
  }
  assert.equal(await scalar("SELECT has_function_privilege('anon','public.set_my_material_paused(uuid,boolean)','EXECUTE')"), false);
}));

test("returning to the same cycle sends no duplicate pedido or legacy alerta notification", () => scenario(async () => {
  await db.query("UPDATE public.empresas SET plano_id=(SELECT id FROM planos WHERE slug='ultra'),plano='ultra' WHERE id=$1", [company(90)]);
  await newPedido();
  await db.query("INSERT INTO public.alertas(user_id,padrao,fabricante,espessura_mm) VALUES ($1,'Branco','Marca',18)", [outsider]);
  const before = await query("SELECT * FROM public.notificacoes ORDER BY id");
  for (const [number, ownerNumber] of [[10, 1], [2, 2]]) {
    await become(user(ownerNumber));
    await setPaused(number, true);
    assert.equal((await setPaused(number, false)).renewed, false);
  }
  await become(null, "postgres");
  assert.deepEqual(await query("SELECT * FROM public.notificacoes ORDER BY id"), before);
  assert.equal(await scalar("SELECT count(*)::int FROM public.match_notifications_queue"), 0);
}));

test("a real Free renewal on resume still notifies both pedido and legacy alerta watchers once", () => scenario(async () => {
  await db.query("UPDATE public.empresas SET plano_id=(SELECT id FROM planos WHERE slug='ultra'),plano='ultra' WHERE id=$1", [company(90)]);
  await newPedido();
  await db.query("INSERT INTO public.alertas(user_id,padrao,fabricante,espessura_mm) VALUES ($1,'Branco','Marca',18)", [outsider]);
  assert.equal(await scalar("SELECT count(*)::int FROM public.notificacoes WHERE material_id=$1", [material(1)]), 0);
  await become(user(1));
  await setPaused(1, true);
  assert.equal((await setPaused(1, false)).renewed, true);
  await become(null, "postgres");
  assert.deepEqual(await query("SELECT tipo,count(*)::int AS count FROM public.notificacoes WHERE material_id=$1 GROUP BY tipo ORDER BY tipo", [material(1)]),
    [{ tipo: "match_alerta", count: 1 }, { tipo: "match_comprador", count: 1 }]);
  await become(user(1));
  await setPaused(1, true);
  assert.equal((await setPaused(1, false)).renewed, false);
  await become(null, "postgres");
  assert.equal(await scalar("SELECT count(*)::int FROM public.notificacoes WHERE material_id=$1", [material(1)]), 2);
}));

test("stock search normalizes ASCII, accents, decomposed Unicode and whitespace without changing stored names", () => scenario(async () => {
  for (const name of ["ALAMO CRISTAL", "Álamo Cristál", "Álamo Cristál".normalize("NFD"), "  Álamo\t\n  Cristál "]) {
    await db.query("UPDATE public.materiais SET padrao=$1,fabricante=$2 WHERE id=$3", [name, "EUCÁTEX", material(10)]);
    await become(user(1));
    assert.equal(await scalar("SELECT public.stock_search_text(m) FROM public.materiais m WHERE id=$1", [material(10)]), "alamo cristal eucatex");
    assert.equal(await scalar("SELECT padrao FROM public.materiais WHERE id=$1", [material(10)]), name);
    assert.equal(normalizeStockSearch(`${name} EUCÁTEX`), "alamo cristal eucatex");
    assert.deepEqual(ids(await query("SELECT id FROM public.materiais m WHERE empresa_id=$1 AND public.stock_search_text(m) ~* $2", [company(1), stockSearchPattern("  CRISTÁL  Eucátex  ")])), [material(10)]);
    await become(null, "postgres");
  }
  await db.query("UPDATE public.materiais SET fabricante=null,padrao='Branco' WHERE id=$1", [material(10)]);
  assert.equal(await scalar("SELECT public.stock_search_text(m) FROM public.materiais m WHERE id=$1", [material(10)]), "branco");
}));

test("the frontend search helper treats symbols literally through the PostgreSQL imatch operator", () => scenario(async () => {
  const name = "Padrão (A)+[B]{2}? C.D|E^F$ G\\H * 100% _";
  await db.query("UPDATE public.materiais SET padrao=$1,fabricante='Duratéx' WHERE id=$2", [name, material(1)]);
  await db.query("UPDATE public.materiais SET padrao='Padrao AAABB CxDEFGH 100x X',fabricante='Duratex' WHERE id=$1", [material(10)]);
  await become(user(1));
  assert.equal(await scalar("SELECT public.stock_search_text(m) FROM public.materiais m WHERE id=$1", [material(1)]), "padrao (a)+[b]{2}? c.d|e^f$ g\\h * 100% _ duratex");
  // PostgREST imatch maps directly to ~*. Parameters retain literal punctuation;
  // unlike ilike, this operator does not convert an asterisk into a wildcard.
  for (const term of ["(A)", "+", "[B]", "{2}", "?", "C.D", "|", "^F$", "G\\H", "*", "100%", "_"]) {
    assert.deepEqual(ids(await query("SELECT id FROM public.materiais m WHERE empresa_id=$1 AND public.stock_search_text(m) ~* $2", [company(1), stockSearchPattern(term)])), [material(1)], term);
  }
  assert.equal((await query("SELECT id FROM public.materiais m WHERE empresa_id=$1 AND public.stock_search_text(m) ~* $2", [company(1), stockSearchPattern("x' OR true --")])).length, 0);
  assert.equal(await scalar("SELECT has_function_privilege('anon','public.stock_search_text(public.materiais)','EXECUTE')"), false);
}));

test("maintenance remains private and reapplying the migration preserves data and pending notifications", async () => {
  for (const signature of ["public.expirar_ciclo_30d()", "public.release_due_match_notifications()", "public.match_materiais_on_pedido()", "public.match_pedidos_on_material()"]) {
    for (const role of ["anon", "authenticated"]) {
      assert.equal(await scalar("SELECT has_function_privilege($1,$2,'EXECUTE')", [role, signature]), false);
    }
  }
  await newPedido();
  const before = await query("SELECT id,status,created_at,updated_at FROM public.materiais ORDER BY id");
  const pending = await query("SELECT * FROM public.match_notifications_queue ORDER BY id");
  assert.equal(pending.length, expectedPublicIds.length);
  await db.exec(migration);
  await db.exec(pauseMigration);
  assert.deepEqual(await query("SELECT id,status,created_at,updated_at FROM public.materiais ORDER BY id"), before);
  assert.deepEqual(await query("SELECT * FROM public.match_notifications_queue ORDER BY id"), pending);
  assert.equal(await scalar("SELECT count(*)::int FROM public.notificacoes"), 0);
});
