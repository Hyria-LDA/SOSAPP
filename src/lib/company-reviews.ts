import { supabase } from "@/integrations/supabase/client";

export type CompanyReview = {
  id: string;
  stars: number;
  comment: string;
  author_name: string;
  created_at: string;
  updated_at: string;
  seller_reply: string | null;
  reply_updated_at: string | null;
  hidden: boolean;
  hidden_reason?: string;
  can_reply: boolean;
  can_report: boolean;
};

export type CompanyReviewSnapshot = {
  company_id: string;
  average: number | null;
  count: number;
  can_review: boolean;
  is_owner: boolean;
  own_review: CompanyReview | null;
  reviews: CompanyReview[];
  has_more: boolean;
};

export type PendingCompanyReview = {
  company_id: string;
  company_name: string;
  contacted_at: string;
};

export const companyReviewKeys = {
  snapshot: (userId: string | null, companyId: string, offset = 0) =>
    ["company-reviews", userId || "anonymous", companyId, offset] as const,
  pending: (userId: string) => ["pending-company-reviews", userId] as const,
};

async function reviewRpc<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.rpc(name as never, args as never);
  if (error) throw new Error(error.message);
  return data as T;
}

export function getCompanyReviewSnapshot(companyId: string, offset = 0) {
  return reviewRpc<CompanyReviewSnapshot>("company_review_snapshot", {
    _company: companyId,
    _offset: offset,
  });
}

export function submitCompanyReview(companyId: string, stars: number, comment: string) {
  return reviewRpc<string>("submit_company_review", {
    _company: companyId,
    _stars: stars,
    _comment: comment.trim(),
  });
}

export function replyCompanyReview(reviewId: string, reply: string) {
  return reviewRpc<void>("reply_company_review", { _review: reviewId, _reply: reply.trim() });
}

export function reportCompanyReview(reviewId: string, reason: string) {
  return reviewRpc<string>("report_company_review", { _review: reviewId, _reason: reason.trim() });
}

export function getPendingCompanyReviews() {
  return reviewRpc<PendingCompanyReview[]>("pending_company_reviews");
}

export function dismissCompanyReview(companyId: string) {
  return reviewRpc<void>("dismiss_company_review", { _company: companyId });
}
