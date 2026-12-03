// Ragnalizer — coletor passivo de DOM para colar no Console do DevTools.
// Só LÊ a página: não clica, não altera nada, não lê cookies/storage, não toca na rede.
// Ao final (ou ao chamar rgStop()), baixa um .txt com o que apareceu nas janelas e tooltips.
(() => {
  const SECONDS = 240;        // tempo de coleta em segundos (4 min)
  const PROGRESS_EVERY = 10;  // intervalo do log de progresso em segundos
  const MAX_TEXT = 1200;      // caracteres de texto por registro
  const MAX_HTML = 2500;      // caracteres de HTML por registro (só tooltips e janelas novas)
  const MAX_RECORDS = 30000;

  // Só grava o que estiver DENTRO destes elementos (tooltips, fichas, janelas do jogo).
  const KEEP = '.tt-pop, .modal, .ro-window';
  // Mesmo dentro de KEEP, descarta estes (números de dano, timers, chat).
  const IGNORE = '.floater, .w3d-overlay, .pbuff-bar, .hud-skill-timer, .hud-pots, [class*="chat"]';
  const TEXT_CHANGES = true;  // false = ignora mudanças de texto, grava só elementos novos

  if (window.rgStop) { console.warn('[ragnalizer] já está rodando. Use rgStop() antes.'); return; }

  const t0 = Date.now();
  const seen = new Set();
  const out = [];
  const stats = { tooltips: 0, janelas: 0, textos: 0, descartados: 0, duplicados: 0 };
  let bytes = 0;
  const ts = () => ((Date.now() - t0) / 1000).toFixed(1) + 's';
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const push = (s) => { out.push(s); bytes += s.length; };

  const NOISE_SEG = /^(div#root|div\.game-root|div|div\.overlay|div\.panel-backdrop|div\.ficha-miolo)$/;
  const path = (el) => {
    const parts = [];
    for (let n = el; n && n.nodeType === 1 && n !== document.body; n = n.parentElement) {
      let p = n.tagName.toLowerCase();
      if (n.id) p += '#' + n.id;
      const cls = [...n.classList].slice(0, 3).join('.');
      if (cls) p += '.' + cls;
      parts.unshift(p);
    }
    return parts.filter((p) => !NOISE_SEG.test(p)).slice(-6).join(' > ');
  };

  const attrs = (el) => [...el.attributes]
    .filter((a) => a.name.startsWith('data-') || ['role', 'aria-label', 'title', 'alt'].includes(a.name))
    .map((a) => `${a.name}="${a.value.slice(0, 80)}"`).join(' ');

  // HTML sem campos de formulário e sem atributos style (posição/cor não interessam).
  const safeHtml = (el) => {
    const node = el.cloneNode(true);
    node.querySelectorAll('input,textarea,[contenteditable="true"]').forEach((n) => n.remove());
    node.removeAttribute('style');
    node.querySelectorAll('[style]').forEach((n) => n.removeAttribute('style'));
    return node.outerHTML.replace(/\s+/g, ' ').slice(0, MAX_HTML);
  };

  // Último elemento "interessante" sob o mouse: vira a origem da próxima tooltip.
  let hovered = null;
  const onHover = (e) => { if (e.target instanceof Element) hovered = e.target; };
  const origin = () => {
    if (!hovered || !hovered.isConnected) return '?';
    const el = hovered.closest('[data-tutorial],button,[class*="slot"],[class*="item"],[class*="skill"]') || hovered;
    const img = el.querySelector?.('img') || el.closest('img');
    const extra = [attrs(el), img ? `img="${(img.getAttribute('src') || '').slice(0, 100)}"` : '', clean(el.innerText).slice(0, 60)]
      .filter(Boolean).join(' · ');
    return `${path(el)}${extra ? ' · ' + extra : ''}`;
  };

  const record = (kind, el) => {
    if (!el || el.nodeType !== 1) return;
    if (!el.closest(KEEP) || el.closest(IGNORE) || el.closest('script,style,input,textarea')) { stats.descartados++; return; }
    const tip = el.closest('.tt-pop');
    if (tip) { el = tip; kind = 'tooltip'; }
    const text = clean(el.innerText).slice(0, MAX_TEXT);
    if (text.length < 2) { stats.descartados++; return; }
    const p = path(el);
    const key = kind === 'tooltip' ? 'tt|' + text : kind + '|' + p + '|' + text;
    if (seen.has(key)) { stats.duplicados++; return; }
    seen.add(key);

    if (kind === 'tooltip') {
      stats.tooltips++;
      push(`### [${ts()}] TOOLTIP\nORIGEM: ${origin()}\nTEXT: ${text}\nHTML: ${safeHtml(el)}\n`);
    } else if (kind === 'novo') {
      stats.janelas++;
      const a = attrs(el);
      push(`### [${ts()}] novo | ${p}${a ? ' | ' + a : ''}\nTEXT: ${text}\nHTML: ${safeHtml(el)}\n`);
    } else {
      stats.textos++;
      push(`### [${ts()}] texto | ${p}\nTEXT: ${text}\n`);
    }
    if (out.length >= MAX_RECORDS) finish('limite de registros');
  };

  const observer = new MutationObserver((muts) => {
    let n = 0;
    for (const m of muts) {
      if (n++ > 300) break; // proteção de desempenho por lote
      if (m.type === 'characterData') { if (TEXT_CHANGES) record('texto', m.target.parentElement); }
      else m.addedNodes.forEach((node) => record('novo', node.nodeType === 3 ? node.parentElement : node));
    }
  });

  push(`### [0.0s] inicial\nURL: ${location.origin + location.pathname}\nTITLE: ${document.title}\n`);
  // Janelas que já estavam abertas quando o script começou.
  document.querySelectorAll('.modal, .ro-window').forEach((el) => record('novo', el));

  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  document.addEventListener('mouseover', onHover, { passive: true, capture: true });

  const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  let lastCount = 0;
  const showProgress = () => {
    const elapsed = (Date.now() - t0) / 1000;
    const pct = Math.min(100, (elapsed / SECONDS) * 100);
    const filled = Math.round(pct / 5);
    const bar = '█'.repeat(filled) + '░'.repeat(20 - filled);
    const total = stats.tooltips + stats.janelas + stats.textos;
    const novos = total - lastCount;
    lastCount = total;
    const left = SECONDS - elapsed;
    const color = left <= 30 ? '#e67e22' : '#2ecc71';
    console.log(
      `%c[ragnalizer]%c ${bar} ${pct.toFixed(0).padStart(3)}%  ${fmt(elapsed)} / ${fmt(SECONDS)}  (faltam ${fmt(Math.max(0, left))})\n` +
      `   tooltips: ${stats.tooltips}  ·  janelas: ${stats.janelas}  ·  textos: ${stats.textos}  (+${novos})  ·  ~${(bytes / 1024).toFixed(0)} KB\n` +
      `   descartados: ${stats.descartados}  ·  duplicados: ${stats.duplicados}` +
      (left <= 30 ? '\n   ⚠ menos de 30s — termine o que está vendo' : '') +
      (novos === 0 ? '\n   (nada novo — abra outra janela ou passe o mouse em itens/skills)' : ''),
      `color:#fff;background:${color};padding:1px 4px;border-radius:3px;font-weight:bold`, 'color:inherit'
    );
  };
  const progress = setInterval(showProgress, PROGRESS_EVERY * 1000);
  const timer = setTimeout(() => finish('tempo esgotado'), SECONDS * 1000);

  function finish(reason = 'rgStop()') {
    if (!window.rgStop) return;
    observer.disconnect();
    document.removeEventListener('mouseover', onHover, { capture: true });
    clearInterval(progress);
    clearTimeout(timer);
    delete window.rgStop;
    delete window.rgStatus;
    const header = `RAGNALIZER CAPTURA v2\nfim: ${reason}\ninicio: ${new Date(t0).toISOString()}\nduracao: ${ts()}\nstats: ${JSON.stringify(stats)}\nkeep: ${KEEP}\nignore: ${IGNORE}\n\n`;
    const blob = new Blob([header + out.join('\n')], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `ragnaidle-captura-${new Date().toISOString().replace(/[:.]/g, '-')}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    console.log(`%c[ragnalizer]%c finalizado (${reason}). Arquivo baixado (~${(bytes / 1024).toFixed(0)} KB).`,
      'color:#fff;background:#3498db;padding:1px 4px;border-radius:3px;font-weight:bold', 'color:inherit', stats);
  }

  window.rgStop = () => finish('rgStop()');
  window.rgStatus = showProgress;
  console.log(
    `%c[ragnalizer]%c coletando por ${fmt(SECONDS)} min — progresso a cada ${PROGRESS_EVERY}s.\n` +
    '   Grava só tooltips e janelas (ficha, inventário…). Dano, timers e chat são descartados.\n' +
    '   rgStatus() mostra o progresso agora · rgStop() encerra e baixa o arquivo antes do tempo.',
    'color:#fff;background:#3498db;padding:1px 4px;border-radius:3px;font-weight:bold', 'color:inherit'
  );
})();
