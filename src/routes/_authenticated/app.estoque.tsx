import { EditMaterialPriceDialog } from "@/components/edit-material-price-dialog";
import { PreviousMaterialPrice } from "@/components/previous-material-price";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import { toast } from "sonner";
import {
  ArrowLeft,
  Eye,
  MessageCircle,
  MoreVertical,
  RefreshCw,
  CheckCircle2,
  Trash2,
  Pencil,
  Pause,
  Play,
  Search,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { formatDimensions } from "@/lib/material-dimensions";
import { formatBRL } from "@/lib/whatsapp";
import { normalizeStockSearch, stockSearchPattern } from "@/lib/stock-search";

export const Route = createFileRoute("/_authenticated/app/estoque")({
  validateSearch: (s) =>
    z.object({
      tab: z.enum(["todos", "ativo", "pausado", "expirado", "vendido"]).optional(),
      q: z.string().max(200).optional().catch(undefined),
      ordem: z.enum(["alfabetica", "antigos", "recentes"]).optional().catch(undefined),
    }).parse(s),
  component: Estoque,
});

type Tab = "todos" | "ativo" | "pausado" | "expirado" | "vendido";
const stockStatusLabels: Record<string, string> = {
  ativo: "Ativo",
  pausado: "Pausado",
  expirado: "Expirado",
  vendido: "Vendido",
  em_revisao: "Em revisão",
  suspenso: "Suspenso",
  arquivado: "Arquivado",
};
type StockMutation = {
  id: string;
  action: "vender" | "excluir" | "renovar" | "pausar" | "reativar";
  valor?: number;
};

function Estoque() {
  const sp = Route.useSearch();
  const navigate = useNavigate({ from: "/app/estoque" });
  const tab: Tab = sp.tab ?? "todos";
  const order = sp.ordem ?? "recentes";
  const searchInput = sp.q ?? "";
  const normalizedSearch = normalizeStockSearch(searchInput);
  const [debouncedSearch, setDebouncedSearch] = useState(normalizedSearch);
  const mutationLocked = useRef(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(normalizedSearch), 300);
    return () => window.clearTimeout(timer);
  }, [normalizedSearch]);

  const isSearchDebouncing = normalizedSearch !== debouncedSearch;
  const updateView = (patch: Partial<typeof sp>) => {
    setOpen(null);
    void navigate({ search: previous => ({ ...previous, ...patch }), replace: true, resetScroll: false });
  };
  const qc = useQueryClient();
  const [open, setOpen] = useState<string | null>(null);
  const [sellModal, setSellModal] = useState<{ id: string; preco: number } | null>(null);
  const [sellValue, setSellValue] = useState("");
  const [editPrice, setEditPrice] = useState<{id:string;title:string;price:number}|null>(null);

  const { data, isPending, isFetching, isError, refetch } = useQuery({
    queryKey: ["meu-estoque", tab, debouncedSearch],
    enabled: !isSearchDebouncing,
    queryFn: async () => {
      const { data: u, error: authError } = await supabase.auth.getUser();
      if (authError) throw authError;
      if (!u.user) throw new Error("Sua sessão expirou. Entre novamente.");
      const { data: emp, error: companyError } = await supabase
        .from("empresas")
        .select("id")
        .eq("owner_id", u.user.id)
        .maybeSingle();
      if (companyError) throw companyError;
      if (!emp) return [];
      let query = supabase
        .from("materiais")
        .select(
          "id, padrao_id, padrao, fabricante, espessura_mm, comprimento_cm, largura_cm, preco, preco_anterior, area_m2, status, material_is_current, views, contatos, valor_vendido, created_at, fotos_materiais(url, thumbnail_url, ordem)",
        )
        .eq("empresa_id", emp.id);
      if (tab === "vendido" || tab === "pausado") {
        query = query.eq("status", tab);
      } else if (tab === "expirado") {
        query = query.in("status", ["ativo", "expirado"]).filter("material_is_current", "eq", false);
      } else if (tab === "ativo") {
        query = query.eq("status", "ativo").filter("material_is_current", "eq", true);
      }
      if (debouncedSearch) {
        query = query.filter("stock_search_text", "imatch", stockSearchPattern(debouncedSearch));
      }
      const { data, error } = await query.order("created_at", { ascending: false });
      if (error) throw error;
      const { attachFirstFoto } = await import("@/lib/material-photos");
      return await attachFirstFoto((data ?? []) as any[]);
    },
  });

  const isSearching = isSearchDebouncing || isPending;

  const orderedMaterials = useMemo(() => {
    return [...(data ?? [])].sort((a, b) => {
      if (order === "alfabetica") {
        const byName = (a.padrao ?? "").localeCompare(b.padrao ?? "", "pt-BR", {
          sensitivity: "base", numeric: true,
        });
        if (byName) return byName;
      }
      const byDate = Date.parse(a.created_at) - Date.parse(b.created_at);
      return (order === "antigos" ? byDate : -byDate) || a.id.localeCompare(b.id);
    });
  }, [data, order]);

  const mut = useMutation({
    mutationFn: async ({ id, action, valor }: StockMutation) => {
      if (action === "pausar" || action === "reativar") {
        const { data, error } = await supabase.rpc("set_my_material_paused", {
          _material_id: id,
          _paused: action === "pausar",
        });
        if (error) throw error;
        const result = data as { ok?: boolean; renewed?: boolean; error?: string } | null;
        if (!result?.ok) {
          throw new Error(result?.error || "Não foi possível atualizar o anúncio");
        }
        return { renewed: result.renewed === true };
      }
      if (action === "excluir") {
        const { data, error } = await supabase.functions.invoke("delete-material", {
          body: { material_id: id },
        });
        if (error) throw error;
        if (!data?.ok) throw new Error(data?.error || "Não foi possível excluir o anúncio");
        return { renewed: false };
      }
      if (action === "vender") {
        const { error } = await supabase
          .from("materiais")
          .update({ status: "vendido", valor_vendido: valor ?? null })
          .eq("id", id);
        if (error) throw error;
        return { renewed: false };
      }
      const { error } = await supabase.rpc("renew_material", { _material_id: id });
      if (error) throw error;
      return { renewed: false };
    },
    onSuccess: async (result, { action }) => {
      const messages = {
        pausar: "Anúncio pausado e guardado no seu estoque.",
        reativar: result.renewed
          ? "Anúncio reativado e renovado por 30 dias."
          : "Anúncio reativado.",
        vender: "Anúncio marcado como vendido.",
        excluir: "Anúncio excluído.",
        renovar: "Anúncio renovado.",
      };
      toast.success(messages[action]);
      setOpen(null);
      setSellModal(null);
      setSellValue("");
      await Promise.all(
        [
          "meu-estoque", "buscar", "material", "empresa-materiais", "empresa-publica",
          "sobras-perto-regiao", "perfil", "plan-status", "admin-company-material-counts",
          "admin-empresas-full", "admin-empresa", "admin-dash", "admin-recent-materials",
          "admin-recent-companies",
        ].map((key) => qc.invalidateQueries({ queryKey: [key] })),
      );
    },
    onError: (e: any) => toast.error(e?.message || "Não foi possível atualizar o anúncio."),
    onSettled: () => { mutationLocked.current = false; },
  });

  const runMutation = (variables: StockMutation) => {
    if (mutationLocked.current) return;
    mutationLocked.current = true;
    mut.mutate(variables);
  };

  const openSellModal = (id: string, preco: number) => {
    setSellModal({ id, preco });
    setSellValue(String(preco ?? ""));
  };

  const confirmSell = () => {
    if (!sellModal) return;
    const v = Number(String(sellValue).replace(",", "."));
    if (!v || v <= 0) {
      toast.error("Informe um valor válido");
      return;
    }
    runMutation({ id: sellModal.id, action: "vender", valor: v });
  };

  return (
    <div className="safe-top px-5 pt-4">
      <header className="flex items-center gap-2">
        <Link to="/app" className="grid h-10 w-10 place-items-center rounded-xl bg-secondary">
          <ArrowLeft className="h-5 w-5" />
        </Link>
        <h1 className="text-xl font-black">Meu estoque</h1>
      </header>

      <div className="mt-5 grid grid-cols-2 gap-2 rounded-2xl bg-secondary p-1 sm:grid-cols-5">
        {(["todos", "ativo", "pausado", "expirado", "vendido"] as Tab[]).map((t) => (
          <button
            key={t}
            type="button"
            aria-pressed={tab === t}
            onClick={() => updateView({ tab: t })}
            className={`${t === "todos" ? "col-span-2 sm:col-span-1" : ""} rounded-xl px-3 py-2 text-sm font-semibold capitalize transition ${tab === t ? "bg-card shadow-card text-foreground" : "text-muted-foreground"}`}
          >
            {t === "todos" ? "Todos" : t === "ativo" ? "Ativos" : t === "pausado" ? "Pausados" : t === "vendido" ? "Vendidos" : "Expirados"}
          </button>
        ))}
      </div>

      <p className="mt-3 text-xs text-muted-foreground">
        Com assinatura válida, seus anúncios não expiram. No plano grátis, a validade é de 30 dias.
      </p>
      <p className="mt-2 text-xs text-muted-foreground">
        Pausados ficam guardados no seu estoque e não aparecem para outros clientes.
      </p>

      <label className="mt-4 block text-sm font-semibold">
        Buscar no estoque
        <span className="relative mt-2 block">
          <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-4 h-4 w-4 text-muted-foreground" />
          <input
            type="search"
            value={searchInput}
            onChange={(event) => updateView({ q: event.target.value || undefined })}
            placeholder="Nome do padrão ou fabricante"
            maxLength={200}
            className="h-12 w-full rounded-xl border border-border bg-card pl-10 pr-3 text-sm text-foreground outline-none focus:border-primary"
          />
        </span>
      </label>

      <label className="mt-4 block text-sm font-semibold">
        Ordenar anúncios
        <select
          value={order}
          onChange={event => updateView({ ordem: event.target.value as NonNullable<typeof sp.ordem> })}
          className="mt-2 h-12 w-full rounded-xl border border-border bg-card px-3 text-sm text-foreground outline-none focus:border-primary"
        >
          <option value="recentes">Mais novo primeiro</option>
          <option value="antigos">Mais antigo primeiro</option>
          <option value="alfabetica">Ordem alfabética (A–Z)</option>
        </select>
      </label>

      <div className="mt-4 space-y-2 pb-10" aria-busy={isSearching || isFetching}>
        {!isSearching && isFetching && (
          <p role="status" className="text-center text-xs text-muted-foreground">
            Atualizando anúncios…
          </p>
        )}
        {isSearching && (
          <p role="status" className="py-8 text-center text-sm text-muted-foreground">
            Buscando anúncios…
          </p>
        )}
        {!isSearching && !isFetching && isError && (
          <div role="alert" className="rounded-2xl border border-border bg-card p-6 text-center text-sm">
            <p>Não foi possível carregar seu estoque.</p>
            <button type="button" onClick={() => void refetch()} className="mt-3 font-semibold text-primary">
              Tentar novamente
            </button>
          </div>
        )}
        {!isSearching && !isFetching && !isError && orderedMaterials.length === 0 && (
          <div role="status" className="rounded-2xl border border-dashed border-border bg-card p-8 text-center text-sm text-muted-foreground">
            {debouncedSearch ? "Nenhum anúncio encontrado nesta aba." : "Nenhum anúncio aqui."}
          </div>
        )}
        {!isSearching && !isError && orderedMaterials.map((m: any) => {
          const foto = m.foto;
          const materialStatus = m.status === "ativo" && m.material_is_current === false
            ? "expirado"
            : m.status;
          const canManage = ["ativo", "pausado", "expirado"].includes(materialStatus);
          return (
            <div
              key={m.id}
              className="overflow-hidden rounded-2xl border border-border bg-card shadow-card"
            >
              <div className="flex">
                <Link
                  to="/app/material/$id"
                  params={{ id: m.id }}
                  className="flex min-w-0 flex-1 gap-3 overflow-hidden"
                >
                  <div className="h-24 w-24 shrink-0 bg-secondary">
                    {foto && (
                      <img
                        src={foto}
                        className="h-full w-full object-cover"
                        alt={m.fotoAlt || m.padrao}
                        loading="lazy"
                        decoding="async"
                      />
                    )}
                  </div>
                  <div className="min-w-0 flex-1 py-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate font-bold">{m.padrao}</div>
                        {m.fotoOrigem === "pattern" && (
                          <p className="text-[10px] text-muted-foreground">Imagem ilustrativa do padrão</p>
                        )}
                        <div className="truncate text-xs text-muted-foreground">
                          {m.fabricante} · {Number(m.espessura_mm)}mm
                        </div>
                      </div>
                      <div className="shrink-0 text-right">
                        <div className="text-sm font-bold text-primary">
                          <PreviousMaterialPrice current={Number(m.preco)} previous={m.preco_anterior} />
                          {formatBRL(Number(m.preco))}
                        </div>
                        <div className="text-[10px] text-muted-foreground">
                          {formatDimensions(m.comprimento_cm, m.largura_cm)}
                        </div>
                      </div>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-3 text-[10px] text-muted-foreground">
                      <span className="rounded-full bg-secondary px-2 py-0.5 font-semibold text-foreground">
                        {stockStatusLabels[materialStatus] ?? materialStatus}
                      </span>
                      <span className="flex items-center gap-1">
                        <Eye className="h-3 w-3" />
                        {m.views ?? 0}
                      </span>
                      <span className="flex items-center gap-1">
                        <MessageCircle className="h-3 w-3" />
                        {m.contatos ?? 0}
                      </span>
                    </div>
                  </div>
                </Link>
                <button
                  type="button"
                  aria-label={`Abrir opções de ${m.padrao}`}
                  disabled={mut.isPending}
                  onClick={() => setOpen(open === m.id ? null : m.id)}
                  className="flex w-11 shrink-0 items-center justify-center self-stretch"
                >
                  <MoreVertical className="h-5 w-5 text-muted-foreground" />
                </button>
              </div>
              {canManage && (
                <div className="grid grid-cols-2 divide-x divide-border border-t border-border">
                  <button
                    type="button"
                    disabled={mut.isPending}
                    onClick={() => { setOpen(null); setEditPrice({ id: m.id, title: m.padrao, price: Number(m.preco) }); }}
                    className="flex items-center justify-center gap-2 px-2 py-3 text-sm font-semibold text-primary disabled:opacity-60"
                  >
                    <Pencil className="h-4 w-4 shrink-0" /> Alterar preço
                  </button>
                  <button
                    type="button"
                    disabled={mut.isPending}
                    onClick={() => runMutation({ id: m.id, action: materialStatus === "pausado" ? "reativar" : "pausar" })}
                    className="flex items-center justify-center gap-2 px-2 py-3 text-sm font-semibold text-primary disabled:opacity-60"
                  >
                    {materialStatus === "pausado" ? <Play className="h-4 w-4 shrink-0" /> : <Pause className="h-4 w-4 shrink-0" />}
                    {materialStatus === "pausado" ? "Reativar anúncio" : "Pausar anúncio"}
                  </button>
                </div>
              )}
              {materialStatus === "expirado" && (
                <button
                  type="button"
                  onClick={() => runMutation({ id: m.id, action: "renovar" })}
                  disabled={mut.isPending}
                  className="flex w-full items-center justify-center gap-2 border-t border-border bg-primary/10 py-3 text-xs font-black text-primary disabled:opacity-60"
                >
                  <RefreshCw className="h-4 w-4" /> Renovar anúncio
                </button>
              )}
              {open === m.id && (
                <div className={`grid border-t border-border ${canManage ? "grid-cols-2" : "grid-cols-1"}`}>
                  {canManage && (
                    <Action
                      icon={CheckCircle2}
                      label="Vendido"
                      disabled={mut.isPending}
                      onClick={() => openSellModal(m.id, Number(m.preco))}
                    />
                  )}
                  <Action
                    icon={Trash2}
                    label="Excluir"
                    disabled={mut.isPending}
                    onClick={() =>
                      confirm("Excluir anúncio?") && runMutation({ id: m.id, action: "excluir" })
                    }
                    danger
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>

      {editPrice && <EditMaterialPriceDialog key={editPrice.id} material={editPrice} onClose={()=>setEditPrice(null)}/>}
      {sellModal && (
        <div
          className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-5"
          onClick={() => { if (!mut.isPending) setSellModal(null); }}
        >
          <div
            className="w-full max-w-sm rounded-3xl bg-card p-6 shadow-pop"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-1 text-lg font-black">Marcar como vendido</div>
            <p className="text-sm text-muted-foreground">Por qual valor esta peça foi vendida?</p>
            <label className="mt-4 block text-[11px] font-bold uppercase text-muted-foreground">
              Valor vendido (R$)
            </label>
            <input
              autoFocus
              type="text"
              inputMode="decimal"
              value={sellValue}
              onChange={(e) => setSellValue(e.target.value)}
              placeholder="120,00"
              className="mt-1 h-12 w-full rounded-xl border border-border bg-background px-3 text-lg font-bold outline-none focus:border-primary"
            />
            <div className="mt-5 flex gap-2">
              <button
                onClick={() => setSellModal(null)}
                disabled={mut.isPending}
                className="h-11 flex-1 rounded-xl bg-secondary text-sm font-semibold"
              >
                Cancelar
              </button>
              <button
                onClick={confirmSell}
                disabled={mut.isPending}
                className="h-11 flex-[2] rounded-xl bg-primary text-sm font-bold text-primary-foreground shadow-pop disabled:opacity-60"
              >
                Confirmar venda
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Action({
  icon: Icon,
  label,
  onClick,
  danger,
  disabled,
}: {
  icon: any;
  label: string;
  onClick: () => void;
  danger?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`flex flex-col items-center gap-1 py-3 text-[11px] font-medium transition active:bg-secondary disabled:opacity-60 ${danger ? "text-destructive" : "text-foreground"}`}
    >
      <Icon className="h-4 w-4" />
      {label}
    </button>
  );
}
