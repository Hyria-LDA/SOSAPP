import { supabase } from "@/integrations/supabase/client";
import {
  IMAGE_BUCKET_LIMITS,
  inspectUploadImage,
  validImagePath,
} from "../../supabase/functions/_shared/image-upload-validation";

const messages: Record<string, string> = {
  not_authenticated: "Entre novamente para enviar a imagem.",
  invalid_upload_path: "O destino da imagem é inválido.",
  upload_not_allowed: "Você não tem permissão para enviar esta imagem.",
  invalid_image: "Use uma imagem JPG, PNG ou WebP válida.",
  image_type_mismatch: "O formato da imagem não corresponde ao arquivo.",
  image_too_large: "A imagem ultrapassa o tamanho permitido.",
  upload_failed: "Não foi possível enviar a imagem. Tente novamente.",
};

/** No direct-storage fallback: a failed security check must stay failed. */
export async function secureImageUpload(bucket: string, path: string, blob: Blob) {
  try {
    if (!Object.hasOwn(IMAGE_BUCKET_LIMITS, bucket) || !validImagePath(path))
      throw new Error(messages.invalid_upload_path);
    if (blob.size > IMAGE_BUCKET_LIMITS[bucket]) throw new Error(messages.image_too_large);
    inspectUploadImage(new Uint8Array(await blob.arrayBuffer()));
    const { data, error } = await supabase.functions.invoke("upload-image", {
      body: blob,
      headers: { "Content-Type": blob.type, "x-image-bucket": bucket, "x-image-path": path },
    });
    if (error || data?.error || data?.path !== path) {
      let code = data?.error;
      if (error && "context" in error && error.context instanceof Response) {
        try {
          code = (await error.context.json()).error;
        } catch {
          /* generic error */
        }
      }
      throw new Error(messages[code] || messages.upload_failed);
    }
    return { data: { path }, error: null };
  } catch (error) {
    const message =
      error instanceof Error ? messages[error.message] || error.message : messages.upload_failed;
    return { data: null, error: new Error(message) };
  }
}
