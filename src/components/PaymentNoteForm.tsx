import { useEffect, useState } from "react";
import type { ChangeEvent, FormEvent } from "react";
import { AlertTriangle, Camera, CheckCircle2, FileImage, LoaderCircle, ScanLine, Upload } from "lucide-react";
import { CameraCaptureModal, isDesktopDevice } from "./CameraCaptureModal";
import { parseBankReceipt, parseMoneyCents } from "../lib/domain";
import type { DriverProfile, ParsedBankReceipt } from "../lib/domain";
import { isPdfFile, recognizeDocument } from "../lib/ocr";
import { requireSupabase } from "../lib/supabase";

interface PaymentNoteFormProps {
  driver: DriverProfile;
  mode: "driver" | "chef";
  balanceCents: number;
  onSaved: () => Promise<void>;
}

function receiptDateTime(value: string): { date: string; time: string } | null {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}):(\d{2}))?/.exec(value);
  if (!match) return null;
  return { date: `${match[3]}-${match[2]}-${match[1]}`, time: match[4] ? `${match[4]}:${match[5]}` : "" };
}

function dateAtLocalTime(dateValue: string, timeValue: string): string {
  const date = new Date(`${dateValue}T${timeValue}:00`);
  if (Number.isNaN(date.getTime())) throw new Error("Informe uma data válida para o pagamento.");
  return date.toISOString();
}

export function PaymentNoteForm({ driver, mode, balanceCents, onSaved }: PaymentNoteFormProps) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState("");
  const [ocrText, setOcrText] = useState("");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [status, setStatus] = useState<ParsedBankReceipt["status"]>("unknown");
  const [payer, setPayer] = useState("");
  const [payee, setPayee] = useState("");
  const [reference, setReference] = useState("");
  const [description, setDescription] = useState("Pagamento bancário");
  const [progress, setProgress] = useState<number | null>(null);
  const [scanning, setScanning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [cameraOpen, setCameraOpen] = useState(false);

  useEffect(() => () => {
    if (preview.startsWith("blob:")) URL.revokeObjectURL(preview);
  }, [preview]);

  async function processFile(selected: File): Promise<boolean> {
    setError("");
    setMessage("");
    const pdf = isPdfFile(selected);
    if (!["image/jpeg", "image/png", "image/webp"].includes(selected.type) && !pdf) {
      setError("Use uma imagem JPG, PNG, WebP ou um arquivo PDF. Converta imagens HEIC antes de enviar.");
      return false;
    }
    if (selected.size > 10 * 1024 * 1024) {
      setError("O arquivo deve ter no máximo 10 MB.");
      return false;
    }
    setFile(selected);
    setPreview(pdf ? "" : URL.createObjectURL(selected));
    setScanning(true);
    setProgress(0);
    setOcrText("");
    setAmount("");
    setDate("");
    setTime("");
    setStatus("unknown");
    setPayer("");
    setPayee("");
    setReference("");
    try {
      const { text, previewUrl } = await recognizeDocument(selected, (value) => setProgress(value));
      if (previewUrl) setPreview(previewUrl);
      setOcrText(text);
      const parsed = parseBankReceipt(text);
      applyParsedReceipt(parsed);
      setMessage(text.trim() ? "Leitura concluída. Confira e corrija os campos antes de registrar." : "Não foi possível reconhecer texto. Preencha os campos manualmente.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Não foi possível ler o arquivo.");
    } finally {
      setScanning(false);
      setProgress(null);
    }
    return true;
  }

  async function chooseFile(event: ChangeEvent<HTMLInputElement>) {
    const selected = event.target.files?.[0];
    if (!selected) return;
    const ok = await processFile(selected);
    if (!ok) event.target.value = "";
  }

  function applyParsedReceipt(parsed: ParsedBankReceipt) {
    setAmount(parsed.amountCents === null ? "" : (parsed.amountCents / 100).toFixed(2).replace(".", ","));
    const transactionDate = receiptDateTime(parsed.transactionDate);
    if (transactionDate) {
      setDate(transactionDate.date);
      setTime(transactionDate.time);
    } else {
      setDate("");
      setTime("");
    }
    setStatus(parsed.status);
    setPayer(parsed.payer);
    setPayee(parsed.payee);
    setReference(parsed.transactionReference);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");
    const amountCents = parseMoneyCents(amount);
    if (!file || !preview) {
      setError("Anexe ou fotografe o comprovante bancário para continuar.");
      return;
    }
    if (!amountCents) {
      setError("Informe um valor de pagamento válido.");
      return;
    }
    if (status !== "completed") {
      setError("Só é possível registrar pagamentos com status confirmado como concluído. Revise o comprovante e o status.");
      return;
    }

    let effectiveAt: string;
    try {
      effectiveAt = dateAtLocalTime(date, time);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Informe uma data e hora válidas.");
      return;
    }
    const db = requireSupabase();
    const transactionReference = reference.trim() || null;
    setSaving(true);
    let saved = false;
    try {
      if (transactionReference) {
        const { data: duplicate, error: duplicateError } = await db
          .from("ledger_entries")
          .select("id")
          .eq("entry_type", "payment_to_driver")
          .eq("transaction_reference", transactionReference)
          .maybeSingle();
        if (duplicateError) throw new Error(`Não foi possível verificar duplicidade: ${duplicateError.message}`);
        if (duplicate) throw new Error("Este identificador de transação já aparece no histórico. Confira antes de tentar novamente.");
      } else {
        const dayStart = new Date(`${date}T00:00:00`).toISOString();
        const nextDay = new Date(`${date}T12:00:00`);
        nextDay.setDate(nextDay.getDate() + 1);
        const nextDate = `${nextDay.getFullYear()}-${String(nextDay.getMonth() + 1).padStart(2, "0")}-${String(nextDay.getDate()).padStart(2, "0")}`;
        const dayEnd = new Date(`${nextDate}T00:00:00`).toISOString();
        const { data: similar, error: similarError } = await db
          .from("ledger_entries")
          .select("id")
          .eq("driver_id", driver.id)
          .eq("entry_type", "payment_to_driver")
          .eq("amount_cents", amountCents)
          .gte("effective_at", dayStart)
          .lt("effective_at", dayEnd)
          .limit(1);
        if (similarError) throw new Error(`Não foi possível verificar pagamentos semelhantes: ${similarError.message}`);
        if (similar?.length && !window.confirm("Já existe um pagamento do mesmo valor neste dia sem identificador bancário. Deseja registrar mesmo assim?")) return;
      }

      const pdf = isPdfFile(file);
      const extension = pdf ? "pdf" : file.type === "image/png" ? "png" : file.type === "image/webp" ? "webp" : "jpg";
      const contentType = pdf ? "application/pdf" : file.type;
      const path = `${driver.id}/${crypto.randomUUID()}.${extension}`;
      const { error: uploadError } = await db.storage.from("payment-proofs").upload(path, file, {
        contentType,
        upsert: false,
      });
      if (uploadError) throw new Error(`Não foi possível guardar a imagem do comprovante: ${uploadError.message}`);

      const { data: sessionResult, error: sessionError } = await db.auth.getSession();
      if (sessionError || !sessionResult.session?.user) {
        throw new Error(`Não foi possível confirmar o usuário atual${sessionError ? `: ${sessionError.message}` : "."}`);
      }
      const createdBy: string = sessionResult.session.user.id;
      const transactionDescription = [
        description.trim() || "Pagamento bancário",
        payer.trim() ? `Pagador: ${payer.trim()}` : "",
        payee.trim() ? `Recebedor: ${payee.trim()}` : "",
      ].filter(Boolean).join(" · ");
      const { error: insertError } = await db.from("ledger_entries").insert({
        driver_id: driver.id,
        entry_type: "payment_to_driver",
        amount_cents: amountCents,
        description: transactionDescription,
        effective_at: effectiveAt,
        source_mode: mode,
        created_by: createdBy,
        transaction_reference: transactionReference,
        transaction_status: "completed",
        receipt_path: path,
      });
      if (insertError) {
        throw new Error(`A imagem foi guardada, mas o lançamento não foi salvo: ${insertError.message}. Revise o histórico antes de tentar novamente.`);
      }

      saved = true;
      setMessage(`Nota registrada. O saldo foi reduzido em R$ ${(amountCents / 100).toFixed(2).replace(".", ",")}. Saldo após o lançamento: R$ ${((balanceCents - amountCents) / 100).toFixed(2).replace(".", ",")}.`);
      setFile(null);
      setPreview("");
      setOcrText("");
      setAmount("");
      setDate("");
      setTime("");
      setStatus("unknown");
      setReference("");
      setPayer("");
      setPayee("");
      setDescription("Pagamento bancário");
      try {
        await onSaved();
      } catch {
        setMessage("Nota registrada e saldo atualizado no servidor, mas a tela não conseguiu recarregar o histórico. Atualize a página para conferir.");
      }
    } catch (caught) {
      if (saved) {
        setMessage("Nota registrada e saldo atualizado no servidor. Atualize a página para conferir o histórico.");
      } else {
        setError(caught instanceof Error ? caught.message : "Não foi possível registrar a Nota de Pagamento.");
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="panel payment-panel">
      <div className="panel-heading"><div><span className="eyebrow">COMPROVANTE BANCÁRIO</span><h2>Registrar pagamento</h2><p>Pagamento para {driver.display_name}. Envie o comprovante original do banco; o OCR roda no dispositivo.</p></div><span className="panel-icon"><ScanLine size={19} /></span></div>
      <form onSubmit={submit} className="form-stack">
        <div className="upload-zone">
          <span className="upload-icon">{scanning ? <LoaderCircle className="spin" size={23} /> : file ? <FileImage size={23} /> : <Camera size={23} />}</span>
          <strong>{scanning ? "Lendo comprovante..." : file ? file.name : "Enviar ou fotografar comprovante"}</strong>
          <small>{scanning ? `OCR local ${progress === null ? "" : `${Math.round(progress * 100)}%`}` : "JPG, PNG, WebP ou PDF · até 10 MB"}</small>
          {!scanning && (
            <div className="upload-actions">
              <label className="upload-choice-button">
                <Upload size={15} /> Escolher do dispositivo
                <input type="file" onChange={chooseFile} disabled={scanning || saving} />
              </label>
              {isDesktopDevice() ? (
                <button type="button" className="upload-choice-button" onClick={() => setCameraOpen(true)} disabled={scanning || saving}>
                  <Camera size={15} /> Tirar foto
                </button>
              ) : (
                <label className="upload-choice-button">
                  <Camera size={15} /> Tirar foto
                  <input type="file" accept="image/*" capture="environment" onChange={chooseFile} disabled={scanning || saving} />
                </label>
              )}
            </div>
          )}
        </div>
        <CameraCaptureModal open={cameraOpen} onClose={() => setCameraOpen(false)} onCapture={(captured) => void processFile(captured)} />

        {preview && <div className="proof-preview"><img src={preview} alt="Prévia do comprovante bancário anexado" /><span><CheckCircle2 size={15} /> Imagem anexada ao histórico após salvar</span></div>}
        {file && <div className="form-grid">
          <label>Valor pago (R$)<input value={amount} onChange={(event) => setAmount(event.target.value)} required inputMode="decimal" placeholder="0,00" /></label>
          <label>Data do pagamento<input type="date" value={date} onChange={(event) => setDate(event.target.value)} required /></label>
          <label>Horário do pagamento<input type="time" value={time} onChange={(event) => setTime(event.target.value)} required /></label>
          <label>Status da transação<select value={status} onChange={(event) => setStatus(event.target.value as ParsedBankReceipt["status"])}><option value="unknown">Não reconhecido — revisar</option><option value="completed">Concluído</option><option value="pending">Pendente</option><option value="failed">Cancelado/recusado</option></select></label>
          <label>Identificador bancário<input value={reference} onChange={(event) => setReference(event.target.value)} placeholder="E2E ID ou ID da transação" /></label>
          <label>Pagador<input value={payer} onChange={(event) => setPayer(event.target.value)} placeholder="Se aparecer no comprovante" /></label>
          <label>Recebedor<input value={payee} onChange={(event) => setPayee(event.target.value)} placeholder="Se aparecer no comprovante" /></label>
          <label className="span-two">Descrição<input value={description} onChange={(event) => setDescription(event.target.value)} maxLength={120} required /></label>
        </div>}

        {scanning && <div className="progress-track"><span style={{ width: `${Math.round((progress ?? 0) * 100)}%` }} /></div>}
        {message && <div className="notice success-notice"><CheckCircle2 size={17} /> {message}</div>}
        {error && <div role="alert" className="notice error-notice"><AlertTriangle size={17} /> {error}</div>}
        {ocrText && <details className="ocr-details"><summary>Conferir texto reconhecido no comprovante</summary><pre>{ocrText}</pre></details>}

        <div className="notice warning-notice small-notice"><AlertTriangle size={16} /> O OCR não autentica a transação. Confira a imagem e o status; o saldo só muda após confirmar.</div>
        <button className="primary-button" type="submit" disabled={saving || scanning || !file}>{saving ? "Registrando..." : "Confirmar pagamento"} <span>→</span></button>
      </form>
    </section>
  );
}
