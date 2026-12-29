import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CHEF_REGISTRATION_CODE = "HamburgueriaBugado2025";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function normalizeLoginName(name: string): string {
  return name.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("pt-BR");
}

function getServiceRoleKey(): string | undefined {
  const secretKeysJson = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (secretKeysJson) {
    const secretKeys: unknown = JSON.parse(secretKeysJson);
    if (
      typeof secretKeys === "object" &&
      secretKeys !== null &&
      "default" in secretKeys &&
      typeof secretKeys.default === "string"
    ) {
      return secretKeys.default;
    }
  }
  return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
}

async function loginEmailForName(name: string, role: "driver" | "chef"): Promise<string> {
  const input = new TextEncoder().encode(normalizeLoginName(name));
  const digest = await crypto.subtle.digest("SHA-256", input);
  const suffix = Array.from(new Uint8Array(digest).slice(0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const prefix = role === "chef" ? "chef" : "driver";
  return `${prefix}-${suffix}@auth.rota-certa.invalid`;
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return jsonResponse({ error: "Método não permitido." }, 405);

  let payload: { name?: unknown; pin?: unknown; role?: unknown; code?: unknown };
  try {
    payload = await request.json();
  } catch {
    return jsonResponse({ error: "Envie um cadastro válido." }, 400);
  }

  const role: "driver" | "chef" = payload.role === "chef" ? "chef" : "driver";
  if (payload.role !== undefined && payload.role !== "driver" && payload.role !== "chef") {
    return jsonResponse({ error: "Tipo de cadastro inválido." }, 400);
  }

  const name = typeof payload.name === "string" ? payload.name.trim().replace(/\s+/g, " ") : "";
  const pin = typeof payload.pin === "string" ? payload.pin : "";
  const code = typeof payload.code === "string" ? payload.code.trim() : "";

  if (role === "chef" && code !== CHEF_REGISTRATION_CODE) {
    return jsonResponse({ error: "Código de cadastro inválido." }, 403);
  }
  if (name.length < 2 || name.length > 80) {
    return jsonResponse({ error: "O nome deve ter entre 2 e 80 caracteres." }, 400);
  }
  if (!/^\d{6,12}$/.test(pin)) {
    return jsonResponse({ error: "O PIN deve conter de 6 a 12 números." }, 400);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = getServiceRoleKey();
  if (!supabaseUrl || !serviceRoleKey) {
    console.error("Supabase registration secrets are missing.");
    return jsonResponse({ error: "O cadastro ainda não está configurado no servidor." }, 500);
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const clientIp = request.headers.get("cf-connecting-ip") ?? request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  const ipDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(clientIp));
  const ipHash = Array.from(new Uint8Array(ipDigest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const { data: allowed, error: limitError } = await admin.rpc("consume_driver_registration_limit", { p_ip_hash: ipHash });
  if (limitError) {
    console.error("Could not enforce registration rate limit.", limitError.message);
    return jsonResponse({ error: "Não foi possível verificar o limite de cadastro." }, 500);
  }
  if (allowed !== true) return jsonResponse({ error: "Limite de cadastros atingido. Tente novamente mais tarde." }, 429);

  const profileTable = role === "chef" ? "chef_profiles" : "driver_profiles";
  const loginKey = normalizeLoginName(name);
  const { data: existing, error: lookupError } = await admin
    .from(profileTable)
    .select("id")
    .eq("login_key", loginKey)
    .maybeSingle();
  if (lookupError) {
    console.error(`Could not check ${role} name.`, lookupError.message);
    return jsonResponse({ error: "Não foi possível verificar o nome agora." }, 500);
  }
  if (existing) return jsonResponse({ error: "Este nome já está cadastrado. Escolha outro nome." }, 409);

  const email = await loginEmailForName(name, role);
  const { data: userResult, error: createError } = await admin.auth.admin.createUser({
    email,
    password: pin,
    email_confirm: true,
    user_metadata: { display_name: name, role },
  });
  if (createError || !userResult.user) {
    console.error(`Could not create ${role} auth user.`, createError?.message);
    return jsonResponse({ error: "Não foi possível criar o acesso. Tente novamente ou use outro nome." }, 400);
  }

  const { error: profileError } = await admin.from(profileTable).insert({
    id: userResult.user.id,
    display_name: name,
    login_key: loginKey,
  });
  if (profileError) {
    const { error: deleteError } = await admin.auth.admin.deleteUser(userResult.user.id);
    if (deleteError) console.error("Could not roll back user after profile failure.", deleteError.message);
    console.error(`Could not create ${role} profile.`, profileError.message);
    return jsonResponse({ error: "Não foi possível salvar o perfil." }, 500);
  }

  return jsonResponse({ message: "Cadastro criado. Entre com seu nome e PIN." }, 201);
});
