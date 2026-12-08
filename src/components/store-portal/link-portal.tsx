import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Area,
  AreaChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { buildPartnerReferralLink } from "@/lib/partner-branch";
import { getStoreLinkReport, storeLinkKeys, type StoreLinkReport } from "@/lib/store-link-portal";
import { StorePortal } from "./portal";
import { Panel, buttonClass, secondaryClass } from "./ui";

function numberLabel(value: number) {
  return Number(value || 0).toLocaleString("pt-BR");
}

function dateLabel(value: string) {
  return String(value).slice(0, 10).split("-").reverse().join("/");
}

export function StoreLinkReportView({ report }: { report: StoreLinkReport }) {
  const link = buildPartnerReferralLink(report.code);
  const metrics = report.metrics;
  const totals: [string, number][] = [
    ["Downloads", metrics.downloads],
    ["Cadastros", metrics.registrations],
    ["Pagantes", metrics.subscribers],
  ];
  return (
    <div className="space-y-5">
      <Panel title="Link do lojista">
        <p className="text-xs font-semibold text-muted-foreground">Código: {report.code}</p>
        <a
          href={link}
          target="_blank"
          rel="noopener noreferrer"
          className="my-3 block break-all text-sm font-bold text-primary underline"
        >
          {link}
        </a>
        <button
          type="button"
          className={buttonClass}
          onClick={() =>
            navigator.clipboard
              .writeText(link)
              .then(() => toast.success("Link copiado."))
              .catch(() => toast.error("Não foi possível copiar. Selecione o link acima."))
          }
        >
          Copiar link
        </button>
        {!report.partner_active && (
          <p className="mt-3 text-sm text-muted-foreground">Link parceiro inativo.</p>
        )}
      </Panel>
      <section aria-label="Totais do link">
        <h2 className="mb-3 text-lg font-bold">Totais do link</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {totals.map(([label, value]) => (
            <div key={label} className="rounded-2xl border border-border bg-card p-5">
              <p className="text-sm text-muted-foreground">{label}</p>
              <p className="mt-1 text-3xl font-black">{numberLabel(value)}</p>
            </div>
          ))}
        </div>
        <dl className="mt-3 grid grid-cols-1 gap-3 rounded-2xl bg-secondary p-4 text-sm sm:grid-cols-3">
          {(
            [
              ["Downloads Android", metrics.downloads_android],
              ["Downloads iOS", metrics.downloads_ios],
              ["Cadastros concluídos", metrics.completed],
            ] as [string, number][]
          ).map(([label, value]) => (
            <div key={label}>
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="mt-1 font-bold">{numberLabel(value)}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-3 text-xs text-muted-foreground">
          Downloads mostram instalações rastreadas. Pagantes contam empresas que já contrataram um
          plano pago.
        </p>
      </section>
      <Panel title="Últimos 30 dias">
        {metrics.daily.length ? (
          <div
            className="h-72 w-full"
            aria-label="Evolução diária de downloads, cadastros e pagantes"
          >
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart
                data={metrics.daily}
                accessibilityLayer
                margin={{ top: 8, right: 12, bottom: 4, left: -20 }}
              >
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis
                  dataKey="date"
                  tickFormatter={(value) => dateLabel(value).slice(0, 5)}
                  minTickGap={28}
                  tick={{ fontSize: 11 }}
                />
                <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                <Tooltip
                  labelFormatter={(value) => dateLabel(String(value))}
                  formatter={(value) => Number(value).toLocaleString("pt-BR")}
                />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Area
                  type="monotone"
                  dataKey="downloads"
                  name="Downloads"
                  stroke="#2563eb"
                  fill="#2563eb"
                  fillOpacity={0.08}
                  strokeWidth={2}
                />
                <Area
                  type="monotone"
                  dataKey="registrations"
                  name="Cadastros"
                  stroke="#16a34a"
                  fill="#16a34a"
                  fillOpacity={0.08}
                  strokeWidth={2}
                />
                <Area
                  type="monotone"
                  dataKey="subscribers"
                  name="Pagantes"
                  stroke="#9333ea"
                  fill="#9333ea"
                  fillOpacity={0.08}
                  strokeWidth={2}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <p className="py-8 text-center text-sm text-muted-foreground">
            Ainda não há resultados diários para este link.
          </p>
        )}
      </Panel>
    </div>
  );
}

export function StoreLinkPortal({
  userId,
  partnerId,
  viewAs = false,
}: {
  userId: string;
  partnerId?: string;
  viewAs?: boolean;
}) {
  const qc = useQueryClient();
  const [leaving, setLeaving] = useState(false);
  const report = useQuery({
    queryKey: storeLinkKeys.report(userId, partnerId),
    queryFn: () => getStoreLinkReport(partnerId),
    refetchInterval: 60_000,
    retry: false,
  });
  async function logout() {
    if (leaving) return;
    setLeaving(true);
    try {
      const { error } = await supabase.auth.signOut();
      if (error) throw error;
      qc.clear();
      window.location.assign("/auth");
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Não foi possível sair. Tente novamente.",
      );
      setLeaving(false);
    }
  }

  // Só um retorno nulo bem-sucedido identifica uma conta antiga sem vínculo novo.
  if (report.isSuccess && report.data === null && !partnerId) {
    return <StorePortal userId={userId} />;
  }

  return (
    <main className="min-h-screen bg-background pb-16">
      <div className="mx-auto max-w-5xl space-y-6 px-4 py-6 sm:px-8">
        {viewAs && partnerId && (
          <p className="rounded-xl bg-amber-100 p-3 text-sm text-amber-950">
            Visão do lojista ·{" "}
            <a
              className="font-bold underline"
              href={`/app/admin/lojistas?partner=${encodeURIComponent(partnerId)}`}
            >
              Voltar à administração
            </a>
          </p>
        )}
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-sm font-bold text-primary">SOS Marceneiros · Portal do Lojista</p>
            <h1 className="mt-1 text-2xl font-black">
              {report.data?.name || "Resultados do seu link"}
            </h1>
          </div>
          {!viewAs && (
            <button
              type="button"
              className={secondaryClass}
              onClick={() => void logout()}
              disabled={leaving}
            >
              {leaving ? "Saindo…" : "Sair"}
            </button>
          )}
        </header>
        {report.isPending ? (
          <p role="status" className="py-8 text-center text-sm text-muted-foreground">
            Carregando resultados…
          </p>
        ) : report.isError || !report.data ? (
          <Panel>
            <p role="alert">
              {report.error?.message || "Não foi possível encontrar o relatório deste link."}
            </p>
            <button
              type="button"
              className={`${secondaryClass} mt-4`}
              onClick={() => void report.refetch()}
              disabled={report.isFetching}
            >
              Tentar novamente
            </button>
          </Panel>
        ) : (
          <>
            {report.isFetching && (
              <p role="status" className="text-xs text-muted-foreground">
                Atualizando resultados…
              </p>
            )}
            <StoreLinkReportView report={report.data} />
          </>
        )}
      </div>
    </main>
  );
}
