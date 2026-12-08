import { useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  getStoreLinkAdminList,
  getStoreLinkReport,
  setStoreLinkActive,
  storeLinkAdminAction,
  storeLinkKeys,
  type StoreLinkListItem,
} from "@/lib/store-link-portal";
import { StoreLinkReportView } from "./link-portal";
import { Panel, Field, inputClass, buttonClass, secondaryClass } from "./ui";

function normalized(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase()
    .trim();
}

function AccessStatus({ partner }: { partner: StoreLinkListItem }) {
  return (
    <span
      className={`inline-flex rounded-full px-3 py-1 text-xs font-semibold ${!partner.account ? "bg-secondary text-muted-foreground" : partner.account.active ? "bg-emerald-100 text-emerald-900" : "bg-amber-100 text-amber-950"}`}
    >
      {!partner.account
        ? "Sem acesso criado"
        : partner.account.active
          ? "Acesso ativo"
          : "Acesso pausado"}
    </span>
  );
}

export function StoreLinkAdmin({ userId, partnerId }: { userId: string; partnerId?: string }) {
  return partnerId ? (
    <StoreLinkAdminDetail key={partnerId} userId={userId} partnerId={partnerId} />
  ) : (
    <StoreLinkAdminList userId={userId} />
  );
}

function StoreLinkAdminList({ userId }: { userId: string }) {
  const [search, setSearch] = useState("");
  const list = useQuery({ queryKey: storeLinkKeys.list(userId), queryFn: getStoreLinkAdminList });
  const filtered = (list.data || []).filter((partner) =>
    normalized(`${partner.name} ${partner.code} ${partner.account?.login || ""}`).includes(
      normalized(search),
    ),
  );
  return (
    <main className="mx-auto max-w-5xl space-y-6 px-4 py-6 pb-24">
      <a href="/app/admin" className="text-sm underline">
        ← Administração
      </a>
      <header>
        <h1 className="text-3xl font-black">Lojistas</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Cada link parceiro tem seu próprio lojista. Abra um nome para criar o acesso e acompanhar
          os resultados.
        </p>
      </header>
      <Field label="Buscar lojista">
        <input
          type="search"
          className={inputClass}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Nome, código ou login"
        />
      </Field>
      {list.isPending ? (
        <p role="status">Carregando lojistas…</p>
      ) : list.isError ? (
        <Panel>
          <p role="alert">{list.error.message}</p>
          <button
            type="button"
            className={`${secondaryClass} mt-3`}
            onClick={() => void list.refetch()}
          >
            Tentar novamente
          </button>
        </Panel>
      ) : filtered.length ? (
        <ul className="space-y-3">
          {filtered.map((partner) => (
            <li
              key={partner.partner_id}
              className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-border bg-card p-5"
            >
              <div className="min-w-0 flex-1">
                <h2 className="break-words font-bold">{partner.name}</h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  Código: <span className="font-mono">{partner.code}</span>
                  {!partner.partner_active && " · Link inativo"}
                </p>
                <p className="mt-1 break-all text-sm">
                  {partner.account?.login || "Crie um login para este link."}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <AccessStatus partner={partner} />
                <a
                  className={secondaryClass}
                  href={`/app/admin/lojistas?partner=${encodeURIComponent(partner.partner_id)}`}
                >
                  Abrir lojista
                </a>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <Panel>
          <p className="text-sm text-muted-foreground">
            {search ? "Nenhum lojista encontrado." : "Nenhum link parceiro cadastrado."}
          </p>
        </Panel>
      )}
      <a
        href="/app/admin/lojistas?legacy=1"
        className="inline-block text-xs text-muted-foreground underline"
      >
        Gestão anterior de campanhas
      </a>
    </main>
  );
}

function StoreLinkAdminDetail({ userId, partnerId }: { userId: string; partnerId: string }) {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: storeLinkKeys.list(userId), queryFn: getStoreLinkAdminList });
  const report = useQuery({
    queryKey: storeLinkKeys.report(userId, partnerId),
    queryFn: () => getStoreLinkReport(partnerId),
    refetchInterval: 60_000,
    retry: false,
  });
  const partner = list.data?.find((item) => item.partner_id === partnerId);
  async function refresh() {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["store-link-admin-list"] }),
      qc.invalidateQueries({ queryKey: ["store-link-report"] }),
    ]);
  }
  return (
    <main className="mx-auto max-w-5xl space-y-6 px-4 py-6 pb-24">
      <a href="/app/admin/lojistas" className="text-sm underline">
        ← Todos os lojistas
      </a>
      {list.isPending ? (
        <p role="status">Carregando lojista…</p>
      ) : list.isError ? (
        <Panel>
          <p role="alert">{list.error.message}</p>
          <button
            type="button"
            className={`${secondaryClass} mt-3`}
            onClick={() => void list.refetch()}
          >
            Tentar novamente
          </button>
        </Panel>
      ) : !partner ? (
        <Panel>
          <p role="alert">Este link parceiro não foi encontrado.</p>
        </Panel>
      ) : (
        <>
          <header className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className="text-3xl font-black">{partner.name}</h1>
              <p className="mt-1 text-sm text-muted-foreground">Código: {partner.code}</p>
            </div>
            <a
              className={secondaryClass}
              href={`/lojista?partner=${encodeURIComponent(partnerId)}`}
            >
              Ver como lojista
            </a>
          </header>
          <StoreLinkAccess partner={partner} refresh={refresh} />
          {report.isPending ? (
            <p role="status">Carregando resultados…</p>
          ) : report.isError || !report.data ? (
            <Panel>
              <p role="alert">
                {report.error?.message || "O relatório deste link não está disponível."}
              </p>
              <button
                type="button"
                className={`${secondaryClass} mt-3`}
                onClick={() => void report.refetch()}
                disabled={report.isFetching}
              >
                Tentar novamente
              </button>
            </Panel>
          ) : (
            <StoreLinkReportView report={report.data} />
          )}
        </>
      )}
    </main>
  );
}

function StoreLinkAccess({
  partner,
  refresh,
}: {
  partner: StoreLinkListItem;
  refresh: () => Promise<void>;
}) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState<"create" | "reset" | "toggle" | null>(null);
  const locked = useRef(false);
  const account = partner.account;
  async function update(action: "create" | "reset" | "toggle") {
    if (locked.current) return;
    locked.current = true;
    setBusy(action);
    try {
      if (action === "create") {
        await storeLinkAdminAction({
          action: "create",
          partner_id: partner.partner_id,
          email: email.trim(),
          password,
        });
      } else if (action === "reset") {
        await storeLinkAdminAction({
          action: "reset_password",
          partner_id: partner.partner_id,
          password,
        });
      } else {
        if (!account) throw new Error("Crie o acesso primeiro.");
        await setStoreLinkActive(partner.partner_id, !account.active);
      }
      setPassword("");
      await refresh();
      toast.success(
        action === "create"
          ? "Acesso criado para este link."
          : action === "reset"
            ? "Senha redefinida."
            : account?.active
              ? "Acesso pausado."
              : "Acesso reativado.",
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Não foi possível atualizar o acesso.");
    } finally {
      locked.current = false;
      setBusy(null);
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    void update(account ? "reset" : "create");
  }
  return (
    <Panel title="Acesso exclusivo">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <AccessStatus partner={partner} />
        {account && (
          <button
            type="button"
            className={secondaryClass}
            disabled={!!busy}
            onClick={() => void update("toggle")}
          >
            {busy === "toggle" ? "Salvando…" : account.active ? "Pausar acesso" : "Reativar acesso"}
          </button>
        )}
      </div>
      <p className="mb-4 text-sm text-muted-foreground">
        O lojista verá somente os resultados deste link.
      </p>
      {account && (
        <p className="mb-4 break-all text-sm">
          Login: <strong>{account.login}</strong>
        </p>
      )}
      <form onSubmit={submit} className="space-y-4">
        {!account && (
          <Field label="E-mail usado como login">
            <input
              type="email"
              className={inputClass}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              autoComplete="off"
              required
              maxLength={254}
              disabled={!!busy}
              placeholder="lojista@exemplo.com"
            />
          </Field>
        )}
        <Field
          label={
            account ? "Nova senha (mínimo 12 caracteres)" : "Senha inicial (mínimo 12 caracteres)"
          }
        >
          <input
            type="password"
            className={inputClass}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="new-password"
            required
            minLength={12}
            maxLength={128}
            disabled={!!busy}
          />
        </Field>
        <p className="text-xs text-muted-foreground">
          O login pode ser um e-mail fictício, sem caixa postal. A senha pode ser redefinida aqui
          pelo administrador.
        </p>
        <button className={buttonClass} disabled={!!busy}>
          {busy === "create" || busy === "reset"
            ? "Salvando…"
            : account
              ? "Redefinir senha"
              : "Criar acesso"}
        </button>
      </form>
    </Panel>
  );
}
