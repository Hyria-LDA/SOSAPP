import { createClient } from "https://esm.sh/@supabase/supabase-js@2.108.1";
import {
  IMAGE_BUCKET_LIMITS,
  validImagePath,
  inspectUploadImage,
  readLimitedImage,
} from "../_shared/image-upload-validation.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, apikey, x-client-info, content-type, x-image-bucket, x-image-path",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { ...cors, "Content-Type": "application/json", "X-Content-Type-Options": "nosniff" },
  });
Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (request.method !== "POST") return reply({ error: "method_not_allowed" }, 405);
  try {
    const authorization = request.headers.get("authorization") || "";
    if (!/^Bearer \S+$/i.test(authorization)) return reply({ error: "not_authenticated" }, 401);
    const bucket = request.headers.get("x-image-bucket") || "";
    const path = request.headers.get("x-image-path") || "";
    if (!Object.hasOwn(IMAGE_BUCKET_LIMITS, bucket) || !validImagePath(path))
      return reply({ error: "invalid_upload_path" }, 400);
    const url = Deno.env.get("SUPABASE_URL")!;
    const options = { auth: { persistSession: false, autoRefreshToken: false } };
    const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, options);
    const { data: user, error: authError } = await admin.auth.getUser(
      authorization.replace(/^Bearer /i, ""),
    );
    if (authError || !user.user) return reply({ error: "not_authenticated" }, 401);
    // RPC uses the verified caller's JWT, never a body-supplied user/company ID.
    const caller = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, {
      ...options,
      global: { headers: { Authorization: authorization } },
    });
    const { data: allowed, error: accessError } = await caller.rpc("can_upload_app_image", {
      _bucket: bucket,
      _name: path,
    });
    if (accessError || allowed !== true) return reply({ error: "upload_not_allowed" }, 403);
    const bytes = await readLimitedImage(request, IMAGE_BUCKET_LIMITS[bucket]);
    const { mime } = inspectUploadImage(bytes);
    const extension = path.split(".").at(-1)?.toLowerCase();
    const expected = mime === "image/jpeg" ? ["jpg", "jpeg"] : [mime.slice(6)];
    if (
      !expected.includes(extension || "") ||
      request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== mime
    )
      return reply({ error: "image_type_mismatch" }, 400);
    // Re-check authorization after reading the body (e.g. revoked store access).
    const recheck = await caller.rpc("can_upload_app_image", { _bucket: bucket, _name: path });
    if (recheck.error || recheck.data !== true) return reply({ error: "upload_not_allowed" }, 403);
    const { error } = await admin.storage.from(bucket).upload(path, bytes, {
      contentType: mime,
      cacheControl: "31536000",
      upsert: false,
    });
    if (error) return reply({ error: "upload_failed" }, 400);
    return reply({ path });
  } catch (error) {
    const code = error instanceof Error ? error.message : "upload_failed";
    if (["invalid_image", "image_too_large"].includes(code))
      return reply({ error: code }, code === "image_too_large" ? 413 : 400);
    console.error("[upload-image] upload failed"); // no JWT, file, path, or database details
    return reply({ error: "upload_failed" }, 500);
  }
});
