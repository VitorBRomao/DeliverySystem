import { createClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL?.trim();
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim();

export const supabaseConfigured = Boolean(url && anonKey);
export const supabase = supabaseConfigured
  ? createClient(url!, anonKey!, {
      auth: {
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: true,
      },
    })
  : null;
export const publicSupabase = supabaseConfigured
  ? createClient(url!, anonKey!, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
        detectSessionInUrl: false,
      },
    })
  : null;

export function requireSupabase() {
  if (!supabase) {
    throw new Error("Configure VITE_SUPABASE_URL e VITE_SUPABASE_ANON_KEY para conectar o sistema ao Supabase.");
  }
  return supabase;
}

export function requirePublicSupabase() {
  if (!publicSupabase) {
    throw new Error("Configure as credenciais do Supabase para consultar os dados públicos.");
  }
  return publicSupabase;
}

export function publicReceiptUrl(path: string): string {
  return requirePublicSupabase().storage.from("payment-proofs").getPublicUrl(path).data.publicUrl;
}
