export type AccountRole = "driver" | "chef";

export function normalizeLoginName(name: string): string {
  return name.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("pt-BR");
}

export async function loginEmailForName(name: string, role: AccountRole = "driver"): Promise<string> {
  const key = normalizeLoginName(name);
  const bytes = new TextEncoder().encode(key);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const suffix = Array.from(new Uint8Array(digest).slice(0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const prefix = role === "chef" ? "chef" : "driver";
  return `${prefix}-${suffix}@auth.rota-certa.invalid`;
}
