import { installPublicCatalogCache } from "@/lib/public-catalog-cache";
import { BehaviorRecorder } from "@/components/behavior-recorder";
import { trackNotificationOpen } from "@/lib/behavior-analytics";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ForceUpdateGate } from "@/components/force-update-gate";
import {
  Outlet,
  createRootRouteWithContext,
  useRouter,
  HeadContent,
  Scripts,
} from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";
import { toast } from "sonner";
import { Capacitor } from "@capacitor/core";

import appCss from "../styles.css?url";
import { createSessionCacheGuard } from "../lib/session-cache";
import { reportAppError } from "../lib/app-error-reporting";
import { startPartnerBranchAttribution } from "../lib/partner-branch";
import { Toaster } from "@/components/ui/sonner";
import { isPasswordRecoveryPending, supabase } from "@/integrations/supabase/client";

type AppNotification = {
  id: string;
  user_id: string;
  tipo: string;
  titulo: string;
  mensagem: string;
  material_id: string | null;
  pedido_id: string | null;
  alerta_id?: string | null;
};

function isPasswordRecoveryUrl() {
  if (typeof window === "undefined") return false;

  const search = new URLSearchParams(window.location.search);
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  return (
    search.get("type") === "recovery" ||
    hash.get("type") === "recovery" ||
    isPasswordRecoveryPending()
  );
}

function NotFoundComponent() {
  return (
    <div className="grid min-h-screen place-items-center bg-background px-6 text-center">
      <div>
        <div className="text-6xl font-black text-primary">404</div>
        <p className="mt-2 text-muted-foreground">Página não encontrada.</p>
        <a
          href="/"
          className="mt-6 inline-block rounded-xl bg-primary px-5 py-2.5 font-semibold text-primary-foreground"
        >
          Voltar
        </a>
      </div>
    </div>
  );
}

function ErrorComponent({ error, reset }: { error: unknown; reset: () => void }) {
  const router = useRouter();
  useEffect(() => {
    reportAppError(error, { boundary: "tanstack_root_error_component" });
  }, [error]);
  return (
    <div className="grid min-h-screen place-items-center bg-background px-6 text-center">
      <div>
        <h1 className="text-lg font-bold">Estamos em manutenção</h1>
        <p className="mt-2 max-w-sm text-sm text-muted-foreground">
          Estamos preparando uma nova atualização do SOS Marceneiros. Em breve, a versão 24 estará
          disponível na loja. Quando ela aparecer, atualize o aplicativo para continuar.
        </p>
        <button
          onClick={() => {
            router.invalidate();
            reset();
          }}
          className="mt-4 rounded-xl bg-primary px-5 py-2.5 font-semibold text-primary-foreground"
        >
          Tentar novamente
        </button>
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      {
        name: "viewport",
        content:
          "width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content",
      },
      { name: "theme-color", content: "#D97706" },
      { title: "SOS Marceneiros — Estoque compartilhado de sobras" },
      {
        name: "description",
        content: "Rede de marcenarias para anunciar, localizar e negociar sobras de MDF",
      },
      { property: "og:title", content: "SOS Marceneiros — Estoque compartilhado de sobras" },
      {
        property: "og:description",
        content: "Rede de marcenarias para anunciar, localizar e negociar sobras de MDF",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:title", content: "SOS Marceneiros — Estoque compartilhado de sobras" },
      {
        name: "twitter:description",
        content: "Rede de marcenarias para anunciar, localizar e negociar sobras de MDF",
      },
      {
        property: "og:image",
        content: "https://sosmarceneiros.com.br/logo-sos-marceneiros-v3.png",
      },
      {
        name: "twitter:image",
        content: "https://sosmarceneiros.com.br/logo-sos-marceneiros-v3.png",
      },
      { name: "twitter:card", content: "summary_large_image" },
    ],
    links: [
      { rel: "stylesheet", href: appCss },
      { rel: "preconnect", href: "https://fonts.googleapis.com" },
      { rel: "preconnect", href: "https://fonts.gstatic.com", crossOrigin: "anonymous" },
      {
        rel: "stylesheet",
        href: "https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800;900&display=swap",
      },
    ],
  }),
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootShell({ children }: { children: ReactNode }) {
  return (
    <html lang="pt-BR">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function InAppNotificationListener({ queryClient }: { queryClient: QueryClient }) {
  const router = useRouter();

  useEffect(() => {
    let currentChannel: ReturnType<typeof supabase.channel> | null = null;
    let cancelled = false;

    const cleanupChannel = () => {
      if (!currentChannel) return;
      supabase.removeChannel(currentChannel);
      currentChannel = null;
    };

    const subscribeForUser = (userId: string) => {
      cleanupChannel();
      currentChannel = supabase
        .channel(`notif-toast-${userId}`)
        .on(
          "postgres_changes",
          {
            event: "INSERT",
            schema: "public",
            table: "notificacoes",
            filter: `user_id=eq.${userId}`,
          },
          ({ new: notification }) => {
            const notif = notification as AppNotification;
            queryClient.invalidateQueries({ queryKey: ["notificacoes", userId] });
            queryClient.invalidateQueries({ queryKey: ["notificacoes-unread", userId] });

            if (window.location.pathname === "/app/notificacoes") return;

            toast(notif.titulo || "Nova notificacao", {
              description: notif.mensagem,
              action: {
                label: "Ver",
                onClick: () => { void trackNotificationOpen("toast"); router.navigate({ to: "/app/notificacoes" }); },
              },
            });
          },
        )
        .subscribe();
    };

    supabase.auth.getUser().then(({ data }) => {
      if (!cancelled && data.user) subscribeForUser(data.user.id);
    });

    const { data: authSub } = supabase.auth.onAuthStateChange((_event, session) => {
      if (session?.user) {
        subscribeForUser(session.user.id);
      } else {
        cleanupChannel();
      }
    });

    return () => {
      cancelled = true;
      cleanupChannel();
      authSub.subscription.unsubscribe();
    };
  }, [queryClient, router]);

  return null;
}

function InAppPurchaseSync({ queryClient }: { queryClient: QueryClient }) {
  useEffect(() => {
    let cancelled = false;
    let currentUserId: string | null = null;
    let initialSyncTimer: number | undefined;
    const sixHours = 6 * 60 * 60 * 1000;

    const syncForUser = async (userId: string, force = false) => {
      if (cancelled || currentUserId !== userId) return;
      const storageKey = `sos:revenuecat-sync:${userId}`;
      const lastSync = Number(window.localStorage.getItem(storageKey) ?? 0);
      if (!force && Date.now() - lastSync < sixHours) return;

      try {
        const {data:roles,error:roleError}=await supabase.from("user_roles").select("role").eq("user_id",userId);
        if(cancelled || currentUserId !== userId || roleError || roles?.some(r=>String(r.role)==="store_partner")) return;
        const { syncInAppPurchaseState } = await import("../lib/in-app-purchase");
        await syncInAppPurchaseState();
        if (cancelled) return;
        window.localStorage.setItem(storageKey, String(Date.now()));
        await queryClient.invalidateQueries({ queryKey: ["plan-status"] });
      } catch (error) {
        console.warn("[RevenueCat] automatic sync skipped", error);
      }
    };

    supabase.auth.getSession().then(({ data }) => {
      currentUserId = data.session?.user.id ?? null;
      if (!cancelled && currentUserId) {
        // A tela e as imagens carregam primeiro; a conferência periódica da
        // assinatura acontece depois, sem competir pela abertura do app.
        initialSyncTimer = window.setTimeout(() => {
          if (!cancelled && currentUserId) void syncForUser(currentUserId);
        }, 12_000);
      }
    });

    const { data: authSub } = supabase.auth.onAuthStateChange((event, session) => {
      const previousUserId = currentUserId;
      currentUserId = session?.user.id ?? null;
      if (event === "SIGNED_IN" && currentUserId && currentUserId !== previousUserId) {
        if (initialSyncTimer !== undefined) window.clearTimeout(initialSyncTimer);
        const userId = currentUserId;
        initialSyncTimer = window.setTimeout(() => {
          if (!cancelled && currentUserId === userId) void syncForUser(userId, true);
        }, 1000);
      }
    });

    let removeAppStateListener: (() => void) | undefined;
    if (Capacitor.isNativePlatform()) {
      void import("@capacitor/app").then(async ({ App }) => {
        const handle = await App.addListener("appStateChange", ({ isActive }) => {
          if (!isActive || cancelled) return;
          if (currentUserId) void syncForUser(currentUserId);
        });
        if (cancelled) await handle.remove();
        else removeAppStateListener = () => void handle.remove();
      });
    }

    return () => {
      cancelled = true;
      if (initialSyncTimer !== undefined) window.clearTimeout(initialSyncTimer);
      authSub.subscription.unsubscribe();
      removeAppStateListener?.();
    };
  }, [queryClient]);

  return null;
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();
  const router = useRouter();

  useEffect(() => installPublicCatalogCache(queryClient), [queryClient]);

  useEffect(() => {
    let stop: (() => void) | undefined;
    void startPartnerBranchAttribution()
      .then((cleanup) => {
        stop = cleanup;
      })
      .catch((error) => console.warn("[Branch] atribuição indisponível", error));
    return () => stop?.();
  }, []);

  useEffect(() => {
    if (window.location.pathname !== "/auth/redefinir" && isPasswordRecoveryUrl()) {
      window.location.replace(`/auth/redefinir${window.location.search}${window.location.hash}`);
      return;
    }

    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    const guardSessionCache = createSessionCacheGuard(() => queryClient.clear());
    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      const shouldReload = guardSessionCache(event, session?.user.id ?? null);
      if (event === "PASSWORD_RECOVERY") {
        if (window.location.pathname !== "/auth/redefinir") {
          window.location.replace("/auth/redefinir");
        }
        return;
      }
      if (!shouldReload) return;
      if (refreshTimer !== undefined) clearTimeout(refreshTimer);
      // Auth callbacks must finish before starting new Supabase requests.
      refreshTimer = setTimeout(() => {
        void router.invalidate();
        if (event !== "SIGNED_OUT") void queryClient.invalidateQueries();
      }, 0);
    });

    // Logger global de falhas de carregamento de imagens (web + WebView Android).
    const onImgError = async (e: Event) => {
      const t = e.target as HTMLElement | null;
      if (!t || t.tagName !== "IMG") return;
      const img = t as HTMLImageElement;
      const url = img.currentSrc || img.src || "";
      let status: number | "n/a" = "n/a";
      if (url && /^https?:\/\//i.test(url)) {
        try {
          const r = await fetch(url, { method: "HEAD", cache: "no-store" });
          status = r.status;
        } catch {
          /* network/CORS */
        }
      }
      console.warn("[img-error] falha ao carregar imagem", {
        url: url || "(vazio)",
        httpStatus: status,
        alt: img.alt,
        naturalWidth: img.naturalWidth,
        ua: navigator.userAgent,
      });
    };
    window.addEventListener("error", onImgError, true);

    return () => {
      if (refreshTimer !== undefined) clearTimeout(refreshTimer);
      sub.subscription.unsubscribe();
      window.removeEventListener("error", onImgError, true);
    };
  }, [router, queryClient]);

  return (
    <QueryClientProvider client={queryClient}>
      <Outlet />
      <ForceUpdateGate />
      <BehaviorRecorder />
      <InAppNotificationListener queryClient={queryClient} />
      <InAppPurchaseSync queryClient={queryClient} />
      <Toaster position="top-center" richColors />
    </QueryClientProvider>
  );
}
