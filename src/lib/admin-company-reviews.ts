import { supabase } from "@/integrations/supabase/client";

export type ReviewReportStatus = "pending" | "kept" | "hidden";
export type ReviewReportFilter = ReviewReportStatus | "all";
export type AdminCompanyReviewReport = {
  id: string;
  review_id: string;
  reason: string;
  status: ReviewReportStatus;
  created_at: string;
  decision_note: string | null;
  company_id: string;
  company_name: string | null;
  author_name: string | null;
  reporter_name: string | null;
  stars: number;
  comment: string | null;
  seller_reply: string | null;
  review_hidden: boolean;
};
export type AdminCompanyReviewReportsPage = {
  items: AdminCompanyReviewReport[];
  has_more: boolean;
};

type RpcResult = { data: unknown; error: { code?: string } | null };
type RpcRequest = PromiseLike<RpcResult> & { abortSignal(signal: AbortSignal): RpcRequest };
type ReviewsRpc = (name: string, args: Record<string, unknown>) => RpcRequest;
const callRpc = (name: string, args: Record<string, unknown>) =>
  (supabase.rpc as unknown as ReviewsRpc)(name, args);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isNullableString = (value: unknown) => value === null || typeof value === "string";

function isReport(value: unknown): value is AdminCompanyReviewReport {
  if (!isRecord(value)) return false;
  return ["id", "review_id", "reason", "created_at", "company_id"].every((key) => typeof value[key] === "string")
    && ["decision_note", "company_name", "author_name", "reporter_name", "comment", "seller_reply"].every((key) => isNullableString(value[key]))
    && ["pending", "kept", "hidden"].includes(String(value.status))
    && typeof value.stars === "number" && Number.isInteger(value.stars) && value.stars >= 1 && value.stars <= 5
    && typeof value.review_hidden === "boolean";
}

export async function fetchAdminCompanyReviewReports(
  status: ReviewReportFilter,
  offset: number,
  signal?: AbortSignal,
): Promise<AdminCompanyReviewReportsPage> {
  const request = callRpc("admin_company_review_reports", { _status: status, _offset: offset });
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  if (error || !isRecord(data) || !Array.isArray(data.items)
    || !data.items.every(isReport) || typeof data.has_more !== "boolean") {
    throw new Error("Não foi possível carregar as denúncias de avaliações. Tente novamente.");
  }
  return { items: data.items, has_more: data.has_more };
}

export async function moderateCompanyReview(reportId: string, hide: boolean, note: string) {
  const reason = note.trim();
  const length = Array.from(reason).length;
  if (length < 10 || length > 1000) {
    throw new Error("Informe um motivo com 10 a 1.000 caracteres.");
  }
  const { error } = await callRpc("moderate_company_review", { _report: reportId, _hide: hide, _note: reason });
  if (error) {
    throw new Error(error.code === "42501"
      ? "Seu acesso de administrador não está disponível. Entre novamente."
      : "Não foi possível registrar a decisão. Atualize a lista e tente novamente.");
  }
}
