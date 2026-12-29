import { ArrowUpRight, Bike, ClipboardList, ShieldAlert, Store } from "lucide-react";
import { ChefWorkspace } from "./components/ChefWorkspace";
import { DriverWorkspace } from "./components/DriverWorkspace";
import { supabaseConfigured } from "./lib/supabase";

type Mode = "driver" | "chef" | null;

function modeFromUrl(): Mode {
  const value = new URLSearchParams(window.location.search).get("modo");
  return value === "entregador" ? "driver" : value === "chefe" ? "chef" : null;
}

function modeHref(mode: Exclude<Mode, null>): string {
  const url = new URL(window.location.href);
  url.searchParams.set("modo", mode === "driver" ? "entregador" : "chefe");
  return `${url.pathname}${url.search}`;
}

function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <a className={`brand${compact ? " brand-compact" : ""}`} href={window.location.pathname}>
      <span className="brand-mark"><Bike size={20} strokeWidth={2.5} /></span>
      <span><strong>rota certa</strong><small>entregas em movimento</small></span>
    </a>
  );
}

function SetupNotice() {
  return (
    <main className="setup-page">
      <Brand />
      <section className="setup-card">
        <span className="eyebrow">CONFIGURAÇÃO NECESSÁRIA</span>
        <h1>Conecte o Supabase para começar</h1>
        <p>O projeto precisa das credenciais do seu backend para salvar entregas, turnos e pagamentos com segurança operacional.</p>
        <ol>
          <li>Crie um projeto Supabase e aplique o arquivo de migração em <code>supabase/migrations</code>.</li>
          <li>Configure as variáveis <code>VITE_SUPABASE_URL</code> e <code>VITE_SUPABASE_PUBLISHABLE_KEY</code> a partir de <code>.env.example</code>.</li>
          <li>Implante a função <code>register-driver</code> e configure a chave de serviço apenas no ambiente da função.</li>
        </ol>
        <div className="notice warning-notice"><ShieldAlert size={18} /> O modo Chefe é público por decisão do produto. Seus dados e imagens poderão ser acessados por quem encontrar o link.</div>
      </section>
    </main>
  );
}

function Home() {
  return (
    <main className="home-page">
      <div className="home-top"><Brand /><span className="location-pill"><span className="live-dot" /> ARRAIAL DO CABO, RJ</span></div>
      <section className="home-hero">
        <div className="hero-copy">
          <span className="eyebrow"><span className="live-dot" /> SUA OPERAÇÃO, NO RITMO CERTO</span>
          <h1>Cada entrega<br />conta. <em>Cada rota,</em><br /><em>também.</em></h1>
          <p>Um lugar simples para acompanhar pedidos, turnos e pagamentos — do primeiro endereço ao fechamento do dia.</p>
        </div>
        <div className="hero-art" aria-hidden="true">
          <div className="orbit orbit-one" /><div className="orbit orbit-two" />
          <div className="art-card"><span className="art-route">ROTA DE HOJE <ArrowUpRight size={15} /></span><div className="route-line"><span /><span /><span /></div><div className="art-destination"><b>Arraial do Cabo</b><small>Entregas em movimento</small></div><div className="art-stamp"><Bike size={27} /></div></div>
          <div className="floating-chip chip-top"><span>↗</span> rota organizada</div>
          <div className="floating-chip chip-bottom"><span>R$</span> saldo acompanhado</div>
        </div>
      </section>
      <section className="mode-section">
        <div className="section-heading"><span className="eyebrow">ESCOLHA SEU ACESSO</span><p>Continue no espaço certo para você.</p></div>
        <div className="mode-grid">
          <a className="mode-card driver-card" href={modeHref("driver")}>
            <span className="mode-icon"><Bike size={22} /></span><span className="mode-label">01 / OPERAÇÃO</span><h2>Modo entregador</h2><p>Registre pedidos, acompanhe turnos e veja seu saldo.</p><span className="mode-action">Entrar no meu espaço <ArrowUpRight size={17} /></span>
          </a>
          <a className="mode-card chef-card" href={modeHref("chef")}>
            <span className="mode-icon"><Store size={22} /></span><span className="mode-label">02 / GESTÃO</span><h2>Modo chefe</h2><p>Consulte entregadores, histórico e pagamentos.</p><span className="mode-action">Abrir painel da gestão <ArrowUpRight size={17} /></span>
          </a>
        </div>
        <div className="home-foot"><span><ClipboardList size={15} /> CONTROLE CLARO, DO PEDIDO AO PAGAMENTO</span><span>FEITO PARA A ROTA REAL <span className="sun-mark">✳</span></span></div>
      </section>
    </main>
  );
}

export default function App() {
  const mode = modeFromUrl();
  if (!supabaseConfigured) return <SetupNotice />;
  if (mode === "driver") return <DriverWorkspace onHome={() => { window.location.href = window.location.pathname; }} />;
  if (mode === "chef") return <ChefWorkspace onHome={() => { window.location.href = window.location.pathname; }} />;
  return <Home />;
}

export { Brand };
