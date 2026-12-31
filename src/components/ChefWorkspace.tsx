import type { FormEvent } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowLeft, ArrowUpRight, Bike, Check, Download, ExternalLink,
  FileText, LogOut, Printer, RotateCcw, SlidersHorizontal, Store, UserRound, Wallet,
} from "lucide-react";
import { AuthGate } from "./AuthGate";
import { PaymentNoteForm } from "./PaymentNoteForm";
import { RichText } from "./RichText";
import {
  DEFAULT_SHIFT_HOURLY_CENTS, defaultDeliveryPricing,
  formatMoney, ledgerEffectCents, parseMoneyCents, payableBalanceCents,
} from "../lib/domain";
import type { DeliveryRow, DriverProfile, DriverRates, LedgerEntry, LedgerType, PaymentStatus } from "../lib/domain";
import { publicReceiptUrl, requireSupabase } from "../lib/supabase";
import { reversePaymentEntry } from "../lib/ledger";

type ChefTab = "overview" | "payment" | "rates";

function labelForEntry(type: LedgerType) {
  const labels: Record<LedgerType, string> = {
    delivery_fee: "Frete",
    elevation_surcharge: "Alta elevação",
    shift_wage: "Diária",
    payment_to_driver: "Pagamento ao entregador",
    advance: "Adiantamento",
    product_consumption: "Consumo de produtos",
    adjustment_credit: "Ajuste positivo",
    adjustment_debit: "Ajuste negativo",
    customer_payment: "Pagamento do cliente",
  };
  return labels[type];
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat("pt-BR", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

function csvCell(value: string | number) {
  return `"${String(value).replace(/"/g, '""')}"`;
}

export function ChefWorkspace({ onHome }: { onHome: () => void }) {
  const [chefProfile, setChefProfile] = useState<DriverProfile | null>(null);
  const [initializing, setInitializing] = useState(true);
  const [initialError, setInitialError] = useState("");
  const db = requireSupabase();

  useEffect(() => {
    let active = true;
    async function hydrate() {
      try {
        const { data, error } = await db.auth.getSession();
        if (error) throw new Error(error.message);
        if (!data.session?.user) return;
        const { data: row, error: profileError } = await db
          .from("chef_profiles")
          .select("id, display_name, created_at")
          .eq("id", data.session.user.id)
          .maybeSingle();
        if (profileError) throw new Error(`Não foi possível carregar o perfil da gestão: ${profileError.message}`);
        if (!row) {
          if (active) setChefProfile(null);
          return;
        }
        if (active) setChefProfile(row as DriverProfile);
      } catch (caught) {
        if (active) setInitialError(caught instanceof Error ? caught.message : "Falha ao verificar a sessão.");
      } finally {
        if (active) setInitializing(false);
      }
    }
    void hydrate();
    const { data: listener } = db.auth.onAuthStateChange((_event, session) => {
      if (!session) setChefProfile(null);
    });
    return () => {
      active = false;
      listener.subscription.unsubscribe();
    };
  }, [db]);

  async function signOut() {
    const { error } = await db.auth.signOut();
    if (error) throw error;
    setChefProfile(null);
  }

  if (initializing) return <div className="page-loading"><span className="spinner" /> Carregando painel da gestão...</div>;
  if (initialError) {
    return (
      <main className="auth-page">
        <div className="notice error-notice">{initialError}</div>
        <button className="secondary-button" onClick={() => window.location.reload()}>Tentar novamente</button>
        <button className="back-link" onClick={onHome}>Voltar ao início</button>
      </main>
    );
  }
  if (!chefProfile) return <AuthGate mode="chef" onHome={onHome} onAuthenticated={setChefProfile} />;
  return <ChefDashboard chefProfile={chefProfile} onHome={onHome} onSignOut={signOut} />;
}

function ChefDashboard({
  chefProfile,
  onHome,
  onSignOut,
}: {
  chefProfile: DriverProfile;
  onHome: () => void;
  onSignOut: () => Promise<void>;
}) {
  const [drivers, setDrivers] = useState<DriverProfile[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [entries, setEntries] = useState<LedgerEntry[]>([]);
  const [deliveries, setDeliveries] = useState<DeliveryRow[]>([]);
  const [driverRates, setDriverRates] = useState<DriverRates | null>(null);
  const [tab, setTab] = useState<ChefTab>("overview");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [entryTypeFilter, setEntryTypeFilter] = useState<LedgerType | "all">("all");
  const [paymentStatusFilter, setPaymentStatusFilter] = useState<PaymentStatus | "all">("all");
  const [loadingDrivers, setLoadingDrivers] = useState(true);
  const [loadingDetails, setLoadingDetails] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [correctionError, setCorrectionError] = useState("");
  const [correctingId, setCorrectingId] = useState("");
  const db = requireSupabase();
  const selectedDriver = drivers.find((driver) => driver.id === selectedId) ?? null;

  async function reversePayment(entry: LedgerEntry) {
    if (!window.confirm(`Estornar o pagamento de ${formatMoney(entry.amount_cents)}? O valor será somado novamente ao saldo devido.`)) return;
    setCorrectionError("");
    setCorrectingId(entry.id);
    try {
      await reversePaymentEntry(entry, "chef", chefProfile.id);
      await loadSelected(selectedId);
    } catch (caught) {
      setCorrectionError(caught instanceof Error ? caught.message : "Não foi possível estornar o pagamento.");
    } finally {
      setCorrectingId("");
    }
  }

  const loadDrivers = useCallback(async () => {
    setError("");
    const { data, error: queryError } = await db.from("driver_profiles").select("id, display_name, created_at").order("display_name");
    if (queryError) throw new Error(`Não foi possível carregar entregadores: ${queryError.message}`);
    const rows = (data ?? []) as DriverProfile[];
    setDrivers(rows);
    setSelectedId((current) => current && rows.some((row) => row.id === current) ? current : rows[0]?.id ?? "");
  }, [db]);

  const loadSelected = useCallback(async (driverId: string) => {
    if (!driverId) {
      setEntries([]);
      setDeliveries([]);
      setDriverRates(null);
      return;
    }
    setLoadingDetails(true);
    setError("");
    try {
      const [entryResult, deliveryResult, ratesResult] = await Promise.all([
        db.from("ledger_entries").select("*").eq("driver_id", driverId).order("effective_at", { ascending: false }),
        db.from("deliveries").select("*").eq("driver_id", driverId).order("order_date", { ascending: false }),
        db.from("driver_rates").select("*").eq("driver_id", driverId).maybeSingle(),
      ]);
      const queryError = entryResult.error ?? deliveryResult.error ?? ratesResult.error;
      if (queryError) throw new Error(`Não foi possível carregar o histórico: ${queryError.message}`);
      setEntries((entryResult.data ?? []) as LedgerEntry[]);
      setDeliveries((deliveryResult.data ?? []) as DeliveryRow[]);
      setDriverRates((ratesResult.data ?? null) as DriverRates | null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Não foi possível carregar o histórico.");
    } finally {
      setLoadingDetails(false);
    }
  }, [db]);

  useEffect(() => {
    loadDrivers().catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "Não foi possível carregar os entregadores."))
      .finally(() => setLoadingDrivers(false));
  }, [loadDrivers]);
  useEffect(() => {
    void loadSelected(selectedId);
  }, [loadSelected, selectedId]);

  const filteredEntries = useMemo(() => entries.filter((entry) => {
    const timestamp = new Date(entry.effective_at);
    const date = `${timestamp.getFullYear()}-${String(timestamp.getMonth() + 1).padStart(2, "0")}-${String(timestamp.getDate()).padStart(2, "0")}`;
    return (!fromDate || date >= fromDate)
      && (!toDate || date <= toDate)
      && (entryTypeFilter === "all" || entry.entry_type === entryTypeFilter);
  }), [entries, entryTypeFilter, fromDate, toDate]);
  const filteredDeliveries = useMemo(() => deliveries.filter((delivery) => {
    const timestamp = new Date(delivery.order_date);
    const date = `${timestamp.getFullYear()}-${String(timestamp.getMonth() + 1).padStart(2, "0")}-${String(timestamp.getDate()).padStart(2, "0")}`;
    return (!fromDate || date >= fromDate)
      && (!toDate || date <= toDate)
      && (paymentStatusFilter === "all" || delivery.customer_payment_status === paymentStatusFilter);
  }), [deliveries, fromDate, paymentStatusFilter, toDate]);
  const balance = useMemo(() => payableBalanceCents(entries), [entries]);
  const totals = useMemo(() => {
    const sum = (types: LedgerType[]) => filteredEntries.filter((entry) => types.includes(entry.entry_type)).reduce((value, entry) => value + entry.amount_cents, 0);
    return {
      earnings: sum(["delivery_fee", "elevation_surcharge", "shift_wage", "adjustment_credit"]),
      payments: sum(["payment_to_driver", "advance"]),
      consumption: sum(["product_consumption", "adjustment_debit"]),
      deliveryCount: filteredDeliveries.length,
    };
  }, [filteredEntries, filteredDeliveries.length]);

  function exportCsv() {
    const header = ["Data", "Entregador", "Tipo", "Descrição", "Valor (R$)", "Efeito no saldo (R$)", "Origem", "Referência bancária"];
    const rows = filteredEntries.map((entry) => [
      formatDate(entry.effective_at),
      selectedDriver?.display_name ?? "",
      labelForEntry(entry.entry_type),
      entry.description,
      (entry.amount_cents / 100).toFixed(2),
      (ledgerEffectCents(entry) / 100).toFixed(2),
      entry.source_mode,
      entry.transaction_reference ?? "",
    ]);
    const content = [header, ...rows].map((row) => row.map(csvCell).join(";")).join("\r\n");
    const blob = new Blob(["\ufeff", content], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `historico-${(selectedDriver?.display_name ?? "entregador").toLowerCase().replace(/[^a-z0-9]+/g, "-")}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
    setNotice("Arquivo CSV preparado para download.");
    window.setTimeout(() => setNotice(""), 4000);
  }

  return (
    <main className="workspace-page chef-page">
      <header className="workspace-header">
        <div className="workspace-brand">
          <a className="brand" href={window.location.pathname}>
            <span className="brand-mark"><Bike size={20} /></span>
            <span><strong>rota certa</strong><small>entregas em movimento</small></span>
          </a>
          <span className="mode-chip chef-chip"><Store size={13} /> GESTÃO</span>
        </div>
        <div className="header-user">
          <span className="driver-pill"><UserRound size={15} /> {chefProfile.display_name}</span>
          <button className="icon-button" title="Voltar ao início" onClick={onHome}><ArrowLeft size={17} /></button>
          <button className="icon-button" title="Sair" onClick={() => void onSignOut()}><LogOut size={17} /></button>
        </div>
      </header>
      <div className="workspace-content">
        <div className="chef-welcome"><div><span className="eyebrow">VISÃO DA OPERAÇÃO</span><h1>O trabalho, <em>bem acompanhado.</em></h1><p>Histórico claro para fechar cada rota e cada pagamento.</p></div><div className="chef-date">{new Intl.DateTimeFormat("pt-BR", { dateStyle: "full" }).format(new Date())}</div></div>
        {error && <div role="alert" className="notice error-notice">{error} <button className="text-action" onClick={() => loadDrivers().then(() => loadSelected(selectedId)).catch((caught: unknown) => setError(String(caught)))}>Tentar novamente</button></div>}
        {notice && <div className="notice success-notice">{notice}</div>}
        {correctionError && <div role="alert" className="notice error-notice">{correctionError}</div>}

        <section className="chef-select-panel"><div className="select-heading"><span className="panel-icon"><UserRound size={19} /></span><div><span className="eyebrow">EQUIPE</span><h2>Selecione um entregador</h2></div></div>
          {loadingDrivers ? <div className="inline-loading"><span className="spinner" /> Carregando equipe...</div> : drivers.length === 0 ? <div className="empty-state"><UserRound size={23} /><strong>Nenhum entregador cadastrado</strong><span>Os perfis aparecem aqui depois do primeiro cadastro no modo Entregador.</span></div> : <select className="driver-select" value={selectedId} onChange={(event) => { setSelectedId(event.target.value); setTab("overview"); }} aria-label="Selecione o entregador">{drivers.map((driver) => <option key={driver.id} value={driver.id}>{driver.display_name}</option>)}</select>}
        </section>

        {selectedDriver && <>
          <section className="chef-balance-card">
            <div className="balance-card-copy"><span className="eyebrow">SALDO DEVEDOR ATUAL</span><strong>{formatMoney(balance)}</strong><small>Valor que falta pagar a {selectedDriver.display_name}</small></div>
            <div className="balance-card-actions"><button className="outline-light-button" onClick={() => window.print()}><Printer size={16} /> Imprimir histórico</button><button className="light-button" onClick={exportCsv}><Download size={16} /> Exportar CSV</button></div>
            <div className="balance-orbit" aria-hidden="true" />
          </section>
          <div className="chef-stats">
            <div><span className="stat-label"><ArrowUpRight size={15} /> GANHOS NO PERÍODO</span><strong>{formatMoney(totals.earnings)}</strong></div>
            <div><span className="stat-label"><Wallet size={15} /> PAGAMENTOS / ADIANTAMENTOS</span><strong>{formatMoney(totals.payments)}</strong></div>
            <div><span className="stat-label"><FileText size={15} /> CONSUMO / DESCONTOS</span><strong>{formatMoney(totals.consumption)}</strong></div>
            <div><span className="stat-label"><Bike size={15} /> ENTREGAS NO PERÍODO</span><strong>{totals.deliveryCount}</strong></div>
          </div>

          <nav className="tabs-nav chef-tabs" aria-label="Seções da gestão"><button className={tab === "overview" ? "tab-button active" : "tab-button"} onClick={() => setTab("overview")}><FileText size={17} /> Histórico</button><button className={tab === "payment" ? "tab-button active" : "tab-button"} onClick={() => setTab("payment")}><Wallet size={17} /> Registrar pagamento</button><button className={tab === "rates" ? "tab-button active" : "tab-button"} onClick={() => setTab("rates")}><SlidersHorizontal size={17} /> Valores</button></nav>
          {tab === "payment" ? <PaymentNoteForm key={selectedDriver.id} driver={selectedDriver} mode="chef" balanceCents={balance} onSaved={() => loadSelected(selectedId)} /> : tab === "rates" ? <DriverRatesForm key={selectedDriver.id} driver={selectedDriver} currentRates={driverRates} onSaved={() => loadSelected(selectedId)} /> : <section className="panel chef-history">
            <div className="panel-heading"><div><span className="eyebrow">CONTA DO ENTREGADOR</span><h2>Histórico completo</h2><p>Pedidos, turnos e movimentações financeiras.</p></div><span className="panel-icon"><FileText size={19} /></span></div>
            <div className="filter-row date-filters"><label>De<input type="date" value={fromDate} onChange={(event) => setFromDate(event.target.value)} /></label><label>Até<input type="date" value={toDate} onChange={(event) => setToDate(event.target.value)} /></label><label>Tipo<select value={entryTypeFilter} onChange={(event) => setEntryTypeFilter(event.target.value as LedgerType | "all")}><option value="all">Todos</option><option value="delivery_fee">Fretes</option><option value="elevation_surcharge">Elevação</option><option value="shift_wage">Diárias</option><option value="payment_to_driver">Pagamentos</option><option value="advance">Adiantamentos</option><option value="product_consumption">Consumo</option><option value="adjustment_credit">Ajustes positivos</option><option value="adjustment_debit">Ajustes negativos</option><option value="customer_payment">Pagamentos de clientes</option></select></label><label>Status do pedido<select value={paymentStatusFilter} onChange={(event) => setPaymentStatusFilter(event.target.value as PaymentStatus | "all")}><option value="all">Todos</option><option value="paid">Pago</option><option value="unpaid">A receber</option><option value="pending">Pendente</option><option value="unknown">Não identificado</option></select></label><span className="filter-count">{filteredEntries.length} lançamentos · {filteredDeliveries.length} pedidos</span></div>
            {loadingDetails ? <div className="inline-loading"><span className="spinner" /> Atualizando histórico...</div> : <>
              <div className="history-list chef-ledger-list"><h3>Movimentações financeiras</h3>{filteredEntries.map((entry) => {
                const effect = ledgerEffectCents(entry);
                const image = entry.receipt_path ? publicReceiptUrl(entry.receipt_path) : null;
                const hasCorrection = entries.some((candidate) => candidate.correction_of === entry.id);
                return <article className="chef-ledger-row" key={entry.id}><span className={`ledger-dot ${effect >= 0 ? "positive" : "negative"}`} /><div className="ledger-copy"><strong>{labelForEntry(entry.entry_type)}</strong><small><RichText text={entry.description} /> · {formatDate(entry.effective_at)} · {entry.source_mode === "driver" ? "Entregador" : entry.source_mode === "chef" ? "Chefe" : "Sistema"}</small>{entry.correction_of && <small>Correção de lançamento {entry.correction_of.slice(0, 8)}</small>}{image && <a className="inline-link" href={image} target="_blank" rel="noreferrer"><ExternalLink size={13} /> Abrir comprovante bancário</a>}{entry.entry_type === "payment_to_driver" && (hasCorrection ? <small className="positive-text">Estornado</small> : <button className="text-action correction-action" onClick={() => reversePayment(entry)} disabled={correctingId === entry.id}>{correctingId === entry.id ? "Estornando..." : "Estornar pagamento"}</button>)}</div><strong className={`ledger-amount ${effect > 0 ? "positive-text" : effect < 0 ? "negative-text" : ""}`}>{effect > 0 ? "+" : effect < 0 ? "−" : ""}{formatMoney(entry.amount_cents)}</strong></article>;
              })}{filteredEntries.length === 0 && <div className="empty-state"><FileText size={24} /><strong>Nenhum lançamento neste período</strong><span>Altere o filtro ou aguarde novos registros.</span></div>}</div>
              <div className="history-list chef-delivery-list"><h3>Pedidos no período <span>{filteredDeliveries.length}</span></h3>{filteredDeliveries.map((delivery) => <article className="chef-delivery-row" key={delivery.id}><div><strong><RichText text={delivery.customer_name || "Cliente"} /></strong><small>{formatDate(delivery.order_date)} · <RichText text={`${delivery.address}${delivery.reference ? ` · ${delivery.reference}` : ""}`} /></small><small><RichText text={(delivery.items ?? []).map((item) => `${item.quantity}× ${item.name}`).join(" · ") || "Itens não informados"} /></small><a className="inline-link" href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(delivery.address)}`} target="_blank" rel="noreferrer"><ExternalLink size={13} /> Abrir no Maps</a></div><div className="chef-delivery-value"><span className={`status-pill status-${delivery.customer_payment_status}`}>{delivery.customer_payment_status === "paid" ? "Pago pelo cliente" : delivery.customer_payment_status === "unpaid" ? "A receber" : delivery.customer_payment_status === "pending" ? "Pendente" : "Não identificado"}{delivery.customer_payment_method ? ` · ${delivery.customer_payment_method}` : ""}</span><strong>Frete {formatMoney(delivery.base_fee_cents + delivery.elevation_surcharge_cents)}</strong>{delivery.order_total_cents !== null && <small>Pedido {formatMoney(delivery.order_total_cents)}</small>}</div></article>)}</div>
            </>}
          </section>}
        </>}
      </div>
      <footer className="app-footer"><span>ROTA CERTA <span className="sun-mark">✳</span> VISÃO CLARA DA OPERAÇÃO</span><a href={window.location.pathname}>Voltar à página inicial</a></footer>
    </main>
  );
}

function centsToInput(cents: number): string {
  return (cents / 100).toFixed(2).replace(".", ",");
}

function DriverRatesForm({
  driver,
  currentRates,
  onSaved,
}: {
  driver: DriverProfile;
  currentRates: DriverRates | null;
  onSaved: () => Promise<void>;
}) {
  const [centerFee, setCenterFee] = useState(centsToInput(currentRates?.center_fee_cents ?? defaultDeliveryPricing.center));
  const [industrialFee, setIndustrialFee] = useState(centsToInput(currentRates?.industrial_fee_cents ?? defaultDeliveryPricing.industrial));
  const [foqueteFee, setFoqueteFee] = useState(centsToInput(currentRates?.foquete_fee_cents ?? defaultDeliveryPricing.foquete));
  const [elevationFee, setElevationFee] = useState(centsToInput(currentRates?.elevation_surcharge_cents ?? defaultDeliveryPricing.elevationSurcharge));
  const [hourlyWage, setHourlyWage] = useState(centsToInput(currentRates?.shift_hourly_cents ?? DEFAULT_SHIFT_HOURLY_CENTS));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    setCenterFee(centsToInput(currentRates?.center_fee_cents ?? defaultDeliveryPricing.center));
    setIndustrialFee(centsToInput(currentRates?.industrial_fee_cents ?? defaultDeliveryPricing.industrial));
    setFoqueteFee(centsToInput(currentRates?.foquete_fee_cents ?? defaultDeliveryPricing.foquete));
    setElevationFee(centsToInput(currentRates?.elevation_surcharge_cents ?? defaultDeliveryPricing.elevationSurcharge));
    setHourlyWage(centsToInput(currentRates?.shift_hourly_cents ?? DEFAULT_SHIFT_HOURLY_CENTS));
  }, [currentRates]);

  function restoreDefaults() {
    setCenterFee(centsToInput(defaultDeliveryPricing.center));
    setIndustrialFee(centsToInput(defaultDeliveryPricing.industrial));
    setFoqueteFee(centsToInput(defaultDeliveryPricing.foquete));
    setElevationFee(centsToInput(defaultDeliveryPricing.elevationSurcharge));
    setHourlyWage(centsToInput(DEFAULT_SHIFT_HOURLY_CENTS));
    setError("");
    setMessage("Valores padrão preenchidos. Clique em salvar para aplicar ao entregador.");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");
    const centerCents = parseMoneyCents(centerFee);
    const industrialCents = parseMoneyCents(industrialFee);
    const foqueteCents = parseMoneyCents(foqueteFee);
    const elevationCents = parseMoneyCents(elevationFee);
    const shiftHourlyCents = parseMoneyCents(hourlyWage);
    if (!centerCents || !industrialCents || !foqueteCents || !elevationCents || !shiftHourlyCents) {
      setError("Informe valores válidos maiores que zero para todas as regiões e para a hora do turno.");
      return;
    }

    setSaving(true);
    try {
      const db = requireSupabase();
      const { error: upsertError } = await db.from("driver_rates").upsert(
        {
          driver_id: driver.id,
          center_fee_cents: centerCents,
          industrial_fee_cents: industrialCents,
          foquete_fee_cents: foqueteCents,
          elevation_surcharge_cents: elevationCents,
          shift_hourly_cents: shiftHourlyCents,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "driver_id" },
      );
      if (upsertError) throw new Error(`Não foi possível salvar os valores: ${upsertError.message}`);
      await onSaved();
      setMessage(`Valores de ${driver.display_name} atualizados com sucesso.`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Não foi possível salvar os valores.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="panel">
      <div className="panel-heading">
        <div>
          <span className="eyebrow">VALORES INDIVIDUAIS</span>
          <h2>Taxas e diária de {driver.display_name}</h2>
          <p>Ajuste os valores padrão de frete por região e o valor por hora do turno apenas para este entregador.</p>
        </div>
        <span className="panel-icon"><SlidersHorizontal size={19} /></span>
      </div>
      <form className="form-stack" onSubmit={submit}>
        <div className="form-section-title"><span>01</span><div><strong>Fretes por região</strong><small>Valores aplicados às próximas entregas registradas por {driver.display_name}.</small></div></div>
        <div className="form-grid">
          <label>Próximo ao centro (R$)<input value={centerFee} onChange={(event) => setCenterFee(event.target.value)} inputMode="decimal" required placeholder="7,50" /></label>
          <label>Vila Industrial (R$)<input value={industrialFee} onChange={(event) => setIndustrialFee(event.target.value)} inputMode="decimal" required placeholder="12,00" /></label>
          <label>Foguete (R$)<input value={foqueteFee} onChange={(event) => setFoqueteFee(event.target.value)} inputMode="decimal" required placeholder="16,00" /></label>
          <label>Adicional de alta elevação (R$)<input value={elevationFee} onChange={(event) => setElevationFee(event.target.value)} inputMode="decimal" required placeholder="6,00" /></label>
        </div>
        <div className="form-section-title"><span>02</span><div><strong>Turno</strong><small>Valor pago por hora trabalhada (padrão: {formatMoney(DEFAULT_SHIFT_HOURLY_CENTS)}/h).</small></div></div>
        <div className="form-grid">
          <label>Valor por hora do turno (R$)<input value={hourlyWage} onChange={(event) => setHourlyWage(event.target.value)} inputMode="decimal" required placeholder="10,00" /></label>
        </div>
        {message && <div className="notice success-notice"><Check size={17} /> {message}</div>}
        {error && <div role="alert" className="notice error-notice">{error}</div>}
        <div className="delivery-actions">
          <button type="button" className="secondary-button small-button" onClick={restoreDefaults} disabled={saving}><RotateCcw size={14} /> Restaurar padrões</button>
          <button type="submit" className="primary-button" disabled={saving}>{saving ? "Salvando..." : "Salvar valores do entregador"} <ArrowUpRight size={17} /></button>
        </div>
      </form>
    </section>
  );
}
