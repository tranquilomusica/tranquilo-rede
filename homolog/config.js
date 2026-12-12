// Configuração do banco de contas (Supabase). As duas chaves abaixo são públicas por natureza:
// a chave publicável só faz o que as políticas de supabase/schema.sql permitem.
// Enquanto o schema não tiver sido rodado no Supabase, o site segue em modo demonstração.
window.TQ_CONFIG = {
  supabaseUrl: "https://edespqdbxhthzcmygake.supabase.co",
  ambiente: "homolog",
  supabaseAnonKey: "sb_publishable_vypppvTtkVcdyJNet15Mbw_1iN_q8yU",
};
// Faixa "HOMOLOG" (pedido da Marina, 30/11/2026): o site de teste não pode ser confundido com a produção.
(function () {
  const pôr = () => { if (document.getElementById("tq-faixa-homolog")) return; const f = document.createElement("div"); f.id = "tq-faixa-homolog";
    f.textContent = "HOMOLOG · teste"; f.title = "Ambiente de teste (banco de homolog). Não é a produção.";
    f.style.cssText = "position:fixed;left:50%;top:calc(3px + env(safe-area-inset-top));transform:translateX(-50%);z-index:2147483000;background:#f9b436;color:#000201;font:700 10px/1.2 system-ui,sans-serif;letter-spacing:.08em;padding:3px 10px;border-radius:999px;pointer-events:none;box-shadow:0 2px 10px rgba(0,0,0,.4);white-space:nowrap";
    document.body.appendChild(f); };
  if (document.body) pôr(); else document.addEventListener("DOMContentLoaded", pôr);
})();
