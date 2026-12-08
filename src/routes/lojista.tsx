import { createFileRoute, redirect } from "@tanstack/react-router";
import { requireStoreRole } from "@/lib/store-portal";
import { StorePortal } from "@/components/store-portal/portal";
import { StoreLinkPortal } from "@/components/store-portal/link-portal";

type LojistaSearch = { store?: string; partner?: string };

export const Route = createFileRoute("/lojista")({
  ssr: false,
  validateSearch: (s: Record<string, unknown>): LojistaSearch => ({
    store: typeof s.store === "string" ? s.store : undefined,
    partner: typeof s.partner === "string" ? s.partner : undefined,
  }),
  beforeLoad: async ({ search }) => {
    const r = await requireStoreRole();
    if (!r.user) throw redirect({ to: "/auth" });
    if (!r.allowed) throw redirect({ to: "/app" });
    if ((search.store || search.partner) && !r.admin)
      throw redirect({ to: "/lojista", search: {}, replace: true });
    if (r.admin && !search.store && !search.partner)
      throw redirect({ to: "/app/admin/lojistas", search: {} });
    return { portalUserId: r.user.id };
  },
  component: Page,
});
function Page() {
  const { store, partner } = Route.useSearch();
  const { portalUserId } = Route.useRouteContext();
  if (store) return <StorePortal userId={portalUserId} key={store} storeId={store} viewAs />;
  return (
    <StoreLinkPortal
      userId={portalUserId}
      key={partner || "self"}
      partnerId={partner}
      viewAs={!!partner}
    />
  );
}
