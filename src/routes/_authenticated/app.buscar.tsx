import { DEFAULT_MATERIAL_PHOTO, DEFAULT_MATERIAL_PHOTO_ALT } from "@/lib/material-placeholder";
import { PreviousMaterialPrice } from "@/components/previous-material-price";
import { sortMaterialResults } from "@/lib/material-search-order";
import { trackBehavior } from "@/lib/behavior-analytics";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import { ArrowLeft, Search, X, MapPin, Check, ChevronDown, RotateCw } from "lucide-react";
import { Sheet, SheetOptionButton } from "@/components/sheet";
import { supabase } from "@/integrations/supabase/client";
import { useGeolocation } from "@/hooks/use-geolocation";
import { haversineKm, formatDistance } from "@/lib/distance";
import { formatBRL } from "@/lib/whatsapp";
import { formatDimensions } from "@/lib/material-dimensions";
import { GrainBadge } from "@/components/grain";
import { PlanoBadge } from "@/components/premium-badge";
import { Slider } from "@/components/ui/slider";
import { pushRecentSearch } from "@/hooks/use-recent-searches";
import { toast } from "sonner";
import { sortByNome } from "@/lib/sort";

const MAX_COMPRIMENTO_CM = 275;
const MAX_LARGURA_CM = 185;

const searchSchema = z.object({
  q: z.string().optional().default(""),
  fabricante_id: z.string().optional().default(""),
  padrao_id: z.string().optional().default(""),
  espessuras: z.string().optional().default(""), // CSV de valores em mm
  cidade: z.string().optional().default(""),
  estado: z.string().optional().default(""),
  raio: z.coerce.number().optional().default(50),
  area_min: z.coerce.number().optional().default(0),
  area_max: z.coerce.number().optional().default(0),
  preco_min: z.coerce.number().optional().default(0),
  preco_max: z.coerce.number().optional().default(0),
  qtd_min: z.coerce.number().optional().default(0),
  grain: z.enum(["", "vertical", "horizontal"]).optional().default(""),
  ordem: z.string().optional().default(""),
  comp_min: z.coerce.number().optional().default(0),
  larg_min: z.coerce.number().optional().default(0),
  aceitar_giro: z.coerce.number().optional().default(0),
});

function clampDimensionInput(value: string, max: number) {
  if (value === "") return "";
  const numericValue = Number(value);
  if (Number.isNaN(numericValue)) return value;
  if (numericValue > max) return String(max);
  if (numericValue < 0) return "0";
  return value;
}

export const Route = createFileRoute("/_authenticated/app/buscar")({
  validateSearch: (s) => searchSchema.parse(s),
  component: Buscar,
});

type AutoItem = { id: string; nome: string; fabricante: string; fabricante_id: string };

function Buscar() {
  const navigate = useNavigate({ from: "/app/buscar" });
  const params = Route.useSearch();
  const { coords: gpsCoords } = useGeolocation();

  // Localização de referência = a marcenaria cadastrada do usuário (fallback: GPS)
  const { data: minhaEmpresa } = useQuery({
    queryKey: ["minha-empresa-coords"],
    queryFn: async () => {
      const { data: u } = await supabase.auth.getUser();
      if (!u.user) return null;
      const { data } = await supabase
        .from("empresas")
        .select("latitude, longitude, cidade, estado")
        .eq("owner_id", u.user.id)
        .maybeSingle();
      return data;
    },
  });
  const coords =
    minhaEmpresa?.latitude != null && minhaEmpresa?.longitude != null
      ? { lat: minhaEmpresa.latitude, lng: minhaEmpresa.longitude }
      : gpsCoords;

  const selectedOrder = params.ordem === "preco" || params.ordem === "distancia" ? params.ordem : "";

  const raioBusca = Math.min(params.raio, 50);

  const [showFabPicker, setShowFabPicker] = useState(false);
  const [showPadraoPicker, setShowPadraoPicker] = useState(false);
  const [compMinInput, setCompMinInput] = useState(() =>
    params.comp_min > 0 ? String(params.comp_min) : "",
  );
  const [largMinInput, setLargMinInput] = useState(() =>
    params.larg_min > 0 ? String(params.larg_min) : "",
  );
  const compInputRef = useRef<HTMLInputElement>(null);
  const largInputRef = useRef<HTMLInputElement>(null);
  const loadMoreResultsRef = useRef<HTMLDivElement>(null);
  const [visibleResultCount, setVisibleResultCount] = useState(20);
  // Seed estável por montagem → rotação muda a cada nova visita à busca,
  // mas mantém ordem consistente enquanto o usuário interage com filtros.
  const rotationSeedRef = useRef<string>("");
  if (!rotationSeedRef.current) {
    rotationSeedRef.current = Math.random().toString(36).slice(2);
  }
  const rotationSeed = rotationSeedRef.current;

  const espessurasSel = useMemo(
    () => (params.espessuras ? params.espessuras.split(",").filter(Boolean).map(Number) : []),
    [params.espessuras],
  );

  // Catálogo
  const { data: fabricantes } = useQuery({
    queryKey: ["fabricantes"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("fabricantes")
        .select("id, nome")
        .eq("ativo", true)
        .order("ordem");
      if (error) throw error;
      return sortByNome(data as { id: string; nome: string }[]);
    },
  });
  const { data: espessuras } = useQuery({
    queryKey: ["espessuras"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("espessuras")
        .select("id, valor_mm")
        .eq("ativo", true)
        .order("ordem");
      if (error) throw error;
      return data as { id: string; valor_mm: number }[];
    },
  });

  // Espessuras comuns para busca (até 25mm)
  const espessurasBusca = useMemo(
    () => (espessuras ?? []).filter((e) => Number(e.valor_mm) <= 25),
    [espessuras],
  );

  const fabricanteSel = fabricantes?.find((f) => f.id === params.fabricante_id) ?? null;

  // Padrão selecionado (para chip)
  const { data: padraoSel } = useQuery({
    queryKey: ["padrao-sel", params.padrao_id],
    enabled: !!params.padrao_id,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("padroes")
        .select("id, nome, fabricante_id, fabricantes:fabricante_id(nome)")
        .eq("id", params.padrao_id)
        .maybeSingle();
      if (error) throw error;
      return data
        ? ({
            id: data.id,
            nome: data.nome,
            fabricante_id: data.fabricante_id,
            fabricante: (data as any).fabricantes?.nome ?? "",
          } as AutoItem)
        : null;
    },
  });

  const { data, isLoading, isFetching, isError } = useQuery({
    queryKey: ["buscar", params.fabricante_id, params.padrao_id, params.espessuras, selectedOrder, ...(selectedOrder ? [coords?.lat, coords?.lng, params.raio, params.comp_min, params.larg_min, params.aceitar_giro] : [])],
    queryFn: async () => {
      let orderedIds: string[] | undefined;
      if (selectedOrder) {
        const { data: matches, error } = await supabase.rpc("material_search_order" as never, {
          _order: selectedOrder, _lat: coords?.lat ?? null, _lng: coords?.lng ?? null,
          _radius: raioBusca, _manufacturer: params.fabricante_id || null, _pattern: params.padrao_id || null,
          _thickness: espessurasSel, _length: params.comp_min, _width: params.larg_min, _rotate: params.aceitar_giro === 1,
        } as never);
        if (error) throw error;
        orderedIds = ((matches ?? []) as { id: string }[]).map(m => m.id);
        if (!orderedIds.length) return [];
      }
      let query = supabase
        .from("materiais")
        .select(
          "id, padrao, fabricante, fabricante_id, padrao_id, espessura_mm, comprimento_cm, largura_cm, preco, preco_anterior, area_m2, valor_m2, cidade, estado, latitude, longitude, created_at, grain_direction, quantidade, fotos_materiais(url, thumbnail_url, ordem)",
        )
        .eq("status", "ativo")
        .gt("created_at", new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString());
      if (params.padrao_id) query = query.eq("padrao_id", params.padrao_id);
      if (params.fabricante_id) query = query.eq("fabricante_id", params.fabricante_id);
      if (espessurasSel.length) query = query.in("espessura_mm", espessurasSel);
      if (orderedIds) query = query.in("id", orderedIds);
      const { data, error } = await query.limit(120);
      if (error) throw error;
      const { attachFirstFoto } = await import("@/lib/material-photos");
      const list = await attachFirstFoto((data ?? []) as any[]);
      const ids = list.map((m: any) => m.id);
      if (ids.length) {
        const { data: planos } = await supabase.rpc("materiais_planos" as any, { _ids: ids });
        const map = new Map<string, { slug: string; vigente: boolean }>();
        (planos as any[] | null)?.forEach((p) =>
          map.set(p.material_id, { slug: p.plano_slug, vigente: p.plano_vigente }),
        );
        return list.map((m: any) => {
          const p = map.get(m.id);
          return {
            ...m,
            plano_slug: p?.slug ?? null,
            plano_vigente: p?.vigente ?? null,
          };
        });
      }
      return list;
    },
  });

  const effectiveCompMin = Number(compMinInput) || 0;
  const effectiveLargMin = Number(largMinInput) || 0;

  const results = useMemo(() => {
    let list = (data ?? []).map((m: any) => {
      const dist =
        coords && m.latitude != null && m.longitude != null
          ? haversineKm(coords, { lat: m.latitude, lng: m.longitude })
          : null;
      return { ...m, distancia: dist };
    });
    if (raioBusca > 0) {
      list = list.filter((m) => m.distancia == null || m.distancia <= raioBusca);
    }
    if (effectiveCompMin > 0 || effectiveLargMin > 0) {
      list = list.filter((m) => {
        const comprimento = Number(m.comprimento_cm);
        const largura = Number(m.largura_cm);
        const encaixaNormal = comprimento >= effectiveCompMin && largura >= effectiveLargMin;
        const encaixaGirado =
          params.aceitar_giro === 1 &&
          comprimento >= effectiveLargMin &&
          largura >= effectiveCompMin;
        return encaixaNormal || encaixaGirado;
      });
    }
    const hasSel = !!(params.fabricante_id || params.padrao_id);
    const planRank = (m: any) => {
      const slug = m.plano_vigente === false ? "free" : (m.plano_slug ?? "free");
      switch (slug) {
        case "premium":
        case "ultra":
          return 0;
        case "tx":
          return 1;
        default:
          return 2;
      }
    };
    // Hash determinístico por id + seed da sessão → rotação estável dentro do plano
    const hash = (s: string) => {
      let h = 2166136261 >>> 0;
      for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 16777619) >>> 0;
      }
      return h;
    };
    if (selectedOrder) {
      list = sortMaterialResults(list, selectedOrder);
    } else if (hasSel) {
      list.sort((a, b) => {
        const pa = planRank(a);
        const pb = planRank(b);
        if (pa !== pb) return pa - pb;
        // Mesmo plano → rotação pseudo-aleatória por sessão
        return hash(a.id + rotationSeed) - hash(b.id + rotationSeed);
      });
    } else {
      list.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
      list = list.slice(0, 20);
    }
    return list;
  }, [data, coords, params, effectiveCompMin, effectiveLargMin, raioBusca, rotationSeed, selectedOrder]);

  const hasSelection = !!(params.fabricante_id || params.padrao_id);
  const visibleResults = results.slice(0, visibleResultCount);
  const lastSearchMetric = useRef("");
  useEffect(() => {
    if (isLoading || isFetching || isError || !data) return;
    // Signature stays in memory; no query text or dimensions are sent to analytics.
    const signature = JSON.stringify([params, effectiveCompMin, effectiveLargMin, results.length]);
    if (signature === lastSearchMetric.current) return;
    const timer = window.setTimeout(() => {
      lastSearchMetric.current = signature;
      trackBehavior("search_result", results.length ? "com_resultados" : "sem_resultados");
    }, 1500);
    return () => clearTimeout(timer);
  }, [data, isLoading, isFetching, isError, params, effectiveCompMin, effectiveLargMin, results.length]);


  useEffect(() => {
    setVisibleResultCount(20);
  }, [
    params.fabricante_id,
    params.padrao_id,
    params.espessuras,
    params.raio,
    params.comp_min,
    params.larg_min,
    params.aceitar_giro,
    params.ordem,
  ]);

  useEffect(() => {
    const target = loadMoreResultsRef.current;
    if (!target || visibleResultCount >= results.length) return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        setVisibleResultCount((current) => Math.min(current + 20, results.length));
      },
      { rootMargin: "240px 0px" },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [results.length, visibleResultCount]);

  const update = useCallback(
    (patch: Partial<typeof params>) => {
      trackBehavior("action", "filtrar");
      return navigate({
        search: (prev: any) => ({ ...prev, ...patch }) as any,
        replace: true,
        resetScroll: false,
      });
    },
    [navigate],
  );

  useEffect(() => {
    if (typeof document !== "undefined" && document.activeElement === compInputRef.current) return;
    const next = params.comp_min > 0 ? String(params.comp_min) : "";
    setCompMinInput((current) => (current === next ? current : next));
  }, [params.comp_min]);

  useEffect(() => {
    if (typeof document !== "undefined" && document.activeElement === largInputRef.current) return;
    const next = params.larg_min > 0 ? String(params.larg_min) : "";
    setLargMinInput((current) => (current === next ? current : next));
  }, [params.larg_min]);

  useEffect(() => {
    const compMin = Number(compMinInput) || 0;
    const largMin = Number(largMinInput) || 0;
    if (compMin === params.comp_min && largMin === params.larg_min) return;

    const timer = window.setTimeout(() => {
      update({ comp_min: compMin, larg_min: largMin });
    }, 500);

    return () => window.clearTimeout(timer);
  }, [compMinInput, largMinInput, params.comp_min, params.larg_min, update]);

  // Salva a busca recente quando há termo, padrão ou fabricante selecionado
  useEffect(() => {
    const label = padraoSel?.nome || (params.q && params.q.trim()) || fabricanteSel?.nome || "";
    if (!label) return;
    const t = setTimeout(() => {
      pushRecentSearch({
        label,
        params: {
          q: params.q || undefined,
          padrao_id: params.padrao_id || undefined,
          fabricante_id: params.fabricante_id || undefined,
          espessuras: params.espessuras || undefined,
        },
      });
    }, 800);
    return () => clearTimeout(t);
  }, [
    params.q,
    params.padrao_id,
    params.fabricante_id,
    params.espessuras,
    padraoSel?.nome,
    fabricanteSel?.nome,
  ]);

  const toggleEspessura = (v: number) => {
    const set = new Set<number>(espessurasSel);
    if (set.has(v)) set.delete(v);
    else set.add(v);
    const arr: number[] = Array.from(set);
    arr.sort((a, b) => a - b);
    update({ espessuras: arr.join(",") });
  };

  const breadcrumb = [
    fabricanteSel?.nome,
    padraoSel?.nome ?? null,
    espessurasSel.length ? espessurasSel.map((e: number) => `${e}mm`).join("+") : null,
    raioBusca > 0 ? `até ${raioBusca}km` : null,
  ]
    .filter(Boolean)
    .join(" • ");

  const showFilters = !!(params.fabricante_id || params.padrao_id);

  return (
    <div className="safe-top px-5 pt-4 pb-10">
      <header className="flex items-center gap-2">
        <Link to="/app" className="grid h-10 w-10 place-items-center rounded-xl bg-secondary">
          <ArrowLeft className="h-5 w-5" />
        </Link>
        <h1 className="text-xl font-black">Buscar material</h1>
      </header>

      <div className="mt-5 space-y-5">
        {/* ============ BLOCO: MATERIAL ============ */}
        <Section title="Material">
          <FieldLabel label="Fabricante">
            <button
              onClick={() => setShowFabPicker(true)}
              className={`group flex h-12 w-full items-center justify-between gap-2 rounded-2xl border-2 bg-card px-4 text-sm font-semibold shadow-sm transition hover:border-primary focus:border-primary focus:outline-none active:border-primary ${
                fabricanteSel
                  ? "border-primary/60 text-foreground"
                  : "border-border text-foreground"
              }`}
            >
              <span className="truncate">
                {fabricanteSel?.nome ?? (
                  <span className="font-medium text-muted-foreground">Selecione o fabricante</span>
                )}
              </span>
              <span className="flex shrink-0 items-center gap-1.5">
                {fabricanteSel && (
                  <X
                    className="h-4 w-4 text-muted-foreground hover:text-foreground"
                    onClick={(e) => {
                      e.stopPropagation();
                      update({ fabricante_id: "", padrao_id: "", q: "" });
                    }}
                  />
                )}
                <span className="flex h-6 w-6 items-center justify-center rounded-full bg-secondary transition group-hover:bg-primary/10">
                  <ChevronDown className="h-4 w-4 text-foreground" />
                </span>
              </span>
            </button>
          </FieldLabel>

          <FieldLabel label="Cor / Padrão">
            <button
              onClick={() => {
                if (fabricanteSel) setShowPadraoPicker(true);
              }}
              disabled={!fabricanteSel}
              className={`group flex h-12 w-full items-center justify-between gap-2 rounded-2xl border-2 px-4 text-sm font-semibold shadow-sm transition hover:border-primary focus:border-primary focus:outline-none active:border-primary ${
                !fabricanteSel
                  ? "cursor-not-allowed border-dashed border-border bg-secondary/40 text-muted-foreground hover:border-border"
                  : padraoSel
                    ? "border-primary/60 bg-card text-foreground"
                    : "border-border bg-card text-foreground"
              }`}
            >
              <span className="truncate">
                {!fabricanteSel
                  ? "Escolha o fabricante primeiro"
                  : (padraoSel?.nome ?? (
                      <span className="font-medium text-muted-foreground">
                        Selecione a cor / padrão
                      </span>
                    ))}
              </span>
              <span className="flex shrink-0 items-center gap-1.5">
                {padraoSel && (
                  <X
                    className="h-4 w-4 text-muted-foreground hover:text-foreground"
                    onClick={(e) => {
                      e.stopPropagation();
                      update({ padrao_id: "", q: "" });
                    }}
                  />
                )}
                <span
                  className={`flex h-6 w-6 items-center justify-center rounded-full transition ${fabricanteSel ? "bg-secondary group-hover:bg-primary/10" : "bg-secondary"}`}
                >
                  <ChevronDown
                    className={`h-4 w-4 transition ${fabricanteSel ? "text-foreground" : "text-muted-foreground"}`}
                  />
                </span>
              </span>
            </button>
          </FieldLabel>
        </Section>

        {/* ============ BLOCO: FILTROS (aparece aos poucos) ============ */}
        {showFilters && (
          <Section title="Filtros">
            {/* Espessuras */}
            <FieldLabel label="Espessura">
              <div className="grid grid-cols-4 gap-2">
                {espessurasBusca.map((e) => {
                  const v = Number(e.valor_mm);
                  const active = espessurasSel.includes(v);
                  return (
                    <button
                      key={e.id}
                      onClick={() => toggleEspessura(v)}
                      className={`rounded-xl py-2.5 text-xs font-bold transition ${
                        active
                          ? "bg-primary text-primary-foreground shadow-card"
                          : "bg-card text-foreground ring-1 ring-border"
                      }`}
                    >
                      {v}mm
                    </button>
                  );
                })}
              </div>
              {espessurasSel.length > 0 && (
                <button
                  onClick={() => update({ espessuras: "" })}
                  className="mt-2 text-xs font-semibold text-primary"
                >
                  Limpar espessuras
                </button>
              )}
            </FieldLabel>

            {/* Medidas da chapa */}
            <div>
              <div className="grid grid-cols-2 gap-3">
                <FieldLabel label="Comprimento (cm)">
                  <input
                    ref={compInputRef}
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={MAX_COMPRIMENTO_CM}
                    placeholder={`ex: ${MAX_COMPRIMENTO_CM}`}
                    value={compMinInput}
                    onChange={(e) =>
                      setCompMinInput(clampDimensionInput(e.target.value, MAX_COMPRIMENTO_CM))
                    }
                    className={inputCls}
                  />
                  <span className="mt-1.5 inline-flex rounded-full bg-primary/10 px-2 py-1 text-[11px] font-black uppercase leading-tight text-primary">
                    Comprimento = sentido do veio
                  </span>
                </FieldLabel>
                <FieldLabel label="Largura (cm)">
                  <input
                    ref={largInputRef}
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={MAX_LARGURA_CM}
                    placeholder={`ex: ${MAX_LARGURA_CM}`}
                    value={largMinInput}
                    onChange={(e) =>
                      setLargMinInput(clampDimensionInput(e.target.value, MAX_LARGURA_CM))
                    }
                    className={inputCls}
                  />
                </FieldLabel>
              </div>
              {(effectiveCompMin > 0 || effectiveLargMin > 0) && (
                <>
                  <button
                    type="button"
                    onClick={() => update({ aceitar_giro: params.aceitar_giro === 1 ? 0 : 1 })}
                    aria-pressed={params.aceitar_giro === 1}
                    className={`mt-3 flex w-full items-center gap-3 rounded-2xl border-2 p-3 text-left transition ${
                      params.aceitar_giro === 1
                        ? "border-primary bg-primary/10"
                        : "border-border bg-card"
                    }`}
                  >
                    <span
                      className={`grid h-10 w-10 shrink-0 place-items-center rounded-full ${
                        params.aceitar_giro === 1
                          ? "bg-primary text-primary-foreground"
                          : "bg-secondary text-muted-foreground"
                      }`}
                    >
                      <RotateCw className="h-5 w-5" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-bold">Aceitar peça girada</span>
                      <span className="block text-xs leading-relaxed text-muted-foreground">
                        200x50cm também aceita 50x200cm. Ideal para chapas sem sentido de veio.
                      </span>
                    </span>
                    <span
                      className={`h-5 w-9 shrink-0 rounded-full p-0.5 transition ${
                        params.aceitar_giro === 1 ? "bg-primary" : "bg-border"
                      }`}
                    >
                      <span
                        className={`block h-4 w-4 rounded-full bg-white transition-transform ${
                          params.aceitar_giro === 1 ? "translate-x-4" : "translate-x-0"
                        }`}
                      />
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCompMinInput("");
                      setLargMinInput("");
                      update({ comp_min: 0, larg_min: 0, aceitar_giro: 0 });
                    }}
                    className="mt-2 text-xs font-semibold text-primary"
                  >
                    Limpar medidas
                  </button>
                </>
              )}
            </div>

            {/* Distância slider */}
            <div className="rounded-2xl bg-secondary px-4 py-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-sm font-bold">
                  <MapPin className="h-4 w-4 text-primary" />
                  Raio de busca
                </span>
                <span className="text-sm font-black text-primary">{raioBusca} km</span>
              </div>
              <Slider
                value={[Math.min(params.raio, 50)]}
                min={0}
                max={50}
                step={1}
                onValueChange={(v) => update({ raio: v[0] ?? 0 })}
              />
              <div className="mt-1 flex justify-between text-[10px] font-semibold text-muted-foreground">
                <span>0 km</span>
                <span>50 km</span>
              </div>
            </div>
          </Section>
        )}

        {/* ============ RESULTADOS ============ */}
        <div className="space-y-3">
          <label className="block text-sm font-bold">
            Ordenar resultados
            <select className={`${inputCls} mt-2`} value={selectedOrder} onChange={e => void update({ ordem: e.target.value })}>
              <option value="">Ordem padrão</option>
              <option value="preco">Mais barato primeiro</option>
              <option value="distancia" disabled={!coords}>Mais perto primeiro</option>
            </select>
          </label>
          <p className="text-xs text-muted-foreground">
            {!coords ? "Para ordenar por distância, cadastre seu endereço ou permita a localização." : selectedOrder === "distancia" ? "Distância a partir da sua marcenaria cadastrada ou, na falta dela, da localização do aparelho. Anúncios sem localização ficam no final." : selectedOrder === "preco" ? "Do menor para o maior preço anunciado." : ""}
          </p>
          {isError && <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm">Não foi possível carregar os resultados. Tente novamente.</p>}
          {breadcrumb && (
            <div className="line-clamp-2 text-xs font-semibold text-foreground">{breadcrumb}</div>
          )}
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-sm font-black uppercase tracking-wider text-foreground">
              {selectedOrder === "preco" ? "Mais baratos" : selectedOrder === "distancia" ? "Mais próximos" : hasSelection ? "Compatíveis com sua busca" : "Últimos anunciados"}
            </h2>
            <span className="text-[11px] uppercase tracking-wider text-muted-foreground">
              {isLoading
                ? "Buscando…"
                : `${results.length} ${results.length === 1 ? "anúncio" : "anúncios"}`}
            </span>
          </div>
          {!hasSelection && !isLoading && results.length > 0 && (
            <p className="text-xs text-muted-foreground">
              Selecione fabricante e cor acima para ver apenas os compatíveis.
            </p>
          )}

          {!isLoading && !isError && results.length === 0 && (
            <div className="rounded-2xl border border-dashed border-border bg-card p-8 text-center">
              <div className="mb-1 text-base font-bold text-foreground">
                Nenhum material encontrado no momento.
              </div>
              <p className="mx-auto mb-5 max-w-xs text-sm text-muted-foreground">
                Registre uma busca automática e te avisamos assim que alguém anunciar este material
                perto de você.
              </p>
              <Link
                to="/app/pedidos"
                search={{
                  novo: 1,
                  fabricante_id: params.fabricante_id || "",
                  padrao_id: params.padrao_id || "",
                  espessura: espessurasSel[0]?.toString() || "",
                  comprimento_cm: effectiveCompMin || 0,
                  largura_cm: effectiveLargMin || 0,
                  aceitar_giro: params.aceitar_giro,
                  raio: params.raio,
                }}
                className="inline-flex h-12 items-center justify-center gap-2 rounded-2xl bg-primary px-5 text-sm font-bold text-primary-foreground shadow-pop active:scale-[0.98]"
              >
                <Search className="h-4 w-4" /> Registrar Busca Automática
              </Link>
            </div>
          )}

          {visibleResults.map((m: any) => (
            <Link
              key={m.id}
              to="/app/material/$id"
              params={{ id: m.id }}
              className="block overflow-hidden rounded-2xl border border-border bg-card shadow-card transition active:scale-[0.99]"
            >
              <div className="flex">
                <div className="h-28 w-28 shrink-0 bg-secondary">
                  {m.foto ? (
                    <img
                      src={m.foto}
                      alt={m.foto === DEFAULT_MATERIAL_PHOTO ? DEFAULT_MATERIAL_PHOTO_ALT : m.padrao}
                      loading="lazy"
                      decoding="async"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="grid h-full place-items-center text-xs text-muted-foreground">
                      sem foto
                    </div>
                  )}
                </div>
                <div className="min-w-0 flex-1 p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate font-bold">
                        <span className="truncate">{m.padrao}</span>
                      </div>
                      <div className="truncate text-xs text-muted-foreground">
                        {m.fabricante ?? "—"} · {Number(m.espessura_mm)}mm
                      </div>
                    </div>
                    <div className="shrink-0 text-right">
                      <div className="text-sm font-black text-primary">
                        <PreviousMaterialPrice current={Number(m.preco)} previous={m.preco_anterior} />
                          {formatBRL(Number(m.preco))}
                      </div>
                      <div className="text-[10px] text-muted-foreground">
                        {formatDimensions(m.comprimento_cm, m.largura_cm)}
                      </div>
                      <PlanoBadge
                        plano_slug={m.plano_slug}
                        plano_vigente={m.plano_vigente}
                        className="mt-1 justify-end"
                      />
                    </div>
                  </div>
                  <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                    <span className="truncate">
                      {m.cidade ?? ""}
                      {m.cidade ? "/" : ""}
                      {m.estado ?? ""}
                    </span>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {m.grain_direction && (
                        <GrainBadge grain={m.grain_direction} espessura={m.espessura_mm} />
                      )}
                      <span className="font-semibold text-accent">
                        {formatDistance(m.distancia)}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </Link>
          ))}
          {visibleResultCount < results.length && (
            <div ref={loadMoreResultsRef} className="h-2" aria-label="Carregando mais resultados" />
          )}
        </div>
      </div>

      {showFabPicker && (
        <FabricantePicker
          fabricantes={fabricantes ?? []}
          selected={params.fabricante_id}
          onClose={() => setShowFabPicker(false)}
          onSelect={(id) => {
            // Trocar fabricante limpa o padrão escolhido
            update({ fabricante_id: id, padrao_id: "", q: "" });
            setShowFabPicker(false);
          }}
        />
      )}
      {showPadraoPicker && fabricanteSel && (
        <PadraoPicker
          fabricanteId={params.fabricante_id}
          fabricanteNome={fabricanteSel.nome}
          selected={params.padrao_id}
          onClose={() => setShowPadraoPicker(false)}
          onSelect={(item) => {
            update({
              q: item?.nome ?? "",
              padrao_id: item?.id ?? "",
            });
            setShowPadraoPicker(false);
          }}
        />
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
        {label}
      </span>
      {children}
    </label>
  );
}

const inputCls =
  "h-12 w-full rounded-2xl border-2 border-border bg-card px-4 text-sm font-semibold shadow-sm outline-none transition focus:border-primary";

function FieldLabel({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
        {label}
      </span>
      {children}
    </label>
  );
}

function FieldGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="block">
      <span className="mb-1.5 block text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
        {label}
      </span>
      {children}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-3xl bg-card p-4 ring-1 ring-border">
      <h2 className="mb-3 text-xs font-black uppercase tracking-wider text-primary">{title}</h2>
      <div className="space-y-4">{children}</div>
    </section>
  );
}

function FabricantePicker({
  fabricantes,
  selected,
  onClose,
  onSelect,
}: {
  fabricantes: { id: string; nome: string }[];
  selected: string;
  onClose: () => void;
  onSelect: (id: string) => void;
}) {
  return (
    <Sheet title="Selecionar Fabricante" onClose={onClose}>
      <div
        data-sheet-scroll
        className="min-h-0 flex-1 touch-pan-y overflow-y-auto overscroll-contain pb-2"
        style={{ WebkitOverflowScrolling: "touch" }}
      >
        <SheetOptionButton
          onSelect={() => onSelect("")}
          className="flex min-h-[56px] w-full touch-pan-y select-none items-center justify-between px-4 py-3 text-left text-sm hover:bg-secondary active:bg-secondary"
        >
          <span className="font-semibold text-muted-foreground">Todos os fabricantes</span>
          {!selected && <Check className="h-4 w-4 text-primary" />}
        </SheetOptionButton>
        {fabricantes.map((f) => (
          <SheetOptionButton
            key={f.id}
            onSelect={() => onSelect(f.id)}
            className="flex min-h-[56px] w-full touch-pan-y select-none items-center justify-between px-4 py-3 text-left text-sm hover:bg-secondary active:bg-secondary"
          >
            <span className="font-semibold">{f.nome}</span>
            {selected === f.id && <Check className="h-4 w-4 text-primary" />}
          </SheetOptionButton>
        ))}
      </div>
      <div className="border-t border-border p-3">
        <button
          type="button"
          onClick={onClose}
          className="h-12 w-full rounded-xl bg-secondary text-sm font-bold"
        >
          Cancelar
        </button>
      </div>
    </Sheet>
  );
}

function PadraoPicker({
  fabricanteId,
  fabricanteNome,
  selected,
  onClose,
  onSelect,
}: {
  fabricanteId: string;
  fabricanteNome: string;
  selected: string;
  onClose: () => void;
  onSelect: (item: AutoItem | null) => void;
}) {
  const [q, setQ] = useState("");
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: ["padroes-auto", fabricanteId],
    queryFn: async ({ signal }) => {
      const rows = [];
      let cursor: string | undefined;
      for (;;) {
        let query = supabase.from("padroes")
          .select("id, nome, fabricante_id, fabricantes:fabricante_id(nome)")
          .order("id").limit(500);
        if (fabricanteId) query = query.eq("fabricante_id", fabricanteId);
        if (cursor) query = query.gt("id", cursor);
        const { data: page, error } = await query.abortSignal(signal);
        if (error) throw error;
        if (!page?.length) break;
        rows.push(...page);
        cursor = page[page.length - 1].id;
      }
      return sortByNome(
        rows.map((p: any) => ({
          id: p.id,
          nome: p.nome,
          fabricante_id: p.fabricante_id,
          fabricante: p.fabricantes?.nome ?? "",
        })) as AutoItem[],
      );
    },
  });

  const filtered = useMemo(() => {
    const normalize = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("pt-BR");
    const term = normalize(q.trim());
    return (data ?? []).filter(item => normalize(item.nome).includes(term));
  }, [data, q]);

  return (
    <Sheet title="Selecionar Cor / Padrão" onClose={onClose}>
      <div className="px-4 pb-2">
        <div className="flex h-11 items-center gap-2 rounded-xl border border-border bg-card px-3">
          <Search className="h-4 w-4 text-muted-foreground" />
          <input value={q} onChange={event => setQ(event.target.value)} aria-label="Buscar cor ou padrão" placeholder={`Buscar padrão ${fabricanteNome}`} className="h-full min-w-0 flex-1 bg-transparent text-sm outline-none" />
          {q && <button type="button" aria-label="Limpar busca de padrão" onClick={()=>setQ("")} className="p-2"><X className="h-4 w-4"/></button>}
        </div>
      </div>
      <div
        data-sheet-scroll
        className="min-h-0 flex-1 touch-pan-y overflow-y-auto overscroll-contain pb-2"
        style={{ WebkitOverflowScrolling: "touch" }}
      >
        <SheetOptionButton
          onSelect={() => onSelect(null)}
          className="flex min-h-[56px] w-full touch-pan-y select-none items-center justify-between px-4 py-3 text-left text-sm hover:bg-secondary active:bg-secondary"
        >
          <span className="font-semibold text-muted-foreground">Qualquer padrão</span>
        </SheetOptionButton>
        {filtered.map((item) => (
          <SheetOptionButton
            key={item.id}
            onSelect={() => {
              onSelect(item);
              toast.success(`Padrão selecionado: ${item.nome}`, { duration: 1000 });
            }}
            className="flex min-h-[56px] w-full touch-pan-y select-none items-center justify-between gap-2 px-4 py-3 text-left text-sm hover:bg-secondary active:bg-secondary"
          >
            <span className="min-w-0 flex-1 truncate font-semibold">{item.nome}</span>
            {selected === item.id && <Check className="h-4 w-4 shrink-0 text-primary"/>}
            <span className="shrink-0 text-xs text-muted-foreground">{item.fabricante}</span>
          </SheetOptionButton>
        ))}
        {isPending && <p className="px-4 py-8 text-center text-sm text-muted-foreground">Carregando padrões…</p>}
        {isError && <div role="alert" className="px-4 py-4 text-sm">Não foi possível carregar os padrões. <button type="button" className="underline" onClick={()=>void refetch()}>Tentar novamente</button></div>}
        {!isPending && !isError && filtered.length === 0 && (
          <div className="px-4 py-8 text-center text-xs text-muted-foreground">
            Nenhum padrão encontrado.
          </div>
        )}
      </div>
      <div className="border-t border-border p-3">
        <button
          type="button"
          onClick={onClose}
          className="h-12 w-full rounded-xl bg-secondary text-sm font-bold"
        >
          Cancelar
        </button>
      </div>
    </Sheet>
  );
}
