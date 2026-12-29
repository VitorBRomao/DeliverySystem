import { useState } from "react";
import type { FormEvent } from "react";
import { ArrowLeft, Bike, Eye, EyeOff, KeyRound, ShieldCheck, Store, UserRound } from "lucide-react";
import type { DriverProfile } from "../lib/domain";
import { loginEmailForName } from "../lib/identity";
import type { AccountRole } from "../lib/identity";
import { requireSupabase } from "../lib/supabase";

export const CHEF_REGISTRATION_CODE = "HamburgueriaBugado2025";

interface AuthGateProps {
  mode?: AccountRole;
  onHome: () => void;
  onAuthenticated: (profile: DriverProfile) => void;
}

export function AuthGate({ mode = "driver", onHome, onAuthenticated }: AuthGateProps) {
  const [registering, setRegistering] = useState(false);
  const [name, setName] = useState("");
  const [pin, setPin] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [showPin, setShowPin] = useState(false);
  const [showCode, setShowCode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const isChef = mode === "chef";
  const profileTable = isChef ? "chef_profiles" : "driver_profiles";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const db = requireSupabase();
      if (registering) {
        if (isChef && inviteCode.trim() !== CHEF_REGISTRATION_CODE) {
          throw new Error("Código de cadastro inválido.");
        }
        const { error: registerError } = await db.functions.invoke("register-driver", {
          body: isChef
            ? { name: name.trim(), pin, role: "chef", code: inviteCode.trim() }
            : { name: name.trim(), pin, role: "driver" },
        });
        if (registerError) throw new Error(await readFunctionError(registerError));
      }

      const email = await loginEmailForName(name, mode);
      const { data, error: loginError } = await db.auth.signInWithPassword({ email, password: pin });
      if (loginError || !data.user) {
        throw new Error(
          registering
            ? "Cadastro criado, mas não foi possível entrar. Verifique o PIN e tente novamente."
            : "Nome ou PIN incorreto.",
        );
      }

      const { data: profile, error: profileError } = await db
        .from(profileTable)
        .select("id, display_name, created_at")
        .eq("id", data.user.id)
        .maybeSingle();
      if (profileError) {
        throw new Error(isChef ? "Não foi possível carregar o perfil da gestão." : "Não foi possível carregar o perfil do entregador.");
      }
      if (!profile) {
        throw new Error(isChef ? "Seu acesso não possui um perfil de chefe." : "Seu acesso não possui um perfil de entregador.");
      }
      onAuthenticated(profile as DriverProfile);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Ocorreu um erro inesperado. Tente novamente.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth-page">
      <header className="subpage-header">
        <button className="back-link" onClick={onHome}><ArrowLeft size={17} /> Início</button>
        <a className="brand" href={window.location.pathname}>
          <span className="brand-mark"><Bike size={20} /></span>
          <span><strong>rota certa</strong><small>entregas em movimento</small></span>
        </a>
        <span className="header-spacer" />
      </header>
      <section className="auth-layout">
        <div className="auth-aside">
          <span className="eyebrow">{isChef ? "PAINEL DA GESTÃO" : "SEU ESPAÇO DE TRABALHO"}</span>
          {isChef ? (
            <>
              <h1>Gestão clara.<br /><em>Equipe alinhada.</em></h1>
              <p>Acompanhe entregadores, históricos, comprovantes e fechamentos com acesso protegido.</p>
              <div className="auth-aside-badge"><span className="live-dot" /> MODO CHEFE AUTENTICADO</div>
            </>
          ) : (
            <>
              <h1>Uma rota de cada vez.<br /><em>Tudo no controle.</em></h1>
              <p>Acesse seus pedidos, turnos e lançamentos em um só lugar.</p>
              <div className="auth-aside-badge"><span className="live-dot" /> SEUS REGISTROS, SEMPRE À MÃO</div>
            </>
          )}
        </div>
        <div className="auth-card">
          <span className="auth-icon">{isChef ? <Store size={21} /> : <UserRound size={21} />}</span>
          <span className="eyebrow">{registering ? "COMECE POR AQUI" : "BEM-VINDO DE VOLTA"}</span>
          <h2>
            {registering
              ? isChef ? "Criar acesso de chefe" : "Criar meu acesso"
              : isChef ? "Entrar no modo chefe" : "Entrar no meu espaço"}
          </h2>
          <p className="muted">
            {registering
              ? isChef
                ? "Informe seu nome, um PIN e o código de acesso da gestão."
                : "Você só precisa escolher seu nome e um PIN."
              : "Informe o nome cadastrado e seu PIN."}
          </p>
          <form onSubmit={submit} className="form-stack">
            <label>{isChef ? "Nome do chefe" : "Nome do entregador"}
              <span className="input-wrap">
                <UserRound size={16} />
                <input
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  autoComplete="username"
                  minLength={2}
                  maxLength={80}
                  required
                  placeholder={isChef ? "Como você gerencia a equipe?" : "Como devemos chamar você?"}
                />
              </span>
            </label>
            <label>PIN de acesso
              <span className="input-wrap">
                <KeyRound size={16} />
                <input
                  value={pin}
                  onChange={(event) => setPin(event.target.value)}
                  type={showPin ? "text" : "password"}
                  inputMode="numeric"
                  autoComplete={registering ? "new-password" : "current-password"}
                  pattern="[0-9]{6,12}"
                  minLength={6}
                  maxLength={12}
                  required
                  placeholder="6 a 12 números"
                />
                <button
                  type="button"
                  className="visibility-button"
                  aria-label={showPin ? "Ocultar PIN" : "Mostrar PIN"}
                  onClick={() => setShowPin(!showPin)}
                >
                  {showPin ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </span>
            </label>
            {registering && isChef && (
              <label>Código de acesso da gestão
                <span className="input-wrap">
                  <ShieldCheck size={16} />
                  <input
                    value={inviteCode}
                    onChange={(event) => setInviteCode(event.target.value)}
                    type={showCode ? "text" : "password"}
                    autoComplete="off"
                    required
                    placeholder="Código fixo de autorização"
                  />
                  <button
                    type="button"
                    className="visibility-button"
                    aria-label={showCode ? "Ocultar código" : "Mostrar código"}
                    onClick={() => setShowCode(!showCode)}
                  >
                    {showCode ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </span>
              </label>
            )}
            {registering && (
              <small className="field-hint">
                Use de 6 a 12 números. Guarde seu PIN: não há e-mail para recuperação automática.
              </small>
            )}
            {error && <div role="alert" className="form-error">{error}</div>}
            <button className="primary-button full-button" type="submit" disabled={busy}>
              {busy ? "Aguarde..." : registering ? "Criar acesso" : "Entrar"} <span>→</span>
            </button>
          </form>
          <div className="auth-switch">
            {registering ? "Já tem acesso?" : "Primeira vez por aqui?"}{" "}
            <button
              type="button"
              onClick={() => {
                setRegistering(!registering);
                setError("");
              }}
            >
              {registering ? "Entrar" : "Registrar"}
            </button>
          </div>
        </div>
      </section>
    </main>
  );
}

async function readFunctionError(error: { context?: unknown; message: string }): Promise<string> {
  if (error.context instanceof Response) {
    try {
      const body: unknown = await error.context.json();
      if (typeof body === "object" && body !== null && "error" in body && typeof body.error === "string") {
        return body.error;
      }
    } catch {
      return error.message;
    }
  }
  return error.message;
}
