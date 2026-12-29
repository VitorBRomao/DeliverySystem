import type { LedgerEntry } from "./domain";
import { requirePublicSupabase, requireSupabase } from "./supabase";

export async function reversePaymentEntry(
  entry: LedgerEntry,
  mode: "driver" | "chef",
  actorId: string | null,
): Promise<void> {
  const db = mode === "chef" ? requirePublicSupabase() : requireSupabase();
  if (entry.entry_type !== "payment_to_driver" || entry.transaction_status !== "completed") {
    throw new Error("Somente pagamentos concluídos podem ser estornados.");
  }
  if (entry.correction_of) {
    throw new Error("Este lançamento já é uma correção.");
  }

  const { data: existing, error: lookupError } = await db
    .from("ledger_entries")
    .select("id")
    .eq("correction_of", entry.id)
    .maybeSingle();
  if (lookupError) throw new Error(`Não foi possível conferir o histórico de estorno: ${lookupError.message}`);
  if (existing) throw new Error("Este pagamento já foi estornado.");

  const { error } = await db.from("ledger_entries").insert({
    driver_id: entry.driver_id,
    entry_type: "adjustment_credit",
    amount_cents: entry.amount_cents,
    description: `Estorno da Nota de Pagamento: ${entry.description}`,
    effective_at: new Date().toISOString(),
    source_mode: mode,
    created_by: actorId,
    correction_of: entry.id,
  });
  if (error) throw new Error(`Não foi possível registrar o estorno: ${error.message}`);
}
