import { createFileRoute, redirect } from "@tanstack/react-router";
import { requireStoreRole } from "@/lib/store-portal";
import { StorePortal } from "@/components/store-portal/portal";
import { StoreAdminList } from "@/components/store-portal/admin";
import { StoreLinkAdmin } from "@/components/store-portal/link-admin";

type AdminLojistasSearch = { store?: string; partner?: string; legacy?: 1 };

export const Route = createFileRoute("/_authenticated/app/admin/lojistas")({
  ssr: false,
  validateSearch: (s: Record<string, unknown>): AdminLojistasSearch => ({
    store: typeof s.store === "string" ? s.store : undefined,
    partner: typeof s.partner === "string" ? s.partner : undefined,
    legacy: s.legacy === 1 || s.legacy === "1" ? 1 : undefined,
  }),
  beforeLoad: async () => {
    const r = await requireStoreRole(true);
    if (!r.user) throw redirect({ to: "/auth" });
    if (!r.allowed) throw redirect({ to: "/app" });
    return { portalUserId: r.user.id };
  },
  component: Page,
});
function Page() {
  const { store, partner, legacy } = Route.useSearch();
  const { portalUserId } = Route.useRouteContext();
  if (store) return <StorePortal userId={portalUserId} key={store} storeId={store} manage />;
  if (legacy === 1)
    return (
      <>
        <div className="mx-auto max-w-6xl px-4 pt-5">
          <a href="/app/admin/lojistas" className="text-sm underline">
            ← Relatórios dos lojistas
          </a>
        </div>
        <StoreAdminList />
      </>
    );
  return <StoreLinkAdmin userId={portalUserId} partnerId={partner} />;
}
