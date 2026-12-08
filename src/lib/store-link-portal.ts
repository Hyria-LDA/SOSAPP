import { supabase } from "@/integrations/supabase/client";
import { storeRpc } from "@/lib/store-portal";

export type StoreLinkAccount = {
  login: string;
  active: boolean;
  created_at: string;
};

export type StoreLinkListItem = {
  partner_id: string;
  name: string;
  code: string;
  partner_active: boolean;
  account: StoreLinkAccount | null;
};

export type StoreLinkReport = {
  partner_id: string;
  name: string;
  code: string;
  partner_active: boolean;
  login: string | null;
  metrics: {
    downloads: number;
    downloads_android: number;
    downloads_ios: number;
    registrations: number;
    completed: number;
    subscribers: number;
    daily: { date: string; downloads: number; registrations: number; subscribers: number }[];
  };
};

export const storeLinkKeys = {
  list: (userId: string) => ["store-link-admin-list", userId] as const,
  report: (userId: string, partnerId?: string) =>
    ["store-link-report", userId, partnerId || "self"] as const,
};

export function getStoreLinkAdminList() {
  return storeRpc<StoreLinkListItem[]>("store_link_admin_list");
}

export function getStoreLinkReport(partnerId?: string) {
  return storeRpc<StoreLinkReport | null>("store_link_report", { _partner: partnerId || null });
}

export function setStoreLinkActive(partnerId: string, active: boolean) {
  return storeRpc("store_link_set_active", { _partner: partnerId, _active: active });
}

type StoreLinkAdminAction =
  | { action: "create"; partner_id: string; email: string; password: string }
  | { action: "reset_password"; partner_id: string; password: string };

export async function storeLinkAdminAction(body: StoreLinkAdminAction) {
  const { data, error } = await supabase.functions.invoke("store-link-admin", { body });
  if (error) {
    let message = error.message;
    try {
      message = (await error.context.json()).error || message;
    } catch {
      // A resposta pode não conter JSON.
    }
    throw new Error(message);
  }
  if (!data?.ok) throw new Error(data?.error || "Não foi possível atualizar o acesso.");
  return data as { ok: true; partner_id: string };
}
