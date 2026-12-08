import { createClient } from "https://esm.sh/@supabase/supabase-js@2.108.1";

// Autocontida para implantação pelo editor do Supabase.
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const MAX_BODY_BYTES = 4096;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" },
  });
}
function getEnv(name: string) {
  const value = Deno.env.get(name);
  if (!value) throw new Error("Configuração indisponível");
  return value;
}
class InputError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}
async function readInput(request: Request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("Content-Type") ?? "")) {
    throw new InputError("Envie os dados no formato JSON.", 415);
  }
  const reader = request.body?.getReader();
  if (!reader) throw new InputError("Informe os dados da operação.");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel();
        throw new InputError("Os dados enviados excedem o tamanho permitido.", 413);
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return JSON.parse(text) as unknown;
  } catch (error) {
    if (error instanceof InputError) throw error;
    throw new InputError("Não foi possível ler os dados. Envie um JSON válido.");
  } finally {
    reader.releaseLock();
  }
}
function validEmail(value: string) {
  if (value.length > 254) return false;
  const [local] = value.split("@");
  return local.length <= 64 && !local.startsWith(".") && !local.endsWith(".")
    && !local.includes("..")
    && /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(value);
}
function errorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object" || !("code" in error)) return;
  return typeof error.code === "string" ? error.code : undefined;
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return json({ error: "Método não permitido." }, 405);
  const authorization = request.headers.get("Authorization") ?? "";
  const jwt = authorization.match(/^Bearer[ \t]+([^\s]+)$/i)?.[1];
  if (!jwt) return json({ error: "Faça login novamente para continuar." }, 401);

  let stage = "validar_acesso";
  try {
    const admin = createClient(getEnv("SUPABASE_URL"), getEnv("SUPABASE_SERVICE_ROLE_KEY"), {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: session, error: sessionError } = await admin.auth.getUser(jwt);
    if (sessionError || !isUuid(session?.user?.id)) {
      return json({ error: "Sessão inválida. Faça login novamente." }, 401);
    }
    const actor = session.user.id;
    const { data: role, error: roleError } = await admin.from("user_roles")
      .select("role").eq("user_id", actor).eq("role", "admin").maybeSingle();
    if (roleError || role?.role !== "admin") {
      return json({ error: "Acesso permitido somente à administração." }, 403);
    }

    const body = await readInput(request);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new InputError("Informe os dados da operação.");
    }
    const input = body as Record<string, unknown>;
    if (input.action !== "create" && input.action !== "reset_password") {
      throw new InputError("Ação inválida.");
    }
    const allowed = input.action === "create"
      ? ["action", "partner_id", "email", "password"]
      : ["action", "partner_id", "password"];
    if (Object.keys(input).some((key) => !allowed.includes(key))) {
      throw new InputError("A requisição contém campos não permitidos.");
    }
    if (!isUuid(input.partner_id)) throw new InputError("Selecione um link de vendedor válido.");
    const partnerId = input.partner_id.toLowerCase();
    if (typeof input.password !== "string" || input.password.length < 12 || input.password.length > 128) {
      throw new InputError("Use uma senha de 12 a 128 caracteres.");
    }

    if (input.action === "reset_password") {
      stage = "localizar_conta";
      const { data: target, error: targetError } = await admin.rpc("store_link_account_target", {
        _partner: partnerId,
        _actor: actor,
      });
      // A RPC verifica a exclusividade. Nunca confiar em data quando também há erro.
      if (targetError || !isUuid(target) || target.toLowerCase() === actor.toLowerCase()) {
        return json({ error: "Este link não possui uma conta exclusiva de lojista que possa ter a senha alterada." }, 409);
      }
      stage = "redefinir_senha";
      const { error: resetError } = await admin.auth.admin.updateUserById(target, { password: input.password });
      if (resetError) {
        console.error("store-link-admin failed", { stage });
        return json({ error: "Não foi possível alterar a senha. Tente novamente." }, 502);
      }
      return json({ ok: true, partner_id: partnerId });
    }

    const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
    if (!validEmail(email)) throw new InputError("Informe um e-mail de acesso válido, com até 254 caracteres.");
    stage = "criar_login";
    const { data: created, error: createError } = await admin.auth.admin.createUser({
      email,
      password: input.password,
      email_confirm: true,
      app_metadata: { store_provisioning: true, store_link_provisioning: true },
    });
    if (createError) {
      const code = errorCode(createError);
      if (code === "email_exists" || code === "user_already_exists") {
        return json({ error: "Este e-mail já possui uma conta. Use outro e-mail para criar um acesso exclusivo." }, 409);
      }
      if (code === "weak_password") return json({ error: "Escolha uma senha mais forte para este acesso." }, 400);
      if (code === "email_address_invalid") return json({ error: "O e-mail informado não foi aceito. Confira o endereço." }, 400);
      console.error("store-link-admin failed", { stage });
      return json({ error: "Não foi possível criar o login. Confira se ele foi criado antes de tentar novamente." }, 502);
    }
    const createdUserId = created?.user?.id;
    if (!isUuid(createdUserId) || createdUserId.toLowerCase() === actor.toLowerCase()) {
      console.error("store-link-admin failed", { stage });
      return json({ error: "Não foi possível confirmar a criação do login. Verifique os acessos antes de tentar novamente." }, 502);
    }

    stage = "vincular_link";
    try {
      const { data: accountId, error: provisionError } = await admin.rpc("store_link_provision", {
        _partner: partnerId,
        _user: createdUserId,
        _login: email,
      });
      if (provisionError) throw provisionError;
      if (!isUuid(accountId) || accountId.toLowerCase() !== partnerId) {
        throw new Error("Vínculo não confirmado para o link solicitado");
      }
    } catch (error) {
      let cleanupPending = false;
      try {
        const { error: cleanupError } = await admin.auth.admin.deleteUser(createdUserId);
        cleanupPending = Boolean(cleanupError);
      } catch {
        cleanupPending = true;
      }
      if (cleanupPending) {
        // Somente o identificador gerado nesta requisição; nunca senha, token ou corpo.
        console.error("store-link-admin cleanup failed", { created_user_id: createdUserId });
        return json({
          error: "Não foi possível vincular o login ao link e também não foi possível remover o login recém-criado. Verifique esse acesso pendente antes de tentar novamente.",
          cleanup_pending: true,
        }, 500);
      }
      console.error("store-link-admin failed", { stage });
      const alreadyLinked = errorCode(error) === "23505";
      return json({
        error: alreadyLinked
          ? "Este link já possui um acesso. O login recém-criado foi removido; altere a senha do acesso existente."
          : "Não foi possível vincular o login ao link. O login recém-criado foi removido; confira o link e tente novamente.",
      }, alreadyLinked ? 409 : 400);
    }
    return json({ ok: true, partner_id: partnerId });
  } catch (error) {
    if (error instanceof InputError) return json({ error: error.message }, error.status);
    console.error("store-link-admin failed", { stage });
    const message = stage === "criar_login"
      ? "Não foi possível confirmar a criação do login. Verifique os acessos antes de tentar novamente."
      : stage === "redefinir_senha"
        ? "Não foi possível confirmar a alteração da senha. Tente novamente."
        : "Não foi possível concluir a operação. Tente novamente.";
    return json({ error: message }, 502);
  }
});
