import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { ArrowLeft, Eye, EyeOff, Flag, Loader2, MessageSquare, RefreshCw, Star } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import {
  fetchAdminCompanyReviewReports,
  moderateCompanyReview,
  type AdminCompanyReviewReport,
  type ReviewReportFilter,
  type ReviewReportStatus,
} from "@/lib/admin-company-reviews";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export const Route = createFileRoute("/_authenticated/app/admin/avaliacoes")({
  ssr: false,
  beforeLoad: async () => {
    const { data: session, error: sessionError } = await supabase.auth.getUser();
    if (sessionError || !session.user) throw redirect({ to: "/auth" });
    const { data: roles, error: roleError } = await supabase.from("user_roles")
      .select("role").eq("user_id", session.user.id).eq("role", "admin");
    if (roleError || !roles?.some((role) => role.role === "admin")) {
      throw redirect({ to: "/app" });
    }
    return { adminUserId: session.user.id };
  },
  component: AdminCompanyReviews,
});

const filters: { value: ReviewReportFilter; label: string }[] = [
  { value: "pending", label: "Pendentes" },
  { value: "kept", label: "Mantidas" },
  { value: "hidden", label: "Ocultadas" },
  { value: "all", label: "Todas" },
];
const statusLabels: Record<ReviewReportStatus, string> = {
  pending: "Denúncia pendente",
  kept: "Decisão: manter avaliação",
  hidden: "Decisão: ocultar avaliação",
};
const button = "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 py-2 text-sm font-bold disabled:cursor-not-allowed disabled:opacity-50";
const formatDate = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Data indisponível" : date.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
};

function AdminCompanyReviews() {
  const { adminUserId } = Route.useRouteContext();
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<ReviewReportFilter>("pending");
  const [decision, setDecision] = useState<{ report: AdminCompanyReviewReport; hide: boolean } | null>(null);
  const [note, setNote] = useState("");
  const submitting = useRef(false);
  const reports = useInfiniteQuery({
    queryKey: ["admin-company-review-reports", adminUserId, filter],
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => fetchAdminCompanyReviewReports(filter, pageParam, signal),
    getNextPageParam: (lastPage, _pages, lastOffset) => lastPage.has_more ? lastOffset + 20 : undefined,
    retry: 1,
  });
  const moderation = useMutation({
    mutationFn: ({ reportId, hide, note }: { reportId: string; hide: boolean; note: string }) =>
      moderateCompanyReview(reportId, hide, note),
    onSuccess: async (_result, variables) => {
      setDecision(null);
      setNote("");
      toast.success(variables.hide ? "Avaliação ocultada e retirada da média." : "Avaliação mantida visível e incluída na média.");
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["company-reviews"] }),
        queryClient.invalidateQueries({ queryKey: ["admin-company-review-reports"] }),
      ]);
    },
  });
  const items = [...new Map((reports.data?.pages.flatMap((page) => page.items) ?? [])
    .map((report) => [report.id, report])).values()];
  const noteLength = Array.from(note.trim()).length;
  const beginDecision = (report: AdminCompanyReviewReport, hide: boolean) => {
    if (moderation.isPending || submitting.current) return;
    moderation.reset();
    setNote("");
    setDecision({ report, hide });
  };
  const submitDecision = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!decision || submitting.current || noteLength < 10 || noteLength > 1000) return;
    submitting.current = true;
    try {
      await moderation.mutateAsync({ reportId: decision.report.id, hide: decision.hide, note });
    } catch {
      // Mantém o motivo no formulário para que o administrador possa tentar novamente.
    } finally {
      submitting.current = false;
    }
  };

  return (
    <div className="safe-top mx-auto max-w-3xl px-5 pt-4 pb-10">
      <header className="flex items-center gap-2">
        <Link to="/app/admin" aria-label="Voltar para administração" className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-secondary">
          <ArrowLeft className="h-5 w-5" />
        </Link>
        <div>
          <h1 className="text-xl font-black">Avaliações denunciadas</h1>
          <p className="text-xs text-muted-foreground">Análise de avaliações das empresas</p>
        </div>
      </header>

      <div className="mt-5 rounded-2xl border border-border bg-secondary/60 p-4 text-sm">
        <p className="font-bold">Crítica negativa, por si só, não é motivo para excluir uma avaliação.</p>
        <p className="mt-1 text-muted-foreground">Analise o relato e registre o motivo da decisão. Avaliações ocultadas deixam de aparecer no perfil e de compor a média; podem ser restauradas após nova análise.</p>
      </div>

      <div className="mt-5 flex flex-wrap gap-2" aria-label="Filtrar denúncias">
        {filters.map(({ value, label }) => (
          <button key={value} type="button" aria-pressed={filter === value} disabled={moderation.isPending}
            onClick={() => setFilter(value)}
            className={`${button} ${filter === value ? "bg-primary text-primary-foreground" : "bg-secondary text-secondary-foreground"}`}>
            {label}
          </button>
        ))}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">Os filtros mostram a decisão registrada em cada denúncia. A situação atual da avaliação aparece no cartão.</p>

      {reports.isPending && (
        <div role="status" className="mt-8 flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
          <Loader2 className="h-5 w-5 animate-spin" /> Carregando denúncias…
        </div>
      )}
      {reports.isError && (
        <div role="alert" className="mt-5 rounded-2xl border border-destructive/30 bg-destructive/5 p-4 text-sm">
          <p>Não foi possível {items.length ? "atualizar a lista" : "carregar as denúncias"}. Tente novamente.</p>
          <button type="button" disabled={reports.isFetching} className={`${button} mt-3 bg-secondary`}
            onClick={() => void (reports.isFetchNextPageError ? reports.fetchNextPage() : reports.refetch())}>
            <RefreshCw className={`h-4 w-4 ${reports.isFetching ? "animate-spin" : ""}`} /> Tentar novamente
          </button>
        </div>
      )}
      {!reports.isPending && !reports.isError && items.length === 0 && (
        <div className="mt-5 rounded-2xl border border-dashed border-border p-8 text-center">
          <Flag className="mx-auto h-7 w-7 text-muted-foreground" />
          <p className="mt-3 font-semibold">{filter === "pending" ? "Nenhuma denúncia pendente." : "Nenhuma denúncia neste filtro."}</p>
        </div>
      )}

      <div className="mt-4 space-y-4">
        {items.map((report) => (
          <article key={report.id} className="rounded-2xl border border-border bg-card p-4 shadow-card">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 flex-1">
                <a href={`/app/empresa/${encodeURIComponent(report.company_id)}`} className="break-words font-bold underline underline-offset-2">{report.company_name || "Ver empresa"}</a>
                <p className="mt-1 text-xs text-muted-foreground">Denunciada em {formatDate(report.created_at)}</p>
              </div>
              <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${report.status === "pending" ? "bg-amber-100 text-amber-900" : "bg-secondary text-secondary-foreground"}`}>
                {statusLabels[report.status]}
              </span>
            </div>

            <div className="mt-4 rounded-xl border border-border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-semibold">{report.author_name || "Autor da avaliação"}</span>
                <span className="inline-flex items-center gap-1 text-sm font-bold" aria-label={`${report.stars} de 5 estrelas`}>
                  <Star className="h-4 w-4 fill-amber-400 text-amber-500" aria-hidden="true" /> {report.stars}/5
                </span>
              </div>
              <p className="mt-2 whitespace-pre-wrap break-words text-sm">{report.comment?.trim() || "Avaliação sem comentário."}</p>
              <p className={`mt-3 flex items-center gap-1.5 text-xs font-semibold ${report.review_hidden ? "text-destructive" : "text-muted-foreground"}`}>
                {report.review_hidden ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                {report.review_hidden ? "Atualmente oculta e fora da média" : "Atualmente visível e incluída na média"}
              </p>
              {report.seller_reply && (
                <div className="mt-3 border-t border-border pt-3">
                  <p className="flex items-center gap-1.5 text-xs font-bold"><MessageSquare className="h-3.5 w-3.5" /> Resposta da empresa</p>
                  <p className="mt-1 whitespace-pre-wrap break-words text-sm text-muted-foreground">{report.seller_reply}</p>
                </div>
              )}
            </div>

            <div className="mt-3 rounded-xl bg-secondary/60 p-3">
              <p className="text-xs font-bold">Motivo da denúncia · {report.reporter_name || "Denunciante"}</p>
              <p className="mt-1 whitespace-pre-wrap break-words text-sm">{report.reason}</p>
            </div>
            {report.decision_note && (
              <div className="mt-3 border-l-2 border-border pl-3">
                <p className="text-xs font-bold">Motivo da decisão registrada</p>
                <p className="mt-1 whitespace-pre-wrap break-words text-sm text-muted-foreground">{report.decision_note}</p>
              </div>
            )}
            <div className="mt-4 flex flex-wrap gap-2">
              <button type="button" disabled={moderation.isPending} onClick={() => beginDecision(report, false)} className={`${button} bg-secondary`}>
                <Eye className="h-4 w-4" /> {report.review_hidden ? "Restaurar avaliação" : "Manter avaliação"}
              </button>
              <button type="button" disabled={moderation.isPending} onClick={() => beginDecision(report, true)} className={`${button} border border-destructive/30 text-destructive`}>
                <EyeOff className="h-4 w-4" /> Ocultar avaliação
              </button>
            </div>
          </article>
        ))}
      </div>
      {reports.hasNextPage && (
        <button type="button" className={`${button} mt-5 w-full bg-secondary`} disabled={reports.isFetching || moderation.isPending}
          onClick={() => void reports.fetchNextPage()}>
          {reports.isFetchingNextPage && <Loader2 className="h-4 w-4 animate-spin" />}
          {reports.isFetchingNextPage ? "Carregando…" : "Carregar mais denúncias"}
        </button>
      )}

      <Dialog open={decision !== null} onOpenChange={(open) => { if (!open && !moderation.isPending && !submitting.current) setDecision(null); }}>
        <DialogContent className="max-h-[90dvh] w-[calc(100%-2rem)] overflow-y-auto rounded-2xl">
          <DialogHeader>
            <DialogTitle>{decision?.hide ? "Ocultar avaliação" : decision?.report.review_hidden ? "Restaurar avaliação" : "Manter avaliação"}</DialogTitle>
            <DialogDescription>{decision?.hide
              ? "A avaliação será ocultada no perfil e deixará de compor a média. Registre o motivo concreto da decisão."
              : "A avaliação ficará visível no perfil e contará na média. Registre o motivo da decisão."}</DialogDescription>
          </DialogHeader>
          <form onSubmit={submitDecision} className="space-y-4">
            <p className="text-sm font-semibold">{decision?.report.company_name || "Empresa"} · {decision?.report.stars}/5 estrelas</p>
            <p className="text-xs text-muted-foreground">Uma nota baixa ou crítica negativa não justifica a ocultação por si só. O motivo ficará registrado no histórico.</p>
            <div>
              <label htmlFor="review-moderation-note" className="text-sm font-bold">Motivo da decisão</label>
              <textarea id="review-moderation-note" required autoFocus rows={5} maxLength={2000} disabled={moderation.isPending}
                aria-describedby="review-moderation-note-help" value={note} onChange={(event) => setNote(event.target.value)}
                placeholder="Descreva por que esta avaliação deve ser mantida, restaurada ou ocultada."
                className="mt-2 w-full resize-y rounded-xl border border-border bg-background p-3 text-sm disabled:opacity-60" />
              <p id="review-moderation-note-help" className={`mt-1 text-xs ${noteLength > 1000 ? "text-destructive" : "text-muted-foreground"}`}>
                {noteLength}/1.000 caracteres · mínimo de 10
              </p>
            </div>
            {moderation.isError && <p role="alert" className="text-sm text-destructive">{moderation.error.message}</p>}
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" disabled={moderation.isPending} className={`${button} bg-secondary`} onClick={() => setDecision(null)}>Cancelar</button>
              <button type="submit" disabled={moderation.isPending || noteLength < 10 || noteLength > 1000}
                className={`${button} ${decision?.hide ? "bg-destructive text-destructive-foreground" : "bg-primary text-primary-foreground"}`}>
                {moderation.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
                {moderation.isPending ? "Registrando…" : "Confirmar decisão"}
              </button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
