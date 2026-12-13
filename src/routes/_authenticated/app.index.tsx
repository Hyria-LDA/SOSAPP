import { PendingCompanyReviewInvites } from "@/components/company-reviews";
import { PreviousMaterialPrice } from "@/components/previous-material-price";
import { HomeActionWaves } from "@/components/home-action-waves";
import { animateHomeAction } from "@/lib/home-action-feedback";
import { selectHomeSlots } from "@/lib/banner-slots";
import {getStoreLiveBanners,trackBanner,bannerInDate} from "@/lib/store-live-banners";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, useMemo } from "react";
import { Search, Plus, Bell, ChevronRight } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useGeolocation } from "@/hooks/use-geolocation";
import { Logo } from "@/components/logo";
import { SplashBannerGate } from "@/components/splash-banner";
import { BrilhanteSelo } from "@/components/premium-badge";
import {
  bannerMatchesAudience,
  type BannerTarget,
} from "@/lib/banner-targeting";
import { formatDimensions } from "@/lib/material-dimensions";
import {
  Carousel,
  CarouselContent,
  CarouselItem,
  type CarouselApi,
} from "@/components/ui/carousel";

export const Route = createFileRoute("/_authenticated/app/")({
  component: Home,
});

type Banner = BannerTarget & {
  id: string;
  store_banner?: boolean;
  campaign_kind?: string;
  data_inicio?: string;
  data_fim?: string;
  titulo: string | null;
  subtitulo: string | null;
  imagem_url: string;
  link: string | null;
  botao_texto: string | null;
  duracao_segundos: number;
  planos_alvo: string[] | null;
};

function shuffledBanners(items: Banner[]) {
  const shuffled = [...items];
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const randomIndex = Math.floor(Math.random() * (index + 1));
    [shuffled[index], shuffled[randomIndex]] = [shuffled[randomIndex], shuffled[index]];
  }
  return shuffled;
}

function Home() {
  const { user } = Route.useRouteContext();
  const [visibleMaterialCount, setVisibleMaterialCount] = useState(7);
  const loadMoreMaterialsRef = useRef<HTMLDivElement>(null);
  const { coords: gpsCoords } = useGeolocation();
  const { data: companyLocation, isPending: locationLoading } = useQuery({
    queryKey: ["home-company-location", user?.id],
    queryFn: async () => {
      if (!user) return null;

      const { data, error } = await supabase
        .from("empresas")
        .select("latitude, longitude, estado, cidade")
        .eq("owner_id", user.id)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
    staleTime: 5 * 60 * 1000,
  });
  const rotationSeedRef = useRef<string>(Math.random().toString(36).slice(2));
  const companyLat = Number(companyLocation?.latitude);
  const companyLng = Number(companyLocation?.longitude);
  const hasCompanyCoords =
    companyLocation?.latitude != null &&
    companyLocation?.longitude != null &&
    Number.isFinite(companyLat) &&
    Number.isFinite(companyLng) && Math.abs(companyLat) <= 90 && Math.abs(companyLng) <= 180;
  const lat = hasCompanyCoords ? companyLat : Number(gpsCoords?.lat);
  const lng = hasCompanyCoords ? companyLng : Number(gpsCoords?.lng);
  const hasValidCoords = Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  const geoKey = hasValidCoords ? `${lat.toFixed(4)},${lng.toFixed(4)}` : "no-geo";

  const { data: userPlanSlug } = useQuery({
    queryKey: ["user-plan-slug", user?.id],
    queryFn: async () => {
      if (!user) return "free";
      const { data: status } = await supabase.rpc("get_user_plan_status" as any, {
        _user_id: user.id,
      });
      return ((status as any)?.plano?.slug as string) ?? "free";
    },
    staleTime: 5 * 60 * 1000,
  });

  const bannerAudience = useMemo(() => companyLocation === undefined ? undefined :
    companyLocation?.estado ? { uf: companyLocation.estado, city: companyLocation.cidade ?? null } : null,
    [companyLocation]);

  const { data: banners } = useQuery({
    queryKey: ["home-banners", userPlanSlug ?? "free", bannerAudience],
    enabled: !!userPlanSlug && bannerAudience !== undefined,
    queryFn: async () => {
      const nowIso = new Date().toISOString();
      const [{ data, error }, portalBanners, { data: delivery, error: deliveryError }] = await Promise.all([
        supabase.from("banners" as any).select("*").eq("ativo", true).order("ordem", { ascending: true }),
        getStoreLiveBanners(),
        supabase.from("banner_delivery_settings" as never).select("enabled,fallback,fallback_banner").single(),
      ]);
      if (error) throw error;
      const slug = userPlanSlug ?? "free";
      if (deliveryError && !["42P01", "PGRST205"].includes(deliveryError.code))
        throw new Error("Não foi possível consultar a configuração dos banners.");
      const config = (delivery ?? { enabled: false, fallback: "hide", fallback_banner: null }) as { enabled: boolean; fallback: string; fallback_banner: string | null };
      const filtered = [...(data ?? []),...portalBanners].filter((b: any) => {
        if (b.exibir_abertura) return false; // splash apenas
        if (b.banner_format === "vertical") return false;
        if (b.data_inicio && b.data_inicio > nowIso) return false;
        if (b.data_fim && b.data_fim < nowIso) return false;
        if (!bannerMatchesAudience(b, bannerAudience ?? null)) return false;
        const alvo: string[] = Array.isArray(b.planos_alvo) ? b.planos_alvo : [];
        if (alvo.length === 0) return true;
        return alvo.includes(slug);
      });
      const ordered = shuffledBanners(filtered as Banner[]);
      const selected = config.enabled
        ? selectHomeSlots(ordered, config.fallback === "institutional" ? config.fallback_banner : null)
        : ordered.filter(b => b.campaign_kind !== "institutional");
      const { signBannerPaths } = await import("@/lib/banner-images");
      const map = await signBannerPaths(selected.map((b: any) => b.imagem_url));
      return selected.map((b: any) => ({
        ...b,
        imagem_url: map[b.imagem_url] ?? b.imagem_url,
      })) as unknown as Banner[];
    },
    staleTime: 60 * 1000,
    refetchInterval: 60 * 1000,
  });

  const { data: popularesRaw, isFetching: materialsLoading, isError: materialsError, isSuccess: materialsReady } = useQuery({
    queryKey: ["sobras-perto-regiao", geoKey, rotationSeedRef.current],
    enabled: !locationLoading && hasValidCoords,
    queryFn: async () => {
      if (!hasValidCoords) return [];
      const response = await supabase.rpc("materiais_perto_de_voce", {
        _lat: lat,
        _lon: lng,
        _limit: 12,
        _raio_km: 50,
        _seed: rotationSeedRef.current,
      });
      if (response.error) throw response.error;
      // A função antiga também pode retornar materiais sem coordenadas.
      // Só exibe anúncios cuja distância foi comprovada dentro da região.
      const data = (response.data ?? []).filter((material) =>
        typeof material.distancia_km === "number" && Number.isFinite(material.distancia_km)
        && material.distancia_km >= 0 && material.distancia_km <= 50,
      );
      const ids = (data ?? []).map((m: any) => m.id);
      if (ids.length === 0) return [];
      const [{ data: fotos }, { data: medidas }] = await Promise.all([
        supabase
          .from("fotos_materiais")
          .select("material_id, url, thumbnail_url, ordem")
          .in("material_id", ids)
          .order("ordem", { ascending: true }),
        supabase.from("materiais").select("id, padrao_id, comprimento_cm, largura_cm, preco_anterior").in("id", ids),
      ]);
      const byMat = new Map<string, any[]>();
      (fotos ?? []).forEach((f: any) => {
        const arr = byMat.get(f.material_id) ?? [];
        arr.push(f);
        byMat.set(f.material_id, arr);
      });
      const medidasByMat = new Map((medidas ?? []).map((material: any) => [material.id, material]));
      const enriched = (data ?? []).map((m: any) => ({
        ...m,
        ...medidasByMat.get(m.id),
        fotos_materiais: byMat.get(m.id) ?? [],
      }));
      const { attachFirstFoto } = await import("@/lib/material-photos");
      return attachFirstFoto(enriched);
    },
  });

  const populares = !locationLoading && hasValidCoords ? popularesRaw ?? [] : [];

  useEffect(() => {
    setVisibleMaterialCount(7);
  }, [geoKey]);

  useEffect(() => {
    const target = loadMoreMaterialsRef.current;
    if (!target || visibleMaterialCount >= populares.length) return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        setVisibleMaterialCount((current) => Math.min(current + 7, populares.length));
      },
      { rootMargin: "160px 0px" },
    );

    observer.observe(target);
    return () => observer.disconnect();
  }, [populares.length, visibleMaterialCount]);

  const visibleMaterials = populares.slice(0, visibleMaterialCount);

  return (
    <div className="safe-top px-5 pt-3">
      <SplashBannerGate userId={user?.id} slug={userPlanSlug} audience={bannerAudience} />
      <div className="flex items-center justify-between">
        {/* The logo asset has transparent padding. Keep the artwork at its
            current size while removing that empty space from the home header. */}
        <div className="h-24 overflow-hidden">
          <Logo size="sm" className="-translate-y-10" />
        </div>
      </div>

      {banners && banners.length > 0 && (
        <div className="mt-2">
          <BannersCarousel banners={banners} />
        </div>
      )}

      <div className="mt-3 grid grid-cols-2 gap-3">
        <Link
          to="/app/buscar"
          search={{
            q: "",
            fabricante_id: "",
            padrao_id: "",
            espessuras: "",
            cidade: "",
            estado: "",
            raio: 50,
            area_min: 0,
            area_max: 0,
            preco_min: 0,
            preco_max: 0,
            qtd_min: 0,
            grain: "",
            ordem: "",
            comp_min: 0,
            larg_min: 0,
            aceitar_giro: 0,
          }}
          className="home-action home-action-search"
          onPointerDown={e => { if (e.button === 0) animateHomeAction(e.currentTarget, e.clientX, e.clientY); }}
          onKeyDown={e => { if (e.key === "Enter" && !e.repeat) animateHomeAction(e.currentTarget); }}
        >
          <HomeActionWaves />
          <span className="home-action-ripple" aria-hidden="true" />
          <span className="home-action-top" aria-hidden="true">
            <span className="home-action-icon"><Search size={25} strokeWidth={2.5} /></span>
          </span>
          <span className="home-action-copy">
            <span className="home-action-title">Buscar<br />Material</span>
          </span>
          <span className="home-action-arrow" aria-hidden="true"><ChevronRight size={25} strokeWidth={3} /></span>
        </Link>
        <Link
          to="/app/anunciar"
          className="home-action home-action-publish"
          onPointerDown={e => { if (e.button === 0) animateHomeAction(e.currentTarget, e.clientX, e.clientY); }}
          onKeyDown={e => { if (e.key === "Enter" && !e.repeat) animateHomeAction(e.currentTarget); }}
        >
          <HomeActionWaves />
          <span className="home-action-ripple" aria-hidden="true" />
          <span className="home-action-top" aria-hidden="true">
            <span className="home-action-icon"><Plus size={27} strokeWidth={2.5} /></span>
          </span>
          <span className="home-action-copy">
            <span className="home-action-title">Anunciar<br />Sobra</span>
          </span>
          <span className="home-action-arrow" aria-hidden="true"><ChevronRight size={25} strokeWidth={3} /></span>
        </Link>
        <Link
          to="/app/pedidos"
          search={{
            novo: 0,
            fabricante_id: "",
            padrao_id: "",
            espessura: "",
            comprimento_cm: 0,
            largura_cm: 0,
            aceitar_giro: 0,
            raio: 50,
          }}
          className="col-span-2 flex items-center gap-3 rounded-[20px] bg-black p-3 text-white shadow-[0_10px_24px_-10px_rgba(0,0,0,0.65)] transition active:scale-[0.98]"
        >
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#fff2e8] dark:bg-secondary">
            <Bell className="h-4 w-4 text-primary" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="text-sm font-bold text-white">Avisos Automáticos</span>
              <span className="rounded-full bg-primary px-2 py-0.5 text-[10px] font-semibold text-white">
                Novidade
              </span>
            </div>
            <p className="mt-0.5 text-xs leading-relaxed text-white/80">
              Cadastre o material que procura e seja avisado quando aparecer uma sobra compatível.
            </p>
          </div>
          <Search className="h-4 w-4 shrink-0 text-white/70" />
        </Link>
      </div>

      <PendingCompanyReviewInvites />

      <div className="mt-4">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Sobras Perto de Você
          </h2>
          <Link
            to="/app/buscar"
            search={{
              q: "",
              fabricante_id: "",
              padrao_id: "",
              espessuras: "",
              cidade: "",
              estado: "",
              raio: 50,
              area_min: 0,
              area_max: 0,
              preco_min: 0,
              preco_max: 0,
              qtd_min: 0,
              grain: "",
              ordem: "",
              comp_min: 0,
              larg_min: 0,
              aceitar_giro: 0,
            }}
            className="text-xs font-semibold text-primary"
          >
            Ver todos
          </Link>
        </div>
        <p className="mb-2 text-xs text-muted-foreground">Anúncios em até 50 km da sua localização de referência.</p>
        {populares.length === 0 && (
          <div className="rounded-2xl border border-border bg-card p-5 text-sm shadow-card">
            <p className="text-muted-foreground" role="status">
              {locationLoading || materialsLoading ? "Buscando anúncios da região…"
                : !hasValidCoords ? "Atualize a localização da sua empresa ou permita o acesso à localização para ver anúncios próximos."
                : materialsError ? "Não foi possível carregar os anúncios. Tente novamente."
                : "Ainda não há anúncios em até 50 km de você."}
            </p>
            {!locationLoading && !materialsLoading && hasValidCoords && materialsReady && !materialsError && (
              <Link
                to="/app/anunciar"
                className="mt-4 flex min-h-12 items-center justify-center gap-2 rounded-xl bg-primary px-4 py-3 text-center font-bold text-primary-foreground shadow-sm transition active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                <Plus size={20} className="shrink-0" aria-hidden="true" />
                Seja o primeiro a anunciar
              </Link>
            )}
          </div>
        )}
        <div className="space-y-2">
          {visibleMaterials.map((m: any) => (
            <Link
              key={m.id}
              to="/app/material/$id"
              params={{ id: m.id }}
              className="flex items-center gap-3 rounded-2xl border border-border bg-card p-3 shadow-card"
            >
              <div className="h-14 w-14 shrink-0 overflow-hidden rounded-xl bg-muted">
                {m.foto ? (
                  <img
                    src={m.foto}
                    alt={m.fotoAlt || m.padrao}
                    loading="lazy"
                    decoding="async"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="grid h-full w-full place-items-center text-muted-foreground text-xs">
                    Sem foto
                  </div>
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate font-semibold">{m.padrao}</div>
                {m.fotoOrigem === "pattern" && (
                  <p className="text-[10px] text-muted-foreground">Imagem ilustrativa do padrão</p>
                )}
                <div className="mt-0.5 truncate text-xs text-muted-foreground">
                  {m.fabricante ?? "—"} · {m.cidade ?? ""}/{m.estado ?? ""}
                  {typeof m.distancia_km === "number" && <> · {m.distancia_km.toFixed(1)} km</>}
                </div>
              </div>
              <div className="relative shrink-0 text-right">
                <div className="text-sm font-bold text-primary">
                  <PreviousMaterialPrice current={Number(m.preco)} previous={m.preco_anterior} />
                  R$ {Number(m.preco).toFixed(2)}
                </div>
                <div className="text-[10px] text-muted-foreground">
                  {formatDimensions(m.comprimento_cm, m.largura_cm)}
                </div>
                <BrilhanteSelo
                  plano_slug={m.plano_slug}
                  plano_vigente={m.plano_vigente}
                  className="mt-1 justify-end"
                />
              </div>
            </Link>
          ))}
          {visibleMaterialCount < populares.length && (
            <div ref={loadMoreMaterialsRef} className="h-2" aria-label="Carregando mais sobras" />
          )}
          {populares && populares.length === 0 && (
            <div className="rounded-2xl border border-dashed border-border bg-card p-6 text-center text-sm text-muted-foreground">
              Nenhuma sobra encontrada por perto ainda.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function BannersCarousel({ banners: allBanners }: { banners: Banner[] }) {
  const [clock,setClock]=useState(Date.now());
  useEffect(()=>{const timer=setInterval(()=>setClock(Date.now()),1000);return()=>clearInterval(timer)},[]);
  const activeIds=allBanners.filter(b=>bannerInDate(b)).map(b=>b.id).join(",");
  const banners=useMemo(()=>allBanners.filter(b=>activeIds.split(",").includes(b.id)),[allBanners,activeIds]);
  const [api, setApi] = useState<CarouselApi>();
  const [current, setCurrent] = useState(0);
  const [tracked, setTracked] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!api) return;
    const onSelect = () => setCurrent(api.selectedScrollSnap());
    onSelect();
    api.on("select", onSelect);
    return () => {
      api.off("select", onSelect);
    };
  }, [api]);

  // Auto-play (duração configurada por banner; padrão 10s)
  useEffect(() => {
    if (!api || banners.length <= 1) return;
    let timeoutId: ReturnType<typeof setTimeout>;
    const schedule = () => {
      const idx = api.selectedScrollSnap();
      const ms = Math.max(1, Math.min(60, banners[idx]?.duracao_segundos ?? 10)) * 1000;
      timeoutId = setTimeout(() => {
        api.scrollNext();
        schedule();
      }, ms);
    };
    schedule();
    return () => clearTimeout(timeoutId);
  }, [api, banners]);

  // View tracking — registra 1x por banner por sessão
  useEffect(() => {
    const b = banners[current];
    if (!b || tracked.has(b.id)) return;
    setTracked((s) => new Set(s).add(b.id));
    trackBanner(b).then(() => {});
  }, [current, banners, tracked]);

  return (
    <div>
      <Carousel setApi={setApi} opts={{ loop: true, align: "start" }}>
        <CarouselContent>
          {banners.map((b) => (
            <CarouselItem key={b.id}>
              <BannerSlide banner={b} />
            </CarouselItem>
          ))}
        </CarouselContent>
      </Carousel>
      {banners.length > 1 && (
        <div className="mt-3 flex justify-center gap-1.5">
          {banners.map((_, i) => (
            <button
              key={i}
              onClick={() => api?.scrollTo(i)}
              className={`h-1.5 rounded-full transition-all ${i === current ? "w-6 bg-primary" : "w-1.5 bg-border"}`}
              aria-label={`Banner ${i + 1}`}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function BannerSlide({ banner }: { banner: Banner }) {
  const trackClick = () => {
    trackBanner(banner,true).then(() => {});
  };
  const isExternal = banner.link?.startsWith("http");

  const hasContent = !!(banner.titulo || banner.subtitulo || banner.botao_texto);

  const content = (
    <div
      className="flex flex-col overflow-hidden rounded-3xl shadow-pop"
      style={{ aspectRatio: "16 / 9.6" }}
    >
      <img
        src={banner.imagem_url}
        alt={banner.titulo ?? ""}
        loading="lazy"
        decoding="async"
        className={`w-full object-cover ${hasContent ? "h-[82.5%]" : "h-full"}`}
      />

      {hasContent && (
        <div className="flex h-[17.5%] items-center justify-between bg-card px-3">
          <div className="min-w-0">
            {banner.titulo && (
              <div className="truncate text-[11px] font-black leading-tight">{banner.titulo}</div>
            )}
          </div>
          {banner.botao_texto &&
            banner.link &&
            (isExternal ? (
              <a
                href={banner.link}
                target="_blank"
                rel="noopener noreferrer"
                onClick={trackClick}
                className="ml-2 inline-flex shrink-0 items-center rounded bg-primary px-1.5 py-0.5 text-[9px] font-bold text-primary-foreground"
              >
                {banner.botao_texto}
              </a>
            ) : (
              <Link
                to={banner.link as any}
                onClick={trackClick}
                className="ml-2 inline-flex shrink-0 items-center rounded bg-primary px-1.5 py-0.5 text-[9px] font-bold text-primary-foreground"
              >
                {banner.botao_texto}
              </Link>
            ))}
          {banner.botao_texto && !banner.link && (
            <span className="ml-2 inline-flex shrink-0 items-center rounded bg-primary px-1.5 py-0.5 text-[9px] font-bold text-primary-foreground opacity-80">
              {banner.botao_texto}
            </span>
          )}
        </div>
      )}
    </div>
  );

  // Sem texto/botão e com link → imagem inteira clicável
  if (banner.link && !banner.botao_texto) {
    return isExternal ? (
      <a
        href={banner.link}
        target="_blank"
        rel="noopener noreferrer"
        onClick={trackClick}
        className="block"
      >
        {content}
      </a>
    ) : (
      <Link to={banner.link as any} onClick={trackClick} className="block">
        {content}
      </Link>
    );
  }
  return content;
}
