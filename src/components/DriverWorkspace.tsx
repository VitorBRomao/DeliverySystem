import { useCallback, useEffect, useMemo, useState } from "react";
import type { ChangeEvent, FormEvent } from "react";
import {
  ArrowLeft, ArrowUpRight, Banknote, Bike, CalendarDays, Camera, Check, CircleHelp,
  Clock3, ExternalLink, FilePlus2, History, LogOut, MapPin, MessageCircle, PackagePlus,
  Phone, Plus, ReceiptText, ScanLine, Trash2, Upload,
} from "lucide-react";
import { AuthGate } from "./AuthGate";
import { CameraCaptureModal, isDesktopDevice } from "./CameraCaptureModal";
import { RichText } from "./RichText";
import { PaymentNoteForm } from "./PaymentNoteForm";
import { DEFAULT_SHIFT_HOURLY_CENTS, deliveryFeeCents, deliveryPricingFromRates, formatMoney, parseMoneyCents, parseOrderReceipt, payableBalanceCents, platformConfirmationUrl, shiftHours, shiftWageCents } from "../lib/domain";
import type { DeliveryPricing, DeliveryRow, DriverProfile, DriverRates, LedgerEntry, LedgerType, OrderPlatform, ParsedOrder, ReceiptItem, ShiftRow } from "../lib/domain";
import { isPdfFile, isSupportedReceiptFile, recognizeDocument } from "../lib/ocr";
import { reversePaymentEntry } from "../lib/ledger";
import { publicReceiptUrl, requireSupabase } from "../lib/supabase";

type DriverTab = "new" | "shifts" | "manual" | "payment" | "history";

const zoneLabels = {
  center: "Próximo ao centro",
  industrial: "Vila Industrial",
  foquete: "Foguete",
  custom: "Outra região",
} as const;

const statusLabels = {
  paid: "Pago pelo cliente",
  unpaid: "A receber",
  pending: "Pendente",
  unknown: "Não identificado",
} as const;

function localToday() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function localDateTime() {
  const date = new Date();
  const offset = date.getTimezoneOffset() * 60000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

function parseItems(text: string): ReceiptItem[] {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => {
    const [quantityText, categoryText, ...nameParts] = line.split("|");
    const quantity = Number(quantityText);
    const category = categoryText?.trim() as ReceiptItem["category"];
    const name = nameParts.join("|").trim();
    if (!Number.isInteger(quantity) || quantity < 1 || !["food", "drink", "dessert", "other"].includes(category) || !name) {
      throw new Error("Revise os itens: use uma linha por produto no formato quantidade | categoria | nome.");
    }
    return { quantity, category, name };
  });
}

function orderItemText(items: ReceiptItem[]): string {
  return items.map((item) => `${item.quantity} | ${item.category} | ${item.name}`).join("\n");
}

function dateTimeLabel(value: string) {
  return new Intl.DateTimeFormat("pt-BR", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

function ledgerTypeLabel(type: LedgerType) {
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

function entryEffect(entry: LedgerEntry) {
  if (entry.entry_type === "customer_payment") return 0;
  return ["delivery_fee", "elevation_surcharge", "shift_wage", "adjustment_credit"].includes(entry.entry_type)
    ? entry.amount_cents
    : -entry.amount_cents;
}

export function DriverWorkspace({ onHome }: { onHome: () => void }) {
  const [profile, setProfile] = useState<DriverProfile | null>(null);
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
          .from("driver_profiles")
          .select("id, display_name, created_at")
          .eq("id", data.session.user.id)
          .maybeSingle();
        if (profileError) throw new Error(`Não foi possível carregar seu perfil: ${profileError.message}`);
        if (!row) {
          if (active) setProfile(null);
          return;
        }
        if (active) setProfile(row as DriverProfile);
      } catch (caught) {
        if (active) setInitialError(caught instanceof Error ? caught.message : "Falha ao verificar a sessão.");
      } finally {
        if (active) setInitializing(false);
      }
    }
    void hydrate();
    const { data: listener } = db.auth.onAuthStateChange((_event, session) => {
      if (!session) setProfile(null);
    });
    return () => {
      active = false;
      listener.subscription.unsubscribe();
    };
  }, [db]);

  async function signOut() {
    const { error } = await db.auth.signOut();
    if (error) throw error;
    setProfile(null);
  }

  if (initializing) return <div className="page-loading"><span className="spinner" /> Carregando seu espaço...</div>;
  if (initialError) return <main className="auth-page"><div className="notice error-notice">{initialError}</div><button className="secondary-button" onClick={() => window.location.reload()}>Tentar novamente</button><button className="back-link" onClick={onHome}>Voltar ao início</button></main>;
  if (!profile) return <AuthGate onHome={onHome} onAuthenticated={setProfile} />;
  return <DriverDashboard profile={profile} onHome={onHome} onSignOut={signOut} />;
}

function DriverDashboard({
  profile,
  onHome,
  onSignOut,
}: {
  profile: DriverProfile;
  onHome: () => void;
  onSignOut: () => Promise<void>;
}) {
  const [tab, setTab] = useState<DriverTab>("new");
  const [deliveries, setDeliveries] = useState<DeliveryRow[]>([]);
  const [entries, setEntries] = useState<LedgerEntry[]>([]);
  const [shifts, setShifts] = useState<ShiftRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [signingOut, setSigningOut] = useState(false);
  const db = requireSupabase();
  const balance = useMemo(() => payableBalanceCents(entries), [entries]);

  const refresh = useCallback(async () => {
    setLoadError("");
    const [deliveryResult, entryResult, shiftResult] = await Promise.all([
      db.from("deliveries").select("*").eq("driver_id", profile.id).order("order_date", { ascending: false }),
      db.from("ledger_entries").select("*").eq("driver_id", profile.id).order("effective_at", { ascending: false }),
      db.from("shifts").select("*").eq("driver_id", profile.id).order("shift_date", { ascending: false }),
    ]);
    const error = deliveryResult.error ?? entryResult.error ?? shiftResult.error;
    if (error) throw new Error(`Não foi possível atualizar o histórico: ${error.message}`);
    setDeliveries((deliveryResult.data ?? []) as DeliveryRow[]);
    setEntries((entryResult.data ?? []) as LedgerEntry[]);
    setShifts((shiftResult.data ?? []) as ShiftRow[]);
  }, [db, profile.id]);

  useEffect(() => {
    refresh().catch((error: unknown) => setLoadError(error instanceof Error ? error.message : "Não foi possível carregar seus registros."))
      .finally(() => setLoading(false));
  }, [refresh]);

  async function handleSignOut() {
    setSigningOut(true);
    try {
      await onSignOut();
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Não foi possível sair.");
    } finally {
      setSigningOut(false);
    }
  }

  const tabs: Array<{ id: DriverTab; label: string; icon: typeof FilePlus2 }> = [
    { id: "new", label: "Nova entrega", icon: FilePlus2 },
    { id: "shifts", label: "Turnos", icon: Clock3 },
    { id: "manual", label: "Lançamentos", icon: PackagePlus },
    { id: "payment", label: "Pagamento", icon: Banknote },
    { id: "history", label: "Histórico", icon: History },
  ];

  return (
    <main className="workspace-page">
      <header className="workspace-header"><div className="workspace-brand"><a className="brand" href={window.location.pathname}><span className="brand-mark"><Bike size={20} /></span><span><strong>rota certa</strong><small>entregas em movimento</small></span></a><span className="mode-chip"><Bike size={13} /> ENTREGADOR</span></div><div className="header-user"><span className="avatar">{profile.display_name.trim().slice(0, 1).toUpperCase()}</span><span className="header-user-name">{profile.display_name}</span><button className="icon-button" title="Voltar ao início" onClick={onHome}><ArrowLeft size={17} /></button><button className="icon-button" title="Sair" onClick={handleSignOut} disabled={signingOut}><LogOut size={17} /></button></div></header>
      <div className="workspace-content">
        <div className="welcome-row"><div><span className="eyebrow">SEU PAINEL DE OPERAÇÃO</span><h1>Olá, {profile.display_name.split(" ")[0]} <span className="wave">✳</span></h1><p>Um bom dia começa com tudo no lugar.</p></div><div className="today-pill"><CalendarDays size={16} /> {new Intl.DateTimeFormat("pt-BR", { dateStyle: "full" }).format(new Date())}</div></div>
        {loadError && <div className="notice error-notice"><CircleHelp size={17} /> {loadError} <button className="text-action" onClick={() => refresh().catch((error: unknown) => setLoadError(String(error)))}>Tentar novamente</button></div>}
        <section className="driver-summary">
          <div className="summary-balance"><span className="eyebrow">SALDO DEVIDO A VOCÊ</span><strong>{formatMoney(balance)}</strong><small>Fretes + diárias − pagamentos e lançamentos</small></div>
          <div className="summary-divider" />
          <div className="summary-stat"><span className="summary-stat-icon"><MapPin size={17} /></span><span><strong>{deliveries.length}</strong><small>entregas registradas</small></span></div>
          <div className="summary-stat"><span className="summary-stat-icon"><Clock3 size={17} /></span><span><strong>{shifts.length}</strong><small>turnos lançados</small></span></div>
          <span className="summary-decoration">ROTA<br />CERTA</span>
        </section>
        <nav className="tabs-nav" aria-label="Seções do painel do entregador">
          {tabs.map(({ id, label, icon: Icon }) => <button key={id} className={tab === id ? "tab-button active" : "tab-button"} onClick={() => setTab(id)}><Icon size={17} /> {label}</button>)}
        </nav>
        {loading ? <div className="page-loading inline-loading"><span className="spinner" /> Atualizando seus registros...</div> : <>
          {tab === "new" && <DeliveryForm profile={profile} onSaved={refresh} />}
          {tab === "shifts" && <ShiftForm profile={profile} shifts={shifts} onSaved={refresh} />}
          {tab === "manual" && <ManualEntryForm profile={profile} onSaved={refresh} />}
          {tab === "payment" && <PaymentNoteForm driver={profile} mode="driver" balanceCents={balance} onSaved={refresh} />}
          {tab === "history" && <DriverHistory profile={profile} deliveries={deliveries} entries={entries} shifts={shifts} onSaved={refresh} />}
        </>}
      </div>
      <footer className="app-footer"><span>ROTA CERTA <span className="sun-mark">✳</span> CONTROLE CLARO, DO PEDIDO AO PAGAMENTO</span><a href={window.location.pathname}>Voltar à página inicial</a></footer>
    </main>
  );
}

function DeliveryForm({ profile, onSaved }: { profile: DriverProfile; onSaved: () => Promise<void> }) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState("");
  const [orderText, setOrderText] = useState("");
  const [scanProgress, setScanProgress] = useState<number | null>(null);
  const [scanning, setScanning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [cameraOpen, setCameraOpen] = useState(false);
  const [customerName, setCustomerName] = useState("");
  const [phone, setPhone] = useState("");
  const [address, setAddress] = useState("");
  const [reference, setReference] = useState("");
  const [orderDateTime, setOrderDateTime] = useState(localDateTime());
  const [total, setTotal] = useState("");
  const [paymentStatus, setPaymentStatus] = useState<ParsedOrder["paymentStatus"]>("unknown");
  const [paymentMethod, setPaymentMethod] = useState("");
  const [platform, setPlatform] = useState<OrderPlatform>("own");
  const [orderLocator, setOrderLocator] = useState("");
  const [confirmationLink, setConfirmationLink] = useState("");
  const [confirmNotice, setConfirmNotice] = useState("");
  const [items, setItems] = useState<ReceiptItem[]>([]);
  const [zone, setZone] = useState<DeliveryRow["zone"]>("center");
  const [elevated, setElevated] = useState(false);
  const [customFee, setCustomFee] = useState("");
  const [pricing, setPricing] = useState<DeliveryPricing | null>(null);
  const [pricingError, setPricingError] = useState("");
  const db = requireSupabase();
  const feePreviewCents = !pricing || (zone === "custom" && parseMoneyCents(customFee) === null)
    ? null
    : deliveryFeeCents(zone, elevated, zone === "custom" ? parseMoneyCents(customFee) ?? 0 : 0, pricing);

  useEffect(() => {
    let active = true;
    Promise.all([
      db.from("delivery_pricing").select("zone, fee_cents"),
      db.from("delivery_settings").select("elevation_surcharge_cents").eq("singleton", true).maybeSingle(),
      db.from("driver_rates").select("*").eq("driver_id", profile.id).maybeSingle(),
    ]).then(([zonesResult, settingsResult, ratesResult]) => {
      if (zonesResult.error || settingsResult.error || ratesResult.error) {
        throw new Error(`Não foi possível carregar as taxas configuradas: ${(zonesResult.error ?? settingsResult.error ?? ratesResult.error)?.message}`);
      }
      const rates = new Map((zonesResult.data ?? []).map((row) => [row.zone, row.fee_cents]));
      const surcharge = settingsResult.data?.elevation_surcharge_cents;
      const center = rates.get("center");
      const industrial = rates.get("industrial");
      const foquete = rates.get("foquete");
      if (![center, industrial, foquete, surcharge].every((value) => Number.isInteger(value) && Number(value) > 0)) {
        throw new Error("As taxas iniciais estão incompletas no Supabase.");
      }
      const globalPricing: DeliveryPricing = {
        center: Number(center),
        industrial: Number(industrial),
        foquete: Number(foquete),
        elevationSurcharge: Number(surcharge),
      };
      if (active) setPricing(deliveryPricingFromRates(ratesResult.data as DriverRates | null, globalPricing));
    }).catch((caught: unknown) => {
      if (active) setPricingError(caught instanceof Error ? caught.message : "Não foi possível carregar as taxas.");
    });
    return () => { active = false; };
  }, [db, profile.id]);

  useEffect(() => () => {
    if (preview.startsWith("blob:")) URL.revokeObjectURL(preview);
  }, [preview]);

  function applyOrder(parsed: ParsedOrder) {
    setCustomerName(parsed.customerName);
    setPhone(parsed.phone);
    setAddress(parsed.address);
    setReference(parsed.reference);
    if (parsed.orderDateTime) setOrderDateTime(parsed.orderDateTime);
    setTotal(parsed.totalCents === null ? "" : (parsed.totalCents / 100).toFixed(2).replace(".", ","));
    setPaymentStatus(parsed.paymentStatus);
    setPaymentMethod(parsed.paymentMethod);
    setPlatform(parsed.platform);
    setOrderLocator(parsed.orderLocator);
    if (parsed.zone) setZone(parsed.zone);
    setItems(parsed.items);
  }

  function confirmPlatformDelivery() {
    const url = platformConfirmationUrl(platform, orderLocator, confirmationLink);
    if (!url) return;
    const cleanLocator = orderLocator.trim();
    if (cleanLocator) {
      navigator.clipboard?.writeText(cleanLocator).catch(() => undefined);
      setConfirmNotice(`Localizador ${cleanLocator} copiado! Informe apenas o código do cliente na página aberta.`);
    } else {
      setConfirmNotice("Página de confirmação aberta. Informe o localizador e o código do cliente.");
    }
    window.open(url, "_blank", "noopener,noreferrer");
  }

  async function processFile(selected: File): Promise<boolean> {
    setError("");
    setMessage("");
    if (!isSupportedReceiptFile(selected)) {
      setError("Selecione uma imagem (JPG, PNG, WebP) ou um arquivo PDF.");
      return false;
    }
    const pdf = isPdfFile(selected);
    setFile(selected);
    setPreview(pdf ? "" : URL.createObjectURL(selected));
    setScanning(true);
    setScanProgress(0);
    try {
      const { text, previewUrl } = await recognizeDocument(selected, (progress) => setScanProgress(progress));
      if (previewUrl) setPreview(previewUrl);
      setOrderText(text);
      applyOrder(parseOrderReceipt(text));
      setMessage(text.trim() ? "Leitura concluída. Revise os campos destacados antes de registrar." : "Não foi possível reconhecer texto. Preencha os dados manualmente.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Não foi possível ler o arquivo.");
    } finally {
      setScanning(false);
      setScanProgress(null);
    }
    return true;
  }

  async function scanFile(event: ChangeEvent<HTMLInputElement>) {
    const selected = event.target.files?.[0];
    if (!selected) return;
    const ok = await processFile(selected);
    if (!ok) event.target.value = "";
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");
    if (!pricing) {
      setError(pricingError || "Aguarde o carregamento das taxas de entrega.");
      return;
    }
    const orderTotal = total.trim() ? parseMoneyCents(total) : null;
    let parsedItems: ReceiptItem[];
    try {
      parsedItems = parseItems(orderItemText(items));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Revise os itens do pedido.");
      return;
    }
    if (total.trim() && orderTotal === null) {
      setError("Informe um total válido para o pedido.");
      return;
    }
    const orderDate = new Date(orderDateTime);
    if (Number.isNaN(orderDate.getTime())) {
      setError("Informe uma data e hora válidas para a entrega.");
      return;
    }
    if (zone === "custom" && parseMoneyCents(customFee) === null) {
      setError("Informe uma taxa manual maior que zero.");
      return;
    }
    const manualFee = zone === "custom" ? parseMoneyCents(customFee)! : 0;
    let baseFeeCents: number;
    try {
      baseFeeCents = deliveryFeeCents(zone, false, manualFee, pricing);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "A taxa de entrega é inválida.");
      return;
    }
    setSaving(true);
    let saved = false;
    try {
      const { error: insertError } = await db.from("deliveries").insert({
        driver_id: profile.id,
        order_date: orderDate.toISOString(),
        customer_name: customerName.trim(),
        phone: phone.trim(),
        address: address.trim(),
        reference: reference.trim(),
        items: parsedItems,
        order_total_cents: orderTotal,
        customer_payment_status: paymentStatus,
        customer_payment_method: paymentMethod.trim(),
        platform,
        order_locator: orderLocator.trim(),
        zone,
        base_fee_cents: baseFeeCents,
        elevated,
      });
      if (insertError) throw new Error(`Não foi possível registrar a entrega: ${insertError.message}`);
      saved = true;
      setMessage(`Entrega registrada. Frete calculado: ${formatMoney(deliveryFeeCents(zone, elevated, manualFee, pricing))}.`);
      setFile(null);
      setPreview("");
      setOrderText("");
      setCustomerName("");
      setPhone("");
      setAddress("");
      setReference("");
      setOrderDateTime(localDateTime());
      setTotal("");
      setPaymentStatus("unknown");
      setPaymentMethod("");
      setPlatform("own");
      setOrderLocator("");
      setConfirmationLink("");
      setConfirmNotice("");
      setItems([]);
      setElevated(false);
      setCustomFee("");
      try {
        await onSaved();
      } catch {
        setMessage("Entrega registrada, mas o histórico não atualizou nesta tela. Atualize a página para conferir.");
      }
    } catch (caught) {
      if (saved) setMessage("Entrega registrada. Atualize a página para carregar o histórico.");
      else setError(caught instanceof Error ? caught.message : "Ocorreu um erro ao salvar a entrega.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="panel">
      <div className="panel-heading"><div><span className="eyebrow">PEDIDO NOVO</span><h2>Registrar entrega</h2><p>Escaneie a nota ou preencha os dados manualmente.</p></div><span className="panel-icon"><ScanLine size={19} /></span></div>
      <div className="upload-zone receipt-upload">
        <span className="upload-icon">{scanning ? <span className="spinner" /> : <ScanLine size={23} />}</span>
        <strong>{scanning ? "Lendo a nota do pedido..." : file ? file.name : "Enviar ou fotografar nota do pedido"}</strong>
        <small>{scanning ? `OCR local ${scanProgress === null ? "" : `${Math.round(scanProgress * 100)}%`}` : "A imagem é processada neste dispositivo"}</small>
        {!scanning && (
          <div className="upload-actions">
            <label className="upload-choice-button">
              <Upload size={15} /> Escolher do dispositivo
              <input type="file" onChange={scanFile} disabled={scanning || saving} />
            </label>
            {isDesktopDevice() ? (
              <button type="button" className="upload-choice-button" onClick={() => setCameraOpen(true)} disabled={scanning || saving}>
                <Camera size={15} /> Tirar foto
              </button>
            ) : (
              <label className="upload-choice-button">
                <Camera size={15} /> Tirar foto
                <input type="file" accept="image/*" capture="environment" onChange={scanFile} disabled={scanning || saving} />
              </label>
            )}
          </div>
        )}
      </div>
      <CameraCaptureModal open={cameraOpen} onClose={() => setCameraOpen(false)} onCapture={(captured) => void processFile(captured)} />
      {preview && <div className="order-preview"><img src={preview} alt="Prévia da nota do pedido" /><span>Revise os campos abaixo; o OCR pode cometer erros.</span></div>}
      {scanning && <div className="progress-track"><span style={{ width: `${Math.round((scanProgress ?? 0) * 100)}%` }} /></div>}
      {message && <div className="notice success-notice"><Check size={17} /> {message}</div>}
      {error && <div role="alert" className="notice error-notice">{error}</div>}

      <form onSubmit={submit} className="form-stack">
        <div className="form-section-title"><span>01</span><div><strong>Dados do cliente</strong><small>Confirme endereço e contato antes de sair.</small></div></div>
        <div className="form-grid">
          <label>Nome do cliente<input value={customerName} onChange={(event) => setCustomerName(event.target.value)} placeholder="Nome como aparece no pedido" /></label>
          <label>Telefone<input value={phone} onChange={(event) => setPhone(event.target.value)} inputMode="tel" placeholder="(22) 99999-9999" /></label>
          <label className="span-two">Endereço de entrega<input value={address} onChange={(event) => setAddress(event.target.value)} required placeholder="Rua, número, bairro e cidade" /></label>
          <label className="span-two">Referência<input value={reference} onChange={(event) => setReference(event.target.value)} placeholder="Portão, ponto de referência, complemento..." /></label>
          <label>Data e hora do pedido<input type="datetime-local" value={orderDateTime} onChange={(event) => setOrderDateTime(event.target.value)} required /></label>
        </div>

        <div className="form-section-title"><span>02</span><div><strong>Resumo do pedido</strong><small>Confira itens, total e pagamento do cliente.</small></div></div>
        <div className="item-editor">
          {items.map((item, index) => <div className="item-edit-row" key={`${index}-${item.name}`}><input aria-label={`Quantidade do item ${index + 1}`} type="number" min="1" value={item.quantity} onChange={(event) => setItems((current) => current.map((entry, row) => row === index ? { ...entry, quantity: Number(event.target.value) } : entry))} /><select aria-label={`Categoria do item ${index + 1}`} value={item.category} onChange={(event) => setItems((current) => current.map((entry, row) => row === index ? { ...entry, category: event.target.value as ReceiptItem["category"] } : entry))}><option value="food">Comida</option><option value="drink">Bebida</option><option value="dessert">Sobremesa</option><option value="other">Outro</option></select><input aria-label={`Nome do item ${index + 1}`} value={item.name} onChange={(event) => setItems((current) => current.map((entry, row) => row === index ? { ...entry, name: event.target.value } : entry))} placeholder="Nome do item" /><button className="icon-button danger-icon" type="button" aria-label="Remover item" onClick={() => setItems((current) => current.filter((_, row) => row !== index))}><Trash2 size={15} /></button></div>)}
          <button className="secondary-button small-button" type="button" onClick={() => setItems((current) => [...current, { name: "", quantity: 1, category: "other" }])}><Plus size={15} /> Adicionar item</button>
        </div>
        {orderText && <details className="ocr-details"><summary>Conferir texto reconhecido na nota</summary><pre>{orderText}</pre></details>}
        <div className="form-grid">
          <label>Total do pedido (R$)<input value={total} onChange={(event) => setTotal(event.target.value)} inputMode="decimal" placeholder="0,00" /></label>
          <label>Pagamento do cliente<select value={paymentStatus} onChange={(event) => setPaymentStatus(event.target.value as ParsedOrder["paymentStatus"])}><option value="unknown">Não identificado</option><option value="paid">Pago</option><option value="unpaid">A receber</option><option value="pending">Pendente</option></select></label>
          <label>Forma de pagamento<input value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value)} placeholder="PIX, dinheiro, cartão..." /></label>
          <label>Plataforma do pedido<select value={platform} onChange={(event) => setPlatform(event.target.value as OrderPlatform)}><option value="own">Própria</option><option value="ifood">iFood</option><option value="99food">99Food</option></select></label>
          {platform !== "own" && <label>Localizador do pedido<input value={orderLocator} onChange={(event) => setOrderLocator(event.target.value)} placeholder="Código localizador da nota" /></label>}
          {platform === "99food" && <label className="span-two">Link de confirmação 99Food (opcional)<input value={confirmationLink} onChange={(event) => setConfirmationLink(event.target.value)} placeholder="Cole aqui se a loja enviou um link específico" /></label>}
        </div>
        {platform !== "own" && (
          <div className="delivery-actions">
            <button type="button" className="confirm-delivery-button" onClick={confirmPlatformDelivery}>
              <ExternalLink size={14} /> Confirmar entrega ({platform === "ifood" ? "iFood" : "99Food"})
            </button>
          </div>
        )}
        {confirmNotice && <div className="notice info-notice"><Check size={16} /> {confirmNotice}</div>}

        <div className="form-section-title"><span>03</span><div><strong>Taxa de entrega</strong><small>Confirmada pelo endereço; não altera o valor pago pelo cliente.</small></div></div>
        <div className="form-grid">
          <label>Região<select value={zone} onChange={(event) => setZone(event.target.value as DeliveryRow["zone"])}><option value="center">Próximo ao centro · {pricing ? formatMoney(pricing.center) : "…"}</option><option value="industrial">Vila Industrial · {pricing ? formatMoney(pricing.industrial) : "…"}</option><option value="foquete">Foguete · {pricing ? formatMoney(pricing.foquete) : "…"}</option><option value="custom">Outra região · informar taxa</option></select></label>
          {zone === "custom" && <label>Taxa manual (R$)<input value={customFee} onChange={(event) => setCustomFee(event.target.value)} inputMode="decimal" placeholder="0,00" required /></label>}
          <label className="elevation-toggle"><input type="checkbox" checked={elevated} onChange={(event) => setElevated(event.target.checked)} /><span><strong>Local com alta elevação</strong><small>Adiciona {pricing ? formatMoney(pricing.elevationSurcharge) : "…"} ao frete</small></span></label>
        </div>
        {pricingError && <div role="alert" className="notice error-notice">{pricingError}</div>}
        <div className="fee-preview"><span>Frete desta entrega</span><strong>{feePreviewCents === null ? zone === "custom" && pricing ? "Informe a taxa" : "Carregando taxas" : formatMoney(feePreviewCents)}</strong></div>
        <div className="notice info-notice"><CircleHelp size={16} /> O pagamento do pedido pelo cliente não reduz o saldo que o chefe deve a você.</div>
        <button className="primary-button" type="submit" disabled={saving || scanning}>{saving ? "Salvando entrega..." : "Confirmar e registrar entrega"} <ArrowUpRight size={17} /></button>
      </form>
    </section>
  );
}

function ShiftForm({ profile, shifts, onSaved }: { profile: DriverProfile; shifts: ShiftRow[]; onSaved: () => Promise<void> }) {
  const [date, setDate] = useState(localToday());
  const [start, setStart] = useState("17:00");
  const [end, setEnd] = useState("00:00");
  const [hourlyCents, setHourlyCents] = useState(DEFAULT_SHIFT_HOURLY_CENTS);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const db = requireSupabase();

  useEffect(() => {
    let active = true;
    db.from("driver_rates")
      .select("shift_hourly_cents")
      .eq("driver_id", profile.id)
      .maybeSingle()
      .then(({ data }) => {
        if (active && data?.shift_hourly_cents) {
          setHourlyCents(Number(data.shift_hourly_cents));
        }
      });
    return () => { active = false; };
  }, [db, profile.id]);

  let hours = 0;
  try { hours = shiftHours(start, end); } catch { hours = 0; }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");
    if (hours <= 0) {
      setError("Confira os horários do turno.");
      return;
    }
    setSaving(true);
    let saved = false;
    try {
      const wageCents = shiftWageCents(hours, hourlyCents);
      const { error: insertError } = await db.from("shifts").insert({
        driver_id: profile.id,
        shift_date: date,
        start_time: start,
        end_time: end,
        hours,
        wage_cents: wageCents,
      });
      if (insertError) throw new Error(`Não foi possível registrar o turno: ${insertError.message}`);
      saved = true;
      setMessage(`Turno registrado: ${hours.toFixed(2).replace(".", ",")} h · ${formatMoney(wageCents)}.`);
      try {
        await onSaved();
      } catch {
        setMessage("Turno registrado, mas o histórico não atualizou nesta tela. Atualize a página para conferir.");
      }
    } catch (caught) {
      if (saved) setMessage("Turno registrado. Atualize a página para carregar o histórico.");
      else setError(caught instanceof Error ? caught.message : "Ocorreu um erro ao salvar o turno.");
    } finally {
      setSaving(false);
    }
  }

  return <section className="panel"><div className="panel-heading"><div><span className="eyebrow">HORAS TRABALHADAS</span><h2>Registrar turno</h2><p>O padrão é 17h–0h ({formatMoney(hourlyCents)}/h), totalizando {formatMoney(shiftWageCents(7, hourlyCents))}.</p></div><span className="panel-icon"><Clock3 size={19} /></span></div>
    <form className="form-stack" onSubmit={submit}><div className="form-grid"><label>Data do turno<input type="date" value={date} onChange={(event) => setDate(event.target.value)} required /></label><label>Entrada<input type="time" value={start} onChange={(event) => setStart(event.target.value)} required /></label><label>Saída<input type="time" value={end} onChange={(event) => setEnd(event.target.value)} required /></label></div>
      <div className="fee-preview"><span>{hours ? `${hours.toFixed(2).replace(".", ",")} horas registradas` : "Horário inválido"}</span><strong>{hours ? formatMoney(shiftWageCents(hours, hourlyCents)) : "—"}</strong></div>
      {message && <div className="notice success-notice"><Check size={17} /> {message}</div>}{error && <div role="alert" className="notice error-notice">{error}</div>}
      <button className="primary-button" disabled={saving}>{saving ? "Salvando..." : "Registrar turno"} <ArrowUpRight size={17} /></button>
    </form>
    <div className="history-list compact-list"><h3>Turnos recentes</h3>{shifts.slice(0, 6).map((shift) => <div className="ledger-row" key={shift.id}><span className="ledger-dot positive" /><div className="ledger-copy"><strong>{new Intl.DateTimeFormat("pt-BR", { dateStyle: "medium" }).format(new Date(`${shift.shift_date}T12:00:00`))}</strong><small>{shift.start_time.slice(0, 5)}–{shift.end_time.slice(0, 5)} · {Number(shift.hours).toFixed(2).replace(".", ",")} h</small></div><strong className="ledger-amount positive-text">+{formatMoney(shift.wage_cents)}</strong></div>)}</div>
  </section>;
}

function ManualEntryForm({ profile, onSaved }: { profile: DriverProfile; onSaved: () => Promise<void> }) {
  const [type, setType] = useState<Extract<LedgerType, "advance" | "product_consumption" | "adjustment_credit" | "adjustment_debit" | "customer_payment">>("product_consumption");
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [date, setDate] = useState(localToday());
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const debit = ["advance", "product_consumption", "adjustment_debit"].includes(type);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");
    const amountCents = parseMoneyCents(amount);
    if (!amountCents) {
      setError("Informe um valor maior que zero.");
      return;
    }
    if (!description.trim()) {
      setError("Descreva o motivo do lançamento.");
      return;
    }
    setSaving(true);
    let saved = false;
    try {
      const { error: insertError } = await requireSupabase().from("ledger_entries").insert({
        driver_id: profile.id,
        entry_type: type,
        amount_cents: amountCents,
        description: description.trim(),
        effective_at: new Date(`${date}T12:00:00`).toISOString(),
        source_mode: "driver",
        created_by: profile.id,
        transaction_status: null,
      });
      if (insertError) throw new Error(`Não foi possível salvar o lançamento: ${insertError.message}`);
      saved = true;
      setMessage("Lançamento adicionado ao histórico.");
      setAmount("");
      setDescription("");
      try {
        await onSaved();
      } catch {
        setMessage("Lançamento salvo, mas o histórico não atualizou nesta tela. Atualize a página para conferir.");
      }
    } catch (caught) {
      if (saved) setMessage("Lançamento salvo. Atualize a página para carregar o histórico.");
      else setError(caught instanceof Error ? caught.message : "Ocorreu um erro ao salvar o lançamento.");
    } finally {
      setSaving(false);
    }
  }

  return <section className="panel"><div className="panel-heading"><div><span className="eyebrow">AJUSTES DO DIA</span><h2>Adicionar lançamento</h2><p>Registre consumo, adiantamentos e outros valores com clareza.</p></div><span className="panel-icon"><PackagePlus size={19} /></span></div>
    <form className="form-stack" onSubmit={submit}><div className="form-grid"><label>Tipo de lançamento<select value={type} onChange={(event) => setType(event.target.value as typeof type)}><option value="product_consumption">Consumo de produtos (reduz)</option><option value="advance">Adiantamento (reduz)</option><option value="customer_payment">Pagamento recebido do cliente (informativo)</option><option value="adjustment_credit">Outro valor a receber (aumenta)</option><option value="adjustment_debit">Outro desconto (reduz)</option></select></label><label>Valor (R$)<input value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" placeholder="0,00" required /></label><label>Data<input type="date" value={date} onChange={(event) => setDate(event.target.value)} required /></label><label className="span-two">Descrição / motivo<input value={description} onChange={(event) => setDescription(event.target.value)} required maxLength={500} placeholder="Ex.: refrigerante consumido no turno" /></label></div>
      <div className={`notice ${type === "customer_payment" ? "info-notice" : debit ? "warning-notice" : "success-notice"}`}><CircleHelp size={16} /> {type === "customer_payment" ? "Pagamento do cliente registrado para consulta; não altera o saldo devido pelo chefe." : debit ? "Este lançamento reduzirá o saldo devido a você." : "Este lançamento aumentará o saldo devido a você."}</div>
      {message && <div className="notice success-notice"><Check size={17} /> {message}</div>}{error && <div role="alert" className="notice error-notice">{error}</div>}
      <button className="primary-button" disabled={saving}>{saving ? "Salvando..." : "Salvar no histórico"} <ArrowUpRight size={17} /></button>
    </form>
  </section>;
}

function DriverHistory({ profile, deliveries, entries, shifts, onSaved }: { profile: DriverProfile; deliveries: DeliveryRow[]; entries: LedgerEntry[]; shifts: ShiftRow[]; onSaved: () => Promise<void> }) {
  const [filter, setFilter] = useState<"all" | "delivery" | "finance">("all");
  const [correctionError, setCorrectionError] = useState("");
  const [correctingId, setCorrectingId] = useState("");
  const [confirmFeedback, setConfirmFeedback] = useState("");
  const filteredEntries = entries.filter((entry) => filter === "all" || (filter === "delivery" ? entry.entry_type === "delivery_fee" || entry.entry_type === "elevation_surcharge" : entry.entry_type !== "delivery_fee" && entry.entry_type !== "elevation_surcharge"));
  const itemLabel: Record<ReceiptItem["category"], string> = { food: "Comidas", drink: "Bebidas", dessert: "Sobremesas", other: "Outros" };

  function handleConfirmPlatform(delivery: DeliveryRow) {
    const targetPlatform = delivery.platform ?? "own";
    const locator = delivery.order_locator ?? "";
    const url = platformConfirmationUrl(targetPlatform, locator);
    if (!url) return;
    if (locator.trim()) {
      navigator.clipboard?.writeText(locator.trim()).catch(() => undefined);
      setConfirmFeedback(`Localizador ${locator.trim()} copiado! Informe o código do cliente para finalizar.`);
    } else {
      setConfirmFeedback("Página de confirmação aberta.");
    }
    window.open(url, "_blank", "noopener,noreferrer");
  }

  async function reverse(entry: LedgerEntry) {
    if (!window.confirm(`Estornar o pagamento de ${formatMoney(entry.amount_cents)}? O valor será somado novamente ao saldo devido.`)) return;
    setCorrectionError("");
    setCorrectingId(entry.id);
    try {
      await reversePaymentEntry(entry, "driver", profile.id);
      try {
        await onSaved();
      } catch {
        setCorrectionError("Estorno registrado, mas o histórico não atualizou nesta tela. Atualize a página para conferir.");
      }
    } catch (caught) {
      setCorrectionError(caught instanceof Error ? caught.message : "Não foi possível estornar o pagamento.");
    } finally {
      setCorrectingId("");
    }
  }

  return <section className="panel history-panel"><div className="panel-heading"><div><span className="eyebrow">TUDO EM UM SÓ LUGAR</span><h2>Meu histórico</h2><p>{deliveries.length} entregas · {entries.length} lançamentos · {shifts.length} turnos</p></div><span className="panel-icon"><History size={19} /></span></div>
    {correctionError && <div role="alert" className="notice error-notice">{correctionError}</div>}
    {confirmFeedback && <div className="notice info-notice"><Check size={16} /> {confirmFeedback}</div>}
    <div className="filter-row"><div className="segmented-control">{(["all", "delivery", "finance"] as const).map((value) => <button key={value} className={filter === value ? "selected" : ""} onClick={() => setFilter(value)}>{value === "all" ? "Tudo" : value === "delivery" ? "Entregas" : "Financeiro"}</button>)}</div></div>
    {filter !== "finance" && deliveries.length > 0 && <div className="delivery-history">{deliveries.map((delivery) => {
      const groups = (delivery.items ?? []).reduce<Record<string, ReceiptItem[]>>((all, item) => {
        (all[itemLabel[item.category] ?? "Outros"] ??= []).push(item);
        return all;
      }, {});
      const rawPhoneDigits = delivery.phone.replace(/\D/g, "");
      const phoneDigits = rawPhoneDigits
        ? rawPhoneDigits.startsWith("0800")
          ? rawPhoneDigits
          : rawPhoneDigits.length <= 11
            ? `55${rawPhoneDigits}`
            : rawPhoneDigits
        : "";
      const is0800 = rawPhoneDigits.startsWith("0800");
      return <article className="delivery-card" key={delivery.id}><div className="delivery-card-top"><span className="eyebrow">PEDIDO · {dateTimeLabel(delivery.order_date)}</span><span className={`status-pill status-${delivery.customer_payment_status}`}>{statusLabels[delivery.customer_payment_status]}{delivery.customer_payment_method ? ` · ${delivery.customer_payment_method}` : ""}</span></div><h3><RichText text={delivery.customer_name || "Cliente"} /></h3><p className="address-line"><MapPin size={15} /> <RichText text={`${delivery.address}${delivery.reference ? ` · ${delivery.reference}` : ""}`} /></p>
        <div className="delivery-actions"><a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(delivery.address)}`} target="_blank" rel="noreferrer">Abrir no Maps <ArrowUpRight size={14} /></a>{phoneDigits && <><a href={`tel:${phoneDigits}`}><Phone size={14} /> Ligar</a>{!is0800 && <a href={`https://wa.me/${phoneDigits}`} target="_blank" rel="noreferrer"><MessageCircle size={14} /> WhatsApp</a>}</>}{(delivery.platform === "ifood" || delivery.platform === "99food") && <button type="button" className="confirm-delivery-button" onClick={() => handleConfirmPlatform(delivery)}><ExternalLink size={14} /> Confirmar entrega ({delivery.platform === "ifood" ? "iFood" : "99Food"})</button>}</div>
        {Object.entries(groups).map(([name, list]) => <div className="item-summary" key={name}><strong>{name}</strong><span><RichText text={list.map((item) => `${item.quantity}× ${item.name}`).join(" · ")} /></span></div>)}
        <div className="delivery-card-bottom"><span>{zoneLabels[delivery.zone]}{delivery.elevated ? ` · Elevação ${formatMoney(delivery.elevation_surcharge_cents)}` : ""}</span><strong>Frete {formatMoney(delivery.base_fee_cents + delivery.elevation_surcharge_cents)}</strong>{delivery.order_total_cents !== null && <span>Pedido {formatMoney(delivery.order_total_cents)}</span>}</div>
      </article>;
    })}</div>}
    {filter !== "delivery" && <div className="history-list"><h3>Movimentações financeiras</h3>{filteredEntries.map((entry) => {
      const effect = entryEffect(entry);
      const hasCorrection = entries.some((candidate) => candidate.correction_of === entry.id);
      return <div className="ledger-row" key={entry.id}><span className={`ledger-dot ${effect >= 0 ? "positive" : "negative"}`} /><div className="ledger-copy"><strong>{ledgerTypeLabel(entry.entry_type)}</strong><small><RichText text={entry.description} /> · {dateTimeLabel(entry.effective_at)} · {entry.source_mode === "driver" ? "Entregador" : entry.source_mode === "chef" ? "Chefe" : "Sistema"}</small>{entry.receipt_path && <a className="inline-link" href={publicReceiptUrl(entry.receipt_path)} target="_blank" rel="noreferrer">Comprovante anexado <ArrowUpRight size={13} /></a>}{entry.entry_type === "payment_to_driver" && (hasCorrection ? <small className="positive-text">Estornado</small> : <button className="text-action correction-action" onClick={() => reverse(entry)} disabled={correctingId === entry.id}>{correctingId === entry.id ? "Estornando..." : "Estornar pagamento"}</button>)}</div><strong className={`ledger-amount ${effect > 0 ? "positive-text" : effect < 0 ? "negative-text" : ""}`}>{effect > 0 ? "+" : effect < 0 ? "−" : ""}{formatMoney(entry.amount_cents)}</strong></div>;
    })}{filteredEntries.length === 0 && <div className="empty-state"><History size={24} /><strong>Nenhum lançamento neste filtro</strong><span>Os movimentos aparecerão aqui conforme forem registrados.</span></div>}</div>}
    {deliveries.length === 0 && filter !== "finance" && <div className="empty-state"><ReceiptText size={24} /><strong>Suas entregas aparecerão aqui</strong><span>Registre seu primeiro pedido para começar.</span></div>}
  </section>;
}
