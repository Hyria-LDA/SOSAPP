import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { Star } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/hooks/use-auth";
import {
  companyReviewKeys,
  getCompanyReviewSnapshot,
  submitCompanyReview,
  replyCompanyReview,
  reportCompanyReview,
  getPendingCompanyReviews,
  dismissCompanyReview,
  type CompanyReview,
  type CompanyReviewSnapshot,
} from "@/lib/company-reviews";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

const buttonClass =
  "rounded-xl bg-primary px-4 py-2.5 text-sm font-bold text-primary-foreground disabled:opacity-50";
const secondaryClass =
  "rounded-xl border border-border bg-card px-4 py-2.5 text-sm font-semibold disabled:opacity-50";
const textareaClass =
  "mt-2 min-h-24 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm outline-none focus:border-primary disabled:opacity-50";
const reviewNotice =
  "Avaliações sobre a experiência de contato e atendimento. Não confirmam uma compra.";

async function refreshReviews(qc: QueryClient) {
  await Promise.all([
    qc.invalidateQueries({ queryKey: ["company-reviews"] }),
    qc.invalidateQueries({ queryKey: ["pending-company-reviews"] }),
  ]);
}

function Stars({ value }: { value: number }) {
  return (
    <span
      role="img"
      className="inline-flex gap-0.5 text-amber-500"
      aria-label={`${value} de 5 estrelas`}
    >
      {[1, 2, 3, 4, 5].map((star) => (
        <Star
          key={star}
          aria-hidden="true"
          className={`h-4 w-4 ${star <= value ? "fill-current" : "text-muted-foreground/30"}`}
        />
      ))}
    </span>
  );
}

function ReviewSummary({ snapshot }: { snapshot: CompanyReviewSnapshot }) {
  return snapshot.count > 0 && snapshot.average != null ? (
    <p className="mt-2 flex flex-wrap items-center gap-2 text-sm">
      <Star aria-hidden="true" className="h-5 w-5 fill-amber-500 text-amber-500" />
      <strong>
        {Number(snapshot.average).toLocaleString("pt-BR", {
          minimumFractionDigits: 1,
          maximumFractionDigits: 1,
        })}{" "}
        / 5
      </strong>
      <span className="text-muted-foreground">
        · {snapshot.count} {snapshot.count === 1 ? "avaliação" : "avaliações"}
      </span>
    </p>
  ) : (
    <p className="mt-2 text-sm text-muted-foreground">Sem avaliações ainda.</p>
  );
}

export function CompanyReviews({
  companyId,
  companyName,
  compact = false,
}: {
  companyId: string;
  companyName?: string;
  compact?: boolean;
}) {
  const { user, loading } = useAuth();
  useEffect(() => {
    if (!loading && !compact && window.location.hash === "#avaliacoes") {
      document.getElementById("avaliacoes")?.scrollIntoView({ block: "start" });
    }
  }, [loading, compact, companyId]);
  if (loading)
    return (
      <p role="status" className="mt-4 text-xs text-muted-foreground">
        Carregando avaliações…
      </p>
    );
  return (
    <CompanyReviewsContent
      key={`${companyId}:${user?.id || "anonymous"}:${compact}`}
      companyId={companyId}
      companyName={companyName}
      compact={compact}
      userId={user?.id || null}
    />
  );
}

function CompanyReviewsContent({
  companyId,
  companyName,
  compact,
  userId,
}: {
  companyId: string;
  companyName?: string;
  compact: boolean;
  userId: string | null;
}) {
  const [offset, setOffset] = useState(0);
  const [editorOpen, setEditorOpen] = useState(false);
  const snapshot = useQuery({
    queryKey: companyReviewKeys.snapshot(userId, companyId, offset),
    queryFn: () => getCompanyReviewSnapshot(companyId, offset),
    retry: false,
  });
  const data = snapshot.data;
  return (
    <section
      id={compact ? undefined : "avaliacoes"}
      className="scroll-mt-24 rounded-2xl border border-border bg-card p-4"
    >
      <h2 className="font-bold">Avaliações de atendimento</h2>
      {snapshot.isPending ? (
        <p role="status" className="mt-3 text-sm text-muted-foreground">
          Carregando avaliações…
        </p>
      ) : snapshot.isError || !data ? (
        <div className="mt-3 text-sm">
          <p role="alert">Não foi possível carregar as avaliações.</p>
          <button
            type="button"
            className="mt-2 font-semibold text-primary"
            onClick={() => void snapshot.refetch()}
            disabled={snapshot.isFetching}
          >
            Tentar novamente
          </button>
        </div>
      ) : (
        <>
          <ReviewSummary snapshot={data} />
          <p className="mt-2 text-xs text-muted-foreground">{reviewNotice}</p>
          {compact ? (
            <Link
              to="/app/empresa/$id"
              params={{ id: companyId }}
              hash="avaliacoes"
              className="mt-3 inline-block text-sm font-semibold text-primary"
            >
              Ver avaliações e avaliar atendimento
            </Link>
          ) : (
            <>
              <div className="mt-4">
                {data.can_review ? (
                  <button type="button" className={buttonClass} onClick={() => setEditorOpen(true)}>
                    {data.own_review ? "Editar minha avaliação" : "Avaliar atendimento"}
                  </button>
                ) : !userId ? (
                  <Link to="/auth" className="text-sm font-semibold text-primary">
                    Entre para avaliar
                  </Link>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {data.own_review?.hidden
                      ? "Sua avaliação foi ocultada pela administração e não pode ser republicada."
                      : data.is_owner
                        ? "Você pode responder às avaliações recebidas."
                        : "Para avaliar, conclua seu cadastro e faça contato pelo WhatsApp de um anúncio desta empresa."}
                  </p>
                )}
              </div>
              {data.own_review && (
                <div className="mt-4">
                  <h3 className="mb-2 text-sm font-semibold">Sua avaliação</h3>
                  <ReviewCard
                    key={`own:${data.own_review.id}:${data.own_review.updated_at}`}
                    review={data.own_review}
                  />
                </div>
              )}
              <div className="mt-4 space-y-3">
                {data.reviews
                  .filter((review) => review.id !== data.own_review?.id)
                  .map((review) => (
                    <ReviewCard key={`${review.id}:${review.updated_at}`} review={review} />
                  ))}
              </div>
              {(offset > 0 || data.has_more) && (
                <nav
                  aria-label="Páginas de avaliações"
                  className="mt-4 flex items-center justify-between gap-3"
                >
                  <button
                    type="button"
                    className={secondaryClass}
                    disabled={offset === 0 || snapshot.isFetching}
                    onClick={() => setOffset((value) => Math.max(0, value - 20))}
                  >
                    Anterior
                  </button>
                  <span className="text-xs text-muted-foreground">Página {offset / 20 + 1}</span>
                  <button
                    type="button"
                    className={secondaryClass}
                    disabled={!data.has_more || snapshot.isFetching}
                    onClick={() => setOffset((value) => value + 20)}
                  >
                    Próxima
                  </button>
                </nav>
              )}
              {editorOpen && userId && (
                <CompanyReviewDialog
                  key={userId}
                  companyId={companyId}
                  companyName={companyName}
                  userId={userId}
                  onClose={() => setEditorOpen(false)}
                />
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}

function CompanyReviewDialog({
  companyId,
  companyName,
  userId,
  onClose,
}: {
  companyId: string;
  companyName?: string;
  userId: string;
  onClose: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const query = useQuery({
    queryKey: companyReviewKeys.snapshot(userId, companyId),
    queryFn: () => getCompanyReviewSnapshot(companyId),
    retry: false,
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent className="max-h-[85dvh] overflow-y-auto rounded-2xl">
        <DialogHeader>
          <DialogTitle>Avaliar atendimento</DialogTitle>
          <DialogDescription>
            {companyName && <span className="mb-1 block font-semibold">{companyName}</span>}
            {reviewNotice}
          </DialogDescription>
        </DialogHeader>
        {query.isPending ? (
          <p role="status">Carregando…</p>
        ) : query.isError || !query.data ? (
          <div>
            <p role="alert">Não foi possível carregar sua avaliação.</p>
            <button
              type="button"
              className={`${secondaryClass} mt-3`}
              onClick={() => void query.refetch()}
            >
              Tentar novamente
            </button>
          </div>
        ) : query.data.can_review ? (
          <ReviewEditor
            key={query.data.own_review?.updated_at || "new"}
            companyId={companyId}
            initial={query.data.own_review}
            onSaved={onClose}
            onSavingChange={setSaving}
          />
        ) : (
          <p className="text-sm text-muted-foreground">
            {query.data.own_review?.hidden
              ? "Sua avaliação foi ocultada pela administração e não pode ser republicada."
              : query.data.is_owner
                ? "Você não pode avaliar sua própria empresa."
                : "A avaliação fica disponível após um contato registrado e com o cadastro completo."}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ReviewEditor({
  companyId,
  initial,
  onSaved,
  onSavingChange,
}: {
  companyId: string;
  initial: CompanyReview | null;
  onSaved: () => void;
  onSavingChange: (saving: boolean) => void;
}) {
  const qc = useQueryClient();
  const radioName = useId();
  const locked = useRef(false);
  const [stars, setStars] = useState(initial?.stars || 0);
  const [comment, setComment] = useState(initial?.comment || "");
  const mutation = useMutation({
    mutationFn: () => submitCompanyReview(companyId, stars, comment),
    onSuccess: async () => {
      await refreshReviews(qc);
      toast.success(initial ? "Avaliação atualizada." : "Avaliação publicada.");
      onSaved();
    },
    onError: (error: Error) => toast.error(error.message),
    onSettled: () => {
      locked.current = false;
      onSavingChange(false);
    },
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    if (locked.current) return;
    if (stars < 1 || stars > 5) {
      toast.error("Escolha uma nota de 1 a 5 estrelas.");
      return;
    }
    locked.current = true;
    onSavingChange(true);
    mutation.mutate();
  }
  return (
    <form onSubmit={submit} className="space-y-4">
      <fieldset disabled={mutation.isPending}>
        <legend className="text-sm font-semibold">Sua nota</legend>
        <div className="mt-2 flex flex-wrap gap-2">
          {[1, 2, 3, 4, 5].map((value) => (
            <label key={value} className="cursor-pointer">
              <input
                type="radio"
                name={radioName}
                value={value}
                checked={stars === value}
                onChange={() => setStars(value)}
                className="peer sr-only"
              />
              <span className="flex h-11 w-11 items-center justify-center rounded-xl border border-border peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-primary">
                <Star
                  aria-hidden="true"
                  className={`h-7 w-7 ${value <= stars ? "fill-amber-500 text-amber-500" : "text-muted-foreground"}`}
                />
                <span className="sr-only">
                  {value} {value === 1 ? "estrela" : "estrelas"}
                </span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <label className="block text-sm font-semibold">
        Comentário (opcional)
        <textarea
          className={textareaClass}
          value={comment}
          onChange={(event) => setComment(event.target.value)}
          maxLength={1000}
          disabled={mutation.isPending}
          placeholder="Como foi o contato e o atendimento?"
        />
        <span className="text-xs font-normal text-muted-foreground">
          {comment.length}/1000 caracteres
        </span>
      </label>
      <button className={buttonClass} disabled={mutation.isPending || stars === 0}>
        {mutation.isPending ? "Salvando…" : initial ? "Salvar avaliação" : "Publicar avaliação"}
      </button>
    </form>
  );
}

function ReviewCard({ review }: { review: CompanyReview }) {
  const qc = useQueryClient();
  const [replying, setReplying] = useState(false);
  const [reply, setReply] = useState(review.seller_reply || "");
  const [reportOpen, setReportOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [reported, setReported] = useState(false);
  const locked = useRef(false);
  const replyMutation = useMutation({
    mutationFn: () => replyCompanyReview(review.id, reply),
    onSuccess: async () => {
      await refreshReviews(qc);
      setReplying(false);
      toast.success("Resposta salva.");
    },
    onError: (error: Error) => toast.error(error.message),
    onSettled: () => {
      locked.current = false;
    },
  });
  const reportMutation = useMutation({
    mutationFn: () => reportCompanyReview(review.id, reason),
    onSuccess: async () => {
      setReportOpen(false);
      setReason("");
      setReported(true);
      toast.success("Denúncia enviada para análise.");
      await refreshReviews(qc);
    },
    onError: (error: Error) => toast.error(error.message),
    onSettled: () => {
      locked.current = false;
    },
  });
  const busy = replyMutation.isPending || reportMutation.isPending;
  function submitReply(event: FormEvent) {
    event.preventDefault();
    if (locked.current || !reply.trim()) return;
    locked.current = true;
    replyMutation.mutate();
  }
  function submitReport(event: FormEvent) {
    event.preventDefault();
    if (locked.current || !reason.trim()) return;
    locked.current = true;
    reportMutation.mutate();
  }
  return (
    <article className="rounded-xl border border-border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold">{review.author_name || "Usuário"}</p>
        <time className="text-xs text-muted-foreground" dateTime={review.created_at}>
          {new Date(review.created_at).toLocaleDateString("pt-BR")}
        </time>
      </div>
      <div className="mt-2">
        <Stars value={review.stars} />
      </div>
      {review.hidden && (
        <p className="mt-2 rounded-lg bg-secondary p-2 text-xs text-muted-foreground">
          Esta avaliação está oculta para outros usuários.
          {review.hidden_reason && ` Motivo: ${review.hidden_reason}`}
        </p>
      )}
      {review.comment && (
        <p className="mt-2 whitespace-pre-wrap break-words text-sm">{review.comment}</p>
      )}
      {review.seller_reply && (
        <div className="mt-3 rounded-xl bg-secondary p-3">
          <h4 className="text-xs font-bold">Resposta da empresa</h4>
          <p className="mt-1 whitespace-pre-wrap break-words text-sm">{review.seller_reply}</p>
          {review.reply_updated_at && (
            <time
              className="mt-1 block text-[11px] text-muted-foreground"
              dateTime={review.reply_updated_at}
            >
              {new Date(review.reply_updated_at).toLocaleDateString("pt-BR")}
            </time>
          )}
        </div>
      )}
      <div className="mt-3 flex flex-wrap gap-4">
        {review.can_reply && (
          <button
            type="button"
            className="text-xs font-semibold text-primary disabled:opacity-50"
            disabled={busy}
            onClick={() => {
              setReply(review.seller_reply || "");
              setReplying((value) => !value);
            }}
          >
            {review.seller_reply ? "Editar resposta" : "Responder"}
          </button>
        )}
        {review.can_report && (
          <button
            type="button"
            className="text-xs text-muted-foreground underline disabled:opacity-50"
            disabled={busy || reported}
            onClick={() => setReportOpen(true)}
          >
            {reported ? "Denúncia enviada" : "Denunciar avaliação"}
          </button>
        )}
      </div>
      {replying && (
        <form onSubmit={submitReply} className="mt-3">
          <label className="block text-sm font-semibold">
            Resposta da empresa
            <textarea
              className={textareaClass}
              value={reply}
              onChange={(event) => setReply(event.target.value)}
              maxLength={1000}
              required
              disabled={busy}
            />
          </label>
          <div className="mt-2 flex gap-2">
            <button className={buttonClass} disabled={busy || !reply.trim()}>
              {replyMutation.isPending ? "Salvando…" : "Salvar resposta"}
            </button>
            <button
              type="button"
              className={secondaryClass}
              disabled={busy}
              onClick={() => setReplying(false)}
            >
              Cancelar
            </button>
          </div>
        </form>
      )}
      <Dialog
        open={reportOpen}
        onOpenChange={(open) => {
          if (!busy) setReportOpen(open);
        }}
      >
        <DialogContent className="max-h-[85dvh] overflow-y-auto rounded-2xl">
          <DialogHeader>
            <DialogTitle>Denunciar avaliação</DialogTitle>
            <DialogDescription>
              Explique o motivo para a equipe analisar o conteúdo.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={submitReport}>
            <label className="block text-sm font-semibold">
              Motivo
              <textarea
                className={textareaClass}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                maxLength={1000}
                required
                disabled={busy}
              />
            </label>
            <button className={`${buttonClass} mt-3`} disabled={busy || !reason.trim()}>
              {reportMutation.isPending ? "Enviando…" : "Enviar denúncia"}
            </button>
          </form>
        </DialogContent>
      </Dialog>
    </article>
  );
}

export function PendingCompanyReviewInvites() {
  const { user, loading } = useAuth();
  if (loading || !user) return null;
  return <PendingInvitesContent key={user.id} userId={user.id} />;
}

function PendingInvitesContent({ userId }: { userId: string }) {
  const qc = useQueryClient();
  const [selected, setSelected] = useState<{ id: string; name: string } | null>(null);
  const pending = useQuery({
    queryKey: companyReviewKeys.pending(userId),
    queryFn: getPendingCompanyReviews,
    retry: false,
  });
  const dismiss = useMutation({
    mutationFn: (companyId: string) => dismissCompanyReview(companyId),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["pending-company-reviews"] }),
    onError: (error: Error) => toast.error(error.message),
  });
  return (
    <>
      {!pending.isError && !!pending.data?.length && (
        <section className="mt-4 rounded-2xl border border-border bg-card p-4">
          <h2 className="text-sm font-bold">Como foi o atendimento?</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Conte sobre o contato que você teve com estas empresas.
          </p>
          <ul className="mt-3 space-y-3">
            {pending.data.slice(0, 3).map((company) => (
              <li
                key={company.company_id}
                className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3"
              >
                <p className="text-sm font-semibold">{company.company_name}</p>
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    className="text-xs font-semibold text-primary"
                    onClick={() =>
                      setSelected({ id: company.company_id, name: company.company_name })
                    }
                  >
                    Avaliar atendimento
                  </button>
                  <button
                    type="button"
                    className="text-xs text-muted-foreground underline disabled:opacity-50"
                    disabled={dismiss.isPending}
                    onClick={() => dismiss.mutate(company.company_id)}
                  >
                    Dispensar
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {selected && (
        <CompanyReviewDialog
          companyId={selected.id}
          companyName={selected.name}
          userId={userId}
          onClose={() => setSelected(null)}
        />
      )}
    </>
  );
}
