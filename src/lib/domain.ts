export type DeliveryZone = "center" | "industrial" | "foquete" | "custom";
export type OrderPlatform = "own" | "ifood" | "99food";
export type LedgerType =
  | "delivery_fee"
  | "elevation_surcharge"
  | "shift_wage"
  | "payment_to_driver"
  | "advance"
  | "product_consumption"
  | "adjustment_credit"
  | "adjustment_debit"
  | "customer_payment";

export type PaymentStatus = "paid" | "unpaid" | "pending" | "unknown";

export interface ReceiptItem {
  name: string;
  quantity: number;
  category: "food" | "drink" | "dessert" | "other";
}

export interface ParsedOrder {
  customerName: string;
  phone: string;
  address: string;
  reference: string;
  totalCents: number | null;
  paymentStatus: PaymentStatus;
  paymentMethod: string;
  items: ReceiptItem[];
  orderDateTime: string | null;
  platform: OrderPlatform;
  orderLocator: string;
  zone: DeliveryZone | null;
}

export interface ParsedBankReceipt {
  amountCents: number | null;
  transactionDate: string;
  status: "completed" | "pending" | "failed" | "unknown";
  payer: string;
  payee: string;
  transactionReference: string;
}

export interface LedgerEntry {
  id: string;
  driver_id: string;
  entry_type: LedgerType;
  amount_cents: number;
  description: string;
  effective_at: string;
  source_mode: "driver" | "chef" | "system";
  transaction_status: "completed" | "pending" | "failed" | null;
  transaction_reference: string | null;
  receipt_path: string | null;
  correction_of: string | null;
}

export interface DriverProfile {
  id: string;
  display_name: string;
  created_at: string;
}

export interface DeliveryRow {
  id: string;
  driver_id: string;
  order_date: string;
  customer_name: string;
  phone: string;
  address: string;
  reference: string;
  items: ReceiptItem[];
  order_total_cents: number | null;
  customer_payment_status: PaymentStatus;
  customer_payment_method: string;
  platform?: OrderPlatform;
  order_locator?: string;
  zone: DeliveryZone;
  base_fee_cents: number;
  elevated: boolean;
  elevation_surcharge_cents: number;
  created_at: string;
}

export interface ShiftRow {
  id: string;
  driver_id: string;
  shift_date: string;
  start_time: string;
  end_time: string;
  hours: number;
  wage_cents: number;
  description: string;
  created_at: string;
}

export interface DeliveryPricing {
  center: number;
  industrial: number;
  foquete: number;
  elevationSurcharge: number;
}

export interface DriverRates {
  driver_id: string;
  center_fee_cents: number;
  industrial_fee_cents: number;
  foquete_fee_cents: number;
  elevation_surcharge_cents: number;
  shift_hourly_cents: number;
  updated_at?: string;
}

export const DEFAULT_SHIFT_HOURLY_CENTS = 1000;

export const defaultDeliveryPricing: DeliveryPricing = {
  center: 750,
  industrial: 1200,
  foquete: 1600,
  elevationSurcharge: 600,
};

export function deliveryPricingFromRates(
  rates?: Partial<DriverRates> | null,
  fallback: DeliveryPricing = defaultDeliveryPricing,
): DeliveryPricing {
  return {
    center: rates?.center_fee_cents ?? fallback.center,
    industrial: rates?.industrial_fee_cents ?? fallback.industrial,
    foquete: rates?.foquete_fee_cents ?? fallback.foquete,
    elevationSurcharge: rates?.elevation_surcharge_cents ?? fallback.elevationSurcharge,
  };
}

export function platformConfirmationUrl(
  platform: OrderPlatform,
  locator: string,
  customUrl?: string,
): string | null {
  const cleanLocator = locator.replace(/\s+/g, "").trim();
  if (platform === "ifood") {
    return cleanLocator
      ? `https://confirmacao-entrega-propria.ifood.com.br/${encodeURIComponent(cleanLocator)}`
      : "https://confirmacao-entrega-propria.ifood.com.br/";
  }
  if (platform === "99food") {
    const trimmedCustom = customUrl?.trim();
    if (trimmedCustom) return trimmedCustom;
    return "https://food.99app.com/";
  }
  return null;
}

export function deliveryFeeCents(
  zone: DeliveryZone,
  elevated: boolean,
  customCents = 0,
  pricing: DeliveryPricing = defaultDeliveryPricing,
): number {
  const baseFee = zone === "custom" ? customCents : pricing[zone];
  if (!Number.isInteger(baseFee) || baseFee <= 0) {
    throw new Error("Informe uma taxa de entrega maior que zero.");
  }
  return baseFee + (elevated ? pricing.elevationSurcharge : 0);
}

export function shiftHours(start: string, end: string): number {
  const startMinutes = parseClock(start);
  const endMinutes = parseClock(end);
  if (startMinutes === endMinutes) {
    throw new Error("Os horários de início e término não podem ser iguais.");
  }
  const duration = endMinutes > startMinutes
    ? endMinutes - startMinutes
    : 24 * 60 - startMinutes + endMinutes;
  return duration / 60;
}

function parseClock(value: string): number {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!match) {
    throw new Error("Informe um horário válido no formato HH:MM.");
  }
  return Number(match[1]) * 60 + Number(match[2]);
}

export function shiftWageCents(hours: number, hourlyCents = DEFAULT_SHIFT_HOURLY_CENTS): number {
  if (!Number.isFinite(hours) || hours <= 0) {
    throw new Error("A duração do turno deve ser maior que zero.");
  }
  if (!Number.isInteger(hourlyCents) || hourlyCents <= 0) {
    throw new Error("Informe um valor por hora maior que zero.");
  }
  return Math.round(hours * hourlyCents);
}

export function ledgerEffectCents(entry: Pick<LedgerEntry, "entry_type" | "amount_cents">): number {
  const creditTypes: LedgerType[] = [
    "delivery_fee",
    "elevation_surcharge",
    "shift_wage",
    "adjustment_credit",
  ];
  if (entry.entry_type === "customer_payment") return 0;
  return creditTypes.includes(entry.entry_type) ? entry.amount_cents : -entry.amount_cents;
}

export function payableBalanceCents(entries: Array<Pick<LedgerEntry, "entry_type" | "amount_cents">>): number {
  return entries.reduce((total, entry) => total + ledgerEffectCents(entry), 0);
}

export function formatMoney(cents: number): string {
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
  }).format(cents / 100);
}

export function parseMoneyCents(value: string): number | null {
  const input = value.trim();
  if (!input) return null;
  const normalized = input.includes(",")
    ? input.replace(/\./g, "").replace(",", ".")
    : input;
  if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) return null;
  const amount = Math.round(Number(normalized) * 100);
  return Number.isSafeInteger(amount) && amount > 0 ? amount : null;
}

export function detectDeliveryZone(text: string): DeliveryZone | null {
  const normalized = text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  if (/\bvila\s+[il1]ndustrial\b|\bv\.?\s*[il1]ndustrial\b/.test(normalized)) {
    return "industrial";
  }
  if (/\bfoguete\b|\bfoquete\b/.test(normalized)) {
    return "foquete";
  }
  if (/\bcentro\b|\bpraia\s+grande\b|\bpraia\s+dos\s+anjos\b|\bprainha\b/.test(normalized)) {
    return "center";
  }
  return null;
}

function formatGoogleMapsAddress(addressLines: string[]): string {
  const cleaned: string[] = [];
  for (const rawLine of addressLines) {
    const line = rawLine
      .replace(/\s*(?:refer[eê]ncia|ref\.?)\s*[:\-].*$/i, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!line) continue;
    if (/^\d+[a-zA-Z]?$/.test(line) && cleaned.length > 0) {
      cleaned[cleaned.length - 1] = `${cleaned[cleaned.length - 1]}, ${line}`;
      continue;
    }
    const normalizedSegments = line
      .split(/\s+[-–—]\s+/)
      .map((part) => part.trim())
      .filter(Boolean);
    cleaned.push(...normalizedSegments);
  }
  return cleaned.join(" - ");
}

function extractOrderPhone(text: string, platform: OrderPlatform): string {
  const zero800Match = text.match(/\b0800[\s.-]*\d{3}[\s.-]*\d{4}\b/);
  if (platform === "ifood" && zero800Match) {
    return zero800Match[0].replace(/\s+/g, " ").trim();
  }

  const headerEnd = text.search(/^(?:endere[cçg][oa](?:\s+para\s+entrega)?|itens?\s+do\s+pedido|observa[cç][oõ]es)/im);
  const headerText = headerEnd > 0 ? text.slice(0, headerEnd) : text;

  const labeledPhone = headerText.match(
    /(?:te[l1]efone(?:\s+do\s+cliente)?|fone|tel\.?|whatsapp)\s*[:\-]?\s*((?:\+?55\s*)?\(?\d{2}\)?[\s.-]*9?\d{4}[\s.-]*\d{4})/i,
  );
  if (labeledPhone?.[1]) {
    return labeledPhone[1].replace(/\s+/g, " ").trim();
  }

  const headerPhone = headerText.match(/\(?\d{2}\)?[\s.-]*9?\d{4}[-.\s]+\d{4}/);
  if (headerPhone?.[0]) {
    return headerPhone[0].replace(/\s+/g, " ").trim();
  }

  if (zero800Match) {
    return zero800Match[0].replace(/\s+/g, " ").trim();
  }

  return "";
}

function extractOrderLocator(text: string, platform: OrderPlatform): string {
  const locatorMatch = text.match(
    /loca[l1i]+zador(?:\s+do\s+ped[i1]do)?\s*[:#\-]?\s*([A-Z0-9]{4,12})/i,
  );
  if (locatorMatch?.[1]) {
    return locatorMatch[1].trim();
  }

  if (platform === "ifood") {
    const after0800 = text.match(
      /0800[\s.-]*\d{3}[\s.-]*\d{4}[^\n\r]*?\b[I1]D\s*[:#\-]?\s*(\d[\d\s\r\n]{2,11}\d)(?!\d)/i,
    );
    if (after0800?.[1]) {
      const compact = after0800[1].replace(/\s+/g, "");
      if (compact.length >= 4 && compact.length <= 12) return compact;
    }
  }

  const shortIdMatch = text.match(/\b[I1]D\s*[:#\-]?\s*(\d[\d\s\r\n]{2,11}\d)(?!\d)/i);
  if (shortIdMatch?.[1]) {
    const compact = shortIdMatch[1].replace(/\s+/g, "");
    if (compact.length >= 4 && compact.length <= 12) return compact;
  }

  return "";
}

export function parseOrderReceipt(text: string): ParsedOrder {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const platform: OrderPlatform = /\b99\s*food\b|\b99f00d\b|\bpedido\s+99\b/i.test(text)
    ? "99food"
    : /\bifood\b|\bi[fF]00d\b/i.test(text)
      ? "ifood"
      : "own";
  const phone = extractOrderPhone(text, platform);
  const customerMatch = text.match(/(?:cliente|nome)\s*[:\-]\s*([^\n\r]+)/i);
  const referenceMatch = text.match(/(?:refer[eê]ncia|ref\.?)\s*[:\-]\s*([^\n\r]+)/i);
  const addressIndex = lines.findIndex((line) => /endere[cçg][oa](?:\s+para\s+entrega)?\s*[:\-]?/i.test(line));
  const addressLines: string[] = [];
  if (addressIndex >= 0) {
    const firstLine = lines[addressIndex].replace(/^.*?endere[cçg][oa](?:\s+para\s+entrega)?\s*[:\-]?\s*/i, "").trim();
    if (firstLine && !/^(?:refer[eê]ncia|ref\.?)\s*[:\-]/i.test(firstLine)) {
      addressLines.push(firstLine);
    }
    for (const line of lines.slice(addressIndex + 1)) {
      if (/^(?:previs[aã]o|entrega\s+pr[oó]pria|itens?\s+do\s+pedido|subtotal|taxa|total|formas?\s+de\s+pagamento|cliente|telefone|observa[cç][oõ]es|pedido\s*(?:n|no|nº|#))/i.test(line)) break;
      if (/^(?:refer[eê]ncia|ref\.?|ponto\s+de\s+ref(?:er[eê]ncia)?|complemento|comp\.?)\s*[:\-]/i.test(line)) continue;
      addressLines.push(line);
    }
  }
  const address = formatGoogleMapsAddress(addressLines);

  const totalLineMatch = text.match(/^(?!.*subtotal).*?\btotal\b[^\n\r]*?(?:R\$|RS|R5)\s*([\d.]+,\d{2})/im);
  const amounts = [...text.matchAll(/(?:R\$|RS|R5)\s*([\d.]+,\d{2})/gi)]
    .map((match) => parseBrazilianMoney(match[1]))
    .filter((amount): amount is number => amount !== null);
  const totalCents = totalLineMatch
    ? parseBrazilianMoney(totalLineMatch[1])
    : (amounts.length ? amounts[amounts.length - 1] : null);

  const orderLocator = extractOrderLocator(text, platform);

  const paymentSectionIndex = lines.findIndex((line) => /formas?\s+de\s+pagamento/i.test(line));
  const paymentText = paymentSectionIndex >= 0 ? lines.slice(paymentSectionIndex).join("\n") : text;
  const paymentMethod = /\bcart[aã]o\s+de\s+cr[eé]dito\b|\bcr[eé]dito\b/i.test(paymentText)
    ? "Cartão de crédito"
    : /\bcart[aã]o\s+de\s+d[eé]bito\b|\bd[eé]bito\b/i.test(paymentText)
      ? "Cartão de débito"
      : /\bpix\b/i.test(paymentText)
        ? "PIX"
        : /\bdinheiro\b/i.test(paymentText)
          ? "Dinheiro"
          : /\b99\s*food\b/i.test(paymentText)
            ? "99Food"
            : /\bifood\b/i.test(paymentText)
              ? "iFood"
              : /\bcart[aã]o\b/i.test(paymentText)
                ? "Cartão"
                : /\bvoucher\b|\bvale\b/i.test(paymentText)
                  ? "Voucher"
                  : "";

  const paymentStatus: PaymentStatus = /\b(pago|aprovado|recebido|quitado)\b/i.test(text)
    ? "paid"
    : /\b(aguardando|pendente)\b/i.test(text)
      ? "pending"
      : /\b(n[aã]o\s+pago|a\s+pagar|devido|troco\s+para)\b/i.test(text)
        ? "unpaid"
        : "unknown";
  const orderDateMatch = text.match(/\b(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2})\b/);
  const itemSectionIndex = lines.findIndex((line) => /itens?\s+do\s+pedido/i.test(line));
  const itemLines: string[] = [];
  for (const line of itemSectionIndex >= 0 ? lines.slice(itemSectionIndex + 1) : lines) {
    if (/^(?:subtotal|taxa|total|quantidade|formas?\s+de\s+pagamento)\b/i.test(line)) break;
    itemLines.push(line);
  }

  return {
    customerName: customerMatch?.[1]?.trim() ?? "",
    phone,
    address,
    reference: referenceMatch?.[1]?.trim() ?? "",
    totalCents,
    paymentStatus,
    paymentMethod,
    items: itemLines.flatMap((line) => {
      const item = parseReceiptItem(line);
      return item ? [item] : [];
    }),
    orderDateTime: orderDateMatch
      ? `${orderDateMatch[3]}-${orderDateMatch[2]}-${orderDateMatch[1]}T${orderDateMatch[4]}:${orderDateMatch[5]}`
      : null,
    platform,
    orderLocator,
    zone: detectDeliveryZone(`${address}\n${text}`),
  };
}

export function parseBankReceipt(text: string): ParsedBankReceipt {
  const amounts = [...text.matchAll(/R\$\s*([\d.]+,\d{2})/gi)]
    .map((match) => parseBrazilianMoney(match[1]))
    .filter((amount): amount is number => amount !== null);
  const referenceMatch = text.match(
    /(?:id\s+da\s+transa[cç][aã]o|identificador(?:\s+da\s+transa[cç][aã]o)?|e2e(?:id)?|end[- ]to[- ]end)\s*[:#\-]?\s*([A-Z0-9.-]{8,})/i,
  );
  const dateMatch = text.match(/\b(\d{2}\/\d{2}\/\d{4}(?:\s+\d{2}:\d{2}(?::\d{2})?)?)\b/);
  const payerMatch = text.match(/(?:pagador|de\s*[:\-])\s*([^\n\r]+)/i);
  const payeeMatch = text.match(/(?:recebedor|para\s*[:\-])\s*([^\n\r]+)/i);
  const status = /\b(pendente|em processamento)\b/i.test(text)
    ? "pending"
    : /\b(cancelad[oa]|recusad[oa]|falhou|n[aã]o conclu[ií]d[oa])\b/i.test(text)
      ? "failed"
      : /\b(conclu[ií]d[oa]|realizad[oa]|efetuad[oa]|aprovad[oa]|transfer[eê]ncia feita)\b/i.test(text)
        ? "completed"
        : "unknown";

  return {
    amountCents: amounts.length ? amounts[0] : null,
    transactionDate: dateMatch?.[1] ?? "",
    status,
    payer: payerMatch?.[1]?.trim() ?? "",
    payee: payeeMatch?.[1]?.trim() ?? "",
    transactionReference: referenceMatch?.[1]?.trim() ?? "",
  };
}

function parseBrazilianMoney(value: string): number | null {
  const normalized = value.replace(/\./g, "").replace(",", ".");
  const amount = Number(normalized);
  return Number.isFinite(amount) ? Math.round(amount * 100) : null;
}

function parseReceiptItem(line: string): ReceiptItem | null {
  const match = /^(\d{1,2})\s*[xX]?\s+(.+?)(?:\s+(?:R\$|RS|R5)\s*[\d.,]+)?$/i.exec(line);
  if (!match) return null;
  const name = match[2].trim();
  if (name.length < 3 || /^(itens?|subtotal|total|taxa|entrega|quantidade|pedido|cliente|telefone|endere[cç]o|pedidos\s+na\s+loja)\b/i.test(name)) {
    return null;
  }
  const category: ReceiptItem["category"] = /\b(sobremesa|doce|pudim|bolo|sorvete|brigadeiro)\b/i.test(name)
    ? "dessert"
    : /\b(bebida|refrigerante|suco|água|agua|cerveja|coca|guaran[aá])\b/i.test(name)
      ? "drink"
      : /\b(burger|hamb[uú]rguer|pizza|sandu[ií]che|batata|por[cç][aã]o|comida|prato)\b/i.test(name)
        ? "food"
        : "other";
  return { name, quantity: Number(match[1]), category };
}
