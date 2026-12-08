import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const adminId = "00000000-0000-4000-8000-0000000000ab";
const newUserId = "10000000-0000-4000-8000-000000000001";
const existingUserId = "10000000-0000-4000-8000-000000000002";
const partnerId = "20000000-0000-4000-8000-0000000000cd";
const otherPartnerId = "20000000-0000-4000-8000-000000000002";
const password = "Only-for-tests-123!";
const token = "test-jwt-never-log-this";
const serviceSecret = "test-service-key-never-log-this";
const privateError = { code: "P0001", message: "private SQL and credentials", details: "secret table detail" };
const defaults = { action: "create", partner_id: partnerId, email: "link@lojista.invalid", password };
const source = readFileSync(new URL("../supabase/functions/store-link-admin/index.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const copy = (value) => structuredClone(value);

async function invoke(input = {}, options = {}) {
  let handler;
  const calls = [];
  const logs = [];
  const client = {
    auth: {
      async getUser(jwt) {
        calls.push(["getUser", jwt]);
        if (options.authThrows) throw privateError;
        return {
          data: { user: Object.hasOwn(options, "authUser") ? options.authUser : { id: adminId } },
          error: options.authError ?? null,
        };
      },
      admin: {
        async createUser(value) {
          calls.push(["createUser", copy(value)]);
          if (options.createThrows) throw privateError;
          return {
            data: { user: Object.hasOwn(options, "createdUser") ? options.createdUser : { id: newUserId } },
            error: options.createError ?? null,
          };
        },
        async deleteUser(id) {
          calls.push(["deleteUser", id]);
          if (options.cleanupThrows) throw privateError;
          return { error: options.cleanupError ?? null };
        },
        async updateUserById(id, value) {
          calls.push(["updateUserById", id, copy(value)]);
          if (options.resetThrows) throw privateError;
          return { error: options.resetError ?? null };
        },
      },
    },
    from(table) {
      assert.equal(table, "user_roles", "the endpoint must not read or modify seller ownership or store rows directly");
      const filters = {};
      const builder = {
        select(columns) { assert.equal(columns, "role"); return builder; },
        eq(key, value) { filters[key] = value; return builder; },
        async maybeSingle() {
          calls.push(["roles", copy(filters)]);
          if (options.roleThrows) throw privateError;
          return {
            data: Object.hasOwn(options, "role") ? options.role : { role: "admin" },
            error: options.roleError ?? null,
          };
        },
      };
      return builder;
    },
    async rpc(name, args) {
      calls.push(["rpc", name, copy(args)]);
      if (name === "store_link_provision") {
        if (options.provisionThrows) throw privateError;
        return {
          data: Object.hasOwn(options, "provisionResult") ? options.provisionResult : partnerId,
          error: options.provisionError ?? null,
        };
      }
      assert.equal(name, "store_link_account_target");
      if (options.targetThrows) throw privateError;
      return {
        data: Object.hasOwn(options, "target") ? options.target : existingUserId,
        error: options.targetError ?? null,
      };
    },
  };
  vm.runInNewContext(outputText, {
    exports: {}, Response, TextDecoder,
    console: { error: (...args) => logs.push(copy(args)) },
    Deno: {
      env: { get: (name) => options.missingConfig ? undefined : name === "SUPABASE_URL" ? "https://local.test" : serviceSecret },
      serve: (callback) => { handler = callback; },
    },
    require: () => ({ createClient(url, secret, config) {
      assert.equal(url, "https://local.test");
      assert.equal(secret, serviceSecret);
      assert.deepEqual(copy(config), { auth: { persistSession: false, autoRefreshToken: false } });
      return client;
    } }),
  });
  const payload = Object.hasOwn(options, "payload") ? options.payload : { ...defaults, ...input };
  const method = options.method ?? "POST";
  const headers = { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...options.headers };
  if (options.noAuthorization) delete headers.Authorization;
  const request = new Request("https://local.test/store-link-admin", {
    method, headers,
    body: ["GET", "HEAD", "OPTIONS"].includes(method) ? undefined : options.rawBody ?? JSON.stringify(payload),
  });
  const response = await handler(request);
  const text = await response.text();
  const body = response.headers.get("Content-Type")?.includes("application/json") ? JSON.parse(text) : text;
  return { status: response.status, headers: response.headers, body, calls, logs };
}
const mutations = (result) => result.calls.filter(([name]) => ["createUser", "deleteUser", "updateUserById", "rpc"].includes(name));
const resetInput = { action: "reset_password", email: undefined };
function assertNoSecrets(result) {
  const serialized = JSON.stringify({ body: result.body, logs: result.logs });
  for (const secret of [password, token, serviceSecret, privateError.message, privateError.details]) {
    assert.equal(serialized.includes(secret), false, `leaked ${secret}`);
  }
}

test("preflight and unsupported methods never authenticate or mutate accounts", async () => {
  const preflight = await invoke({}, { method: "OPTIONS", noAuthorization: true, missingConfig: true });
  assert.equal(preflight.status, 200);
  assert.equal(preflight.headers.get("Access-Control-Allow-Methods"), "POST, OPTIONS");
  assert.deepEqual(preflight.calls, []);
  const get = await invoke({}, { method: "GET", missingConfig: true });
  assert.equal(get.status, 405);
  assert.deepEqual(get.calls, []);
});

test("missing, malformed and invalid sessions fail before role or account operations", async () => {
  for (const options of [
    { noAuthorization: true }, { headers: { Authorization: "Basic token" } },
    { headers: { Authorization: "Bearer " } }, { headers: { Authorization: "Bearer two tokens" } },
    { authUser: null }, { authUser: { id: "malformed" } }, { authError: privateError },
  ]) {
    const result = await invoke({}, options);
    assert.equal(result.status, 401);
    assert.deepEqual(mutations(result), []);
    assert.equal(result.calls.some(([name]) => name === "roles"), false);
    assertNoSecrets(result);
  }
});

test("administrator role is checked for the authenticated actor and fails closed", async () => {
  for (const options of [{ role: null }, { role: { role: "store_partner" } }, { roleError: privateError }]) {
    const result = await invoke({}, options);
    assert.equal(result.status, 403);
    assert.deepEqual(result.calls, [["getUser", token], ["roles", { user_id: adminId, role: "admin" }]]);
    assert.deepEqual(mutations(result), []);
  }
  for (const options of [{ authThrows: true }, { roleThrows: true }, { missingConfig: true }]) {
    const result = await invoke({}, options);
    assert.ok(result.status >= 400);
    assert.deepEqual(mutations(result), []);
    assertNoSecrets(result);
  }
});

test("JSON shape, encoding, content type and body size are validated before account mutations", async () => {
  for (const options of [
    { rawBody: "{" }, { rawBody: "" }, { payload: null }, { payload: [] }, { payload: "create" },
    { headers: { "Content-Type": "text/plain" } },
    { rawBody: JSON.stringify({ ...defaults, password: "é".repeat(2100) }) },
  ]) {
    const result = await invoke({}, options);
    assert.ok([400, 413, 415].includes(result.status));
    assert.deepEqual(mutations(result), []);
  }
});

test("invalid actions, IDs, extra ownership fields and credential lengths are rejected", async () => {
  for (const input of [
    { action: "delete_user" }, { partner_id: "missing" }, { partner_id: "-".repeat(36) },
    { partner_id: null }, { partner_id: otherPartnerId + "x" },
    { password: "short" }, { password: "x".repeat(129) }, { password: null },
    { email: "not-an-email" }, { email: "name@localhost" }, { email: "a b@example.test" },
    { email: `${"x".repeat(65)}@example.test` }, { email: `${"x".repeat(250)}@example.test` },
    { email: ".bad@example.test" }, { email: "bad..name@example.test" },
    { user_id: existingUserId }, { existing_user_id: existingUserId }, { name: "Unexpected new partner" },
  ]) {
    const result = await invoke(input);
    assert.equal(result.status, 400);
    assert.deepEqual(mutations(result), []);
  }
});

test("create confirms a new isolated account and provisions exactly the requested existing link", async () => {
  const result = await invoke({ email: "  LINK@LOJISTA.INVALID  ", partner_id: partnerId.toUpperCase() });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { ok: true, partner_id: partnerId });
  assert.deepEqual(mutations(result), [
    ["createUser", { email: "link@lojista.invalid", password, email_confirm: true,
      app_metadata: { store_provisioning: true, store_link_provisioning: true } }],
    ["rpc", "store_link_provision", { _partner: partnerId, _user: newUserId, _login: "link@lojista.invalid" }],
  ]);
  assertNoSecrets(result);
});

test("password boundary lengths are accepted without trimming their value", async () => {
  for (const value of [" ".repeat(12), "x".repeat(128)]) {
    const result = await invoke({ password: value });
    assert.equal(result.status, 200);
    assert.equal(mutations(result)[0][1].password, value);
  }
});

test("duplicate credentials never attach, reset or delete a pre-existing account", async () => {
  for (const code of ["email_exists", "user_already_exists"]) {
    const result = await invoke({}, { createError: { ...privateError, code }, createdUser: { id: existingUserId } });
    assert.equal(result.status, 409);
    assert.deepEqual(mutations(result).map(([name]) => name), ["createUser"]);
    assertNoSecrets(result);
  }
});

test("failed or unconfirmed creation never uses RPCs or cleans up an unproven account", async () => {
  for (const options of [
    { createError: privateError }, { createThrows: true }, { createdUser: null },
    { createdUser: { id: "invalid" } }, { createdUser: { id: adminId.toUpperCase() } },
  ]) {
    const result = await invoke({}, options);
    assert.ok(result.status >= 400);
    assert.deepEqual(mutations(result).map(([name]) => name), ["createUser"]);
    assertNoSecrets(result);
  }
});

for (const [label, options] of [
  ["RPC error", { provisionError: privateError }],
  ["RPC exception", { provisionThrows: true }],
  ["missing return value", { provisionResult: null }],
  ["invalid return value", { provisionResult: {} }],
  ["a different link returned", { provisionResult: otherPartnerId }],
]) {
  test(`${label} removes only the user created in this request`, async () => {
    const result = await invoke({}, options);
    assert.equal(result.status, 400);
    assert.deepEqual(mutations(result).map(([name]) => name), ["createUser", "rpc", "deleteUser"]);
    assert.deepEqual(mutations(result).at(-1), ["deleteUser", newUserId]);
    assert.equal(result.body.cleanup_pending, undefined);
    assert.match(result.body.error, /recém-criado foi removido/);
    assertNoSecrets(result);
  });
}

test("an already-linked partner is reported without exposing SQL details", async () => {
  const result = await invoke({}, { provisionError: { ...privateError, code: "23505" } });
  assert.equal(result.status, 409);
  assert.deepEqual(mutations(result).at(-1), ["deleteUser", newUserId]);
  assertNoSecrets(result);
});

for (const options of [{ cleanupError: privateError }, { cleanupThrows: true }]) {
  test("failed cleanup is reported honestly with only the new account ID in the log", async () => {
    const result = await invoke({}, { provisionError: privateError, ...options });
    assert.equal(result.status, 500);
    assert.equal(result.body.cleanup_pending, true);
    assert.match(result.body.error, /não foi possível remover/);
    assert.deepEqual(mutations(result).at(-1), ["deleteUser", newUserId]);
    assert.deepEqual(result.logs, [["store-link-admin cleanup failed", { created_user_id: newUserId }]]);
    assertNoSecrets(result);
  });
}

test("reset resolves an exclusive server-authorized account and changes only its password", async () => {
  const result = await invoke(resetInput);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { ok: true, partner_id: partnerId });
  assert.deepEqual(mutations(result), [
    ["rpc", "store_link_account_target", { _partner: partnerId, _actor: adminId }],
    ["updateUserById", existingUserId, { password }],
  ]);
  assertNoSecrets(result);
});

test("reset cannot target self, ambiguous accounts or data returned alongside an RPC error", async () => {
  for (const options of [
    { target: adminId }, { target: adminId.toUpperCase() },
    { target: adminId, targetError: privateError }, { targetError: privateError },
    { target: null }, { target: [] }, { target: "invalid" }, { target: { user_id: existingUserId } },
  ]) {
    const result = await invoke(resetInput, options);
    assert.equal(result.status, 409);
    assert.deepEqual(mutations(result).map(([name]) => name), ["rpc"]);
    assertNoSecrets(result);
  }
  const exception = await invoke(resetInput, { targetThrows: true });
  assert.ok(exception.status >= 400);
  assert.deepEqual(mutations(exception).map(([name]) => name), ["rpc"]);
  assertNoSecrets(exception);
});

test("failed password resets cannot delete the account or report success", async () => {
  for (const options of [{ resetError: privateError }, { resetThrows: true }]) {
    const result = await invoke(resetInput, options);
    assert.equal(result.status, 502);
    assert.deepEqual(mutations(result).map(([name]) => name), ["rpc", "updateUserById"]);
    assert.equal(result.body.ok, undefined);
    assertNoSecrets(result);
  }
});
