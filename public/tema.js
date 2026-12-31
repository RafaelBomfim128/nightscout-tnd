// Tema: começa escuro; a pessoa pode trocar para claro ou acompanhar o aparelho. Roda antes de desenhar a página, para ela não piscar.
(() => {
  const CHAVE = 'nuvem-tema', aparelho = matchMedia('(prefers-color-scheme: dark)');
  const valido = (v) => (['escuro', 'claro', 'auto'].includes(v) ? v : 'escuro');
  let escolha = 'escuro'; try { escolha = valido(localStorage.getItem(CHAVE)); } catch { /* navegador sem memória */ }
  const tema = window.tema = {
    get escolha() { return escolha; }, // "auto" acompanha o celular ou o computador
    get escuro() { return escolha === 'auto' ? aparelho.matches : escolha === 'escuro'; },
    mudar(v) { escolha = valido(v); try { localStorage.setItem(CHAVE, escolha); } catch { /* vale só até fechar */ } aplicar(); },
  };
  function aplicar() {
    document.documentElement.dataset.tema = tema.escuro ? 'escuro' : 'claro';
    document.querySelector('meta[name=theme-color]').content = tema.escuro ? '#152033' : '#ffffff';
    dispatchEvent(new Event('tema'));
  }
  aparelho.addEventListener('change', aplicar);
  addEventListener('storage', (e) => { if (e.key === CHAVE) { escolha = valido(e.newValue); aplicar(); } });
  aplicar();
})();
