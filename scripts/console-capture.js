// Ragnalizer — coletor passivo para colar no Console do DevTools (saída JSON estruturada).
// Só LÊ a página: não clica, não altera nada, não lê cookies/storage, não toca na rede.
// Gera um único .json: conta, heróis (ficha completa por aba), catálogo de itens e tooltips.
// Para mapear seletores/HTML use console-capture-debug.js.
(function () {
  const COLLECTOR_VERSION = '2.0.0';
  const SCHEMA = 'ragnalizer.capture/2';

  // ───────────────────────── parsers puros (testáveis em Node) ─────────────────────────
  const RG = (() => {
    const NOISE = new Set(['▲', '▼', '✕', '◀', '▶', '+1', '+5', '+10', '+25', 'Máx', 'Cancelar', 'Aplicar', 'Fechar ✕', '⇅', '!', 'Gerenciar •', '+']);
    const HINT = [/^Clique /, /^clique /, /^role a rodinha/, /^Aprenda primeiro/, /^Botão \+/, /^Passe o mouse/,
      /^Slots .* cheios/, /^no máximo$/, /^contra alvo neutro/, /^Desequipe /];
    const SKILL_KINDS = new Set(['Ataque', 'Buff', 'Passiva', 'Cura', 'Suporte', 'Debuff', 'Invocação', 'Defesa']);
    const SLOTS = new Set(['Topo da Cabeça', 'Meio da Cabeça', 'Base da Cabeça', 'Mão Direita', 'Mão Esquerda', 'Armadura', 'Capa', 'Calçado', 'Acessório']);
    const ATTRS = ['STR', 'AGI', 'VIT', 'INT', 'DEX', 'LUK'];
    const SKILL_TAGS = new Set(['Spammer', 'AoE', 'Nuker', 'Coringa', 'Proc', 'DoT', 'Utilidade']);
    const TAB_ORDER = ['attributes', 'power', 'skills', 'equipment', 'evolution', 'visual'];
    const INVENTORY_TABS = ['Equipamento', 'Consumíveis', 'Cartas', 'Gemas', 'Pets', 'Visuais', 'Materiais'];
    // campos de cada aba (para mesclar sessões aba a aba, pela captura mais recente)
    const TAB_FIELDS = {
      attributes: ['attributes', 'combatStats'],
      power: ['powerBreakdown', 'pieceWeights', 'nextPointsGainPer10'],
      skills: ['loadout', 'archetypes', 'skills'],
      equipment: ['equipment', 'equipableInBag', 'statsWithoutPartyBuffs'],
      evolution: ['phase', 'transcendent', 'classPath', 'baseLvMax', 'jobLvMax', 'loadoutSlots', 'nextStep'],
      visual: ['visuals', 'pet', 'mount', 'mountState'],
    };

    const isVal = (l) => /^[−\-+]?\d/.test(l || '');
    const isDelta = (l) => /^[−\-+]\s?[\d.,]+\s*(%|ms|mil|mi|k|K|M)?$/.test(l || '');
    // Números pt-BR: "12.666" → 12666 · "1,1 mi" → 1100000 · "230 mil" · "2398K" · "807k/s" · "1.6M" · "−7.038"
    const num = (s) => {
      if (s == null) return null;
      const m = String(s).trim().replace(/−/g, '-').match(/^([+-]?)\s?([\d.,]+)\s*(mil|mi|k|K|M)?/);
      if (!m) return null;
      let n = parseFloat(m[2].replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.'));
      if (isNaN(n)) return null;
      n *= { mi: 1e6, M: 1e6, mil: 1e3, k: 1e3, K: 1e3 }[m[3]] || 1;
      return Math.round((m[1] === '-' ? -n : n) * 1000) / 1000;
    };
    // abreviações (mil, mi, k, M) são arredondadas pelo jogo → valor aproximado
    const isApprox = (s) => /\d\s*(mil|mi|k|K|M)(?![a-zà-ú])/.test(String(s || ''));
    const qty = (s) => { const value = num(s); return value == null ? null : { value, raw: String(s).trim(), approx: isApprox(s) }; };

    const after = (L, label, k = 1) => { const i = L.indexOf(label); return i >= 0 ? L[i + k] : undefined; };
    const between = (L, start, end) => {
      const s = typeof start === 'function' ? L.findIndex(start) : L.indexOf(start);
      if (s < 0) return [];
      const rest = L.slice(s + 1);
      const e = typeof end === 'function' ? rest.findIndex(end) : rest.indexOf(end);
      return e < 0 ? rest : rest.slice(0, e);
    };
    const pairs = (L) => {
      const o = {};
      for (let i = 0; i < L.length - 1; i++) if (!isVal(L[i]) && isVal(L[i + 1]) && !NOISE.has(L[i])) { o[L[i]] = L[i + 1]; i++; }
      return o;
    };

    // "26%/ 95% + 0% Gema (até 5%)" → {v:26, cap:95, gem:0, gemCap:5} · "946" → 946
    const stat = (s) => {
      const m = s.replace(/−/g, '-').match(/^([+-]?[\d.,]+\s*(?:mil|mi)?)\s*(?:%|ms)?\s*(?:\/\s*([\d.,]+)\s*(?:%|ms)?)?(?:\s*\+\s*([\d.,]+)%\s*Gema\s*\(até\s*([\d.,]+)%\))?/);
      if (!m) return s;
      const v = num(m[1]);
      if (m[2] == null) return v;
      const o = { v, cap: num(m[2]) };
      if (m[3] != null) { o.gem = num(m[3]); o.gemCap = num(m[4]); }
      return o;
    };
    // Pares rótulo → valor. Títulos de seção (ATAQUE, DEFESA…) são as linhas SEM valor logo abaixo:
    // "MATK"/"MDEF" também são maiúsculas, mas vêm seguidas de número, então são estatísticas.
    // `deltas` (opcional) recebe a coluna "Variação" da prévia de equipamento.
    const statBlock = (L, deltas) => {
      const o = {};
      let last = null;
      for (let i = 0; i < L.length; i++) {
        const l = L[i];
        if (NOISE.has(l)) continue;
        if (/^sem efeito/.test(l) && last) { o[last + ' (nota)'] = l; continue; }
        if (!isVal(l) && isVal(L[i + 1])) {
          o[l] = stat(L[i + 1]);
          last = l;
          i++;
          if (isDelta(L[i + 1]) && !isVal(L[i + 2])) {
            if (deltas) deltas[l] = num(L[i + 1]);
            i++;
          }
        }
      }
      return o;
    };

    // ── ficha do herói ──
    const heroHeader = (L) => {
      const h = { name: L[0], class: L[1] };
      for (const l of L.slice(0, 8)) {
        let m;
        if ((m = l.match(/Base Lv (\d+)/))) h.baseLv = +m[1];
        if ((m = l.match(/Job Lv (\d+)/))) h.jobLv = +m[1];
      }
      const idx = L.slice(0, 20).find((l) => /^\d+\/\d+$/.test(l));
      if (idx) h.rosterPos = idx;
      const approx = {};
      const metric = (key, raw) => { const q = qty(raw); h[key] = q ? q.value : null; if (q && q.approx) approx[key] = q.raw; };
      metric('bestHit', after(L, 'Recorde de golpe:'));
      const pl = L.find((l) => /^PODER (PVE|PVP)$/.test(l));
      if (pl) { h.mode = pl.slice(6); metric('power', after(L, pl)); }
      metric('offenseDps', after(L, 'Ofensa (dano/s)'));
      metric('defenseEhp', after(L, 'Defesa (HP efetivo)'));
      metric('groupPower', after(L, 'Poder com o grupo'));
      h.freeAttrPoints = num(after(L, 'Atributos'));
      h.freeSkillPoints = num(after(L, 'Habilidades'));
      h.approx = approx; // texto original dos valores abreviados (precisão aproximada)
      return h;
    };
    const heroBody = (L) => { const i = L.indexOf('Evolução'); return i >= 0 ? L.slice(i + 1) : L; };
    const tabType = (B) => {
      if (B.includes('Distribuir atributos')) return 'attributes';
      if (B.includes('De onde vem o Poder')) return 'power';
      if (B.includes('Loadout de combate')) return 'skills';
      if (B.includes('Caminho da classe')) return 'evolution';
      if (B[0] === 'Equipamento' && B.some((l) => /slots equipados$/.test(l))) return 'equipment';
      if (B[0] === 'Visual') return 'visual';
      return 'unknown';
    };

    const parseAttributes = (B) => {
      const attributes = {};
      for (let i = 0; i < B.length; i++) {
        if (!ATTRS.includes(B[i])) continue;
        const m = (B[i + 1] || '').match(/^(\d+)\/(\d+)$/);
        if (!m) continue;
        const a = { base: +m[1], max: +m[2], equip: 0, total: +m[1] };
        for (let j = i + 2; j < Math.min(i + 7, B.length); j++) {
          const l = B[j];
          let k;
          if ((k = l.match(/^\+(\d+) equip\.$/))) a.equip = +k[1];
          else if ((k = l.match(/^Total no combate: (\d+)/))) a.total = +k[1];
          else if ((k = l.match(/^\+1 \((\d+)\)$/))) { a.nextPointCost = +k[1]; break; }
          else if (l === 'MÁX') { a.maxed = true; break; }
        }
        attributes[B[i]] = a;
      }
      const s = B.indexOf('Ver origem');
      const e = B.indexOf('base', s);
      return {
        attributes,
        combatStats: s >= 0 ? statBlock(B.slice(s + 1, e > s ? e : undefined)) : {},
      };
    };

    const parsePower = (B) => {
      const breakdown = {};
      Object.entries(pairs(between(B, 'De onde vem o Poder', 'Peso de cada peça').slice(1))).forEach(([k, v]) => { breakdown[k] = num(v); });
      const pieceWeights = [];
      const W = between(B, 'Abrir Equipamento', (l) => l.startsWith('Os pesos'));
      for (let i = 0; i < W.length - 1; i++) {
        const m = W[i + 1].replace(/−/g, '-').match(/^(-?[\d.]+) \((\d+)%\)$/);
        if (m) { pieceWeights.push({ item: W[i], powerLoss: -num(m[1]), pct: +m[2] }); i++; }
      }
      const nextPointsGainPer10 = {};
      Object.entries(pairs(between(B, 'Ir para Atributos e números', (l) => l.startsWith('O custo por ponto')))).forEach(([k, v]) => { nextPointsGainPer10[k] = num(v); });
      return { powerBreakdown: breakdown, pieceWeights, nextPointsGainPer10 };
    };

    const parseSkills = (B) => {
      // loadout
      const loadout = { core: [], support: [], passive: [] };
      let sec = null;
      let cur = null;
      for (const l of between(B, 'Loadout de combate', (x) => x.startsWith('◆ Arquétipo'))) {
        if (/^ROTAÇÃO CORE/.test(l)) { sec = 'core'; continue; }
        if (/^SUPPORT \d/.test(l)) { sec = 'support'; continue; }
        if (/^PASSIVA \d/.test(l)) { sec = 'passive'; continue; }
        if (/^Na rotação/.test(l)) break;
        if (!sec || NOISE.has(l)) continue;
        let m;
        if (sec === 'core') {
          if ((m = l.match(/^(★1|#\d) · (\d+)%$/))) { cur = { pos: loadout.core.length + 1, weightPct: +m[2] }; loadout.core.push(cur); }
          else if (cur && !cur.skill) cur.skill = l;
          else if (cur && /\/s$/.test(l)) { cur.dps = num(l); if (isApprox(l)) cur.dpsRaw = l; }
        } else loadout[sec].push(l === 'vazio' ? null : l);
      }
      // arquétipos
      const A = between(B, (x) => x.startsWith('◆ Arquétipo'), (x) => x.startsWith('Aqui só aparecem') || x.startsWith('O arquétipo multiplica'));
      const archetypes = { current: null, options: [] };
      const sm = (A[0] || '').match(/^(.+?) ×([\d,]+)$/);
      archetypes.current = sm ? { name: sm[1], mult: num(sm[2]) } : (A[0] || null);
      let a = null;
      for (const l of A.slice(1)) {
        if (['●', '○', '·'].includes(l)) { a = { state: { '●': 'active', '○': 'valid', '·': 'locked' }[l], conditions: [] }; archetypes.options.push(a); continue; }
        if (/^Para destravar/.test(l)) { archetypes.unlockHint = l; continue; }
        if (!a) continue;
        let m;
        if (!a.name) a.name = l.replace(/(ATIVO|TRANCADO)$/, '');
        else if ((m = l.match(/^peças (\d+)%/))) a.piecesPct = +m[1];
        else if (l === 'SE ATIVO') a.ifActive = true;
        else if (/^×[\d,]+$/.test(l)) a.mult = num(l.slice(1));
        else if (/[✓✗]$/.test(l)) a.conditions.push({ text: l.replace(/\s*[✓✗]$/, ''), ok: l.endsWith('✓') });
      }
      // árvore
      const skills = [];
      let group = null, tier = null, pending = {};
      cur = null;
      for (const l of between(B, 'Árvore de habilidades', (x) => x.startsWith('Aprender e equipar'))) {
        if (['CORE', 'ENGINE', 'SPICE'].includes(l)) { group = l; continue; }
        if (!group || /^(CORE|ENGINE|SPICE) · /.test(l) || /equipadas$/.test(l) || l.length > 45) continue;
        let m;
        if (/^(\dª CLASSE|TRANSCLASSE)$/.test(l)) { tier = l; continue; }
        if (/^(#\d|★1)$/.test(l)) { pending.rotation = l; continue; }
        if (l === '✓') { pending.equipped = true; continue; }
        if ((m = l.match(/^(\d+)\/(\d+)$/)) && cur) { cur.level = +m[1]; cur.max = +m[2]; continue; }
        if (cur && cur.level !== undefined && (l === '★' || /^\+\d+$/.test(l))) { if (l !== '★') cur.nextLevelCost = +l.slice(1); cur = null; continue; }
        if (cur && SKILL_TAGS.has(l)) { cur.tag = l; continue; }
        if (cur && (m = l.match(/^(\d+(?:[.,]\d+)?)s$/))) { cur.cooldownS = num(m[1]); continue; }
        if (cur && (m = l.match(/^(\d+) SP$/))) { cur.sp = +m[1]; continue; }
        cur = { name: l, group, tier, ...pending };
        pending = {};
        skills.push(cur);
      }
      return { loadout, archetypes, skills };
    };

    const parseEvolution = (B) => {
      const phase = (B.find((l) => l.startsWith('Fase: ')) || '').slice(6) || null;
      const path = between(B, (l) => l.startsWith('Fase: '), 'Nível de base');
      const lvMax = (label) => num((after(B, label, 2) || '').replace(/^de /, ''));
      return {
        phase,
        transcendent: path.includes('★ Transcendente'),
        classPath: path.filter((l) => !l.startsWith('★')).map((l) => l.replace(/^→ /, '')),
        baseLvMax: lvMax('Nível de base'),
        jobLvMax: lvMax('Nível de classe'),
        loadoutSlots: { core: num(B[B.indexOf('Core') - 1]), support: num(B[B.indexOf('Support') - 1]), passive: num(B[B.indexOf('Passiva') - 1]) },
        nextStep: after(B, 'O que falta para a próxima transição de classe') || null,
      };
    };

    const parseEquipment = (B) => {
      const equipment = [];
      const E = between(B, (l) => l.startsWith('O selo dourado'), 'Equipáveis');
      let acc = 0;
      for (let i = 0; i < E.length; i++) {
        if (!SLOTS.has(E[i])) continue;
        let slot = E[i];
        if (slot === 'Acessório') slot = `Acessório ${++acc}`;
        const item = E[i + 1];
        const w = /%$/.test(E[i + 2] || '') ? num(E[i + 2]) : null;
        equipment.push({ slot, item: item === 'vazio' || /^ocupada/.test(item) ? null : item, weightPct: w, ...(/^ocupada/.test(item) ? { note: item } : {}) });
      }
      const bagByRarity = {};
      Object.entries(pairs(between(B, 'Todas', (l) => /^×\d+$/.test(l) || l.startsWith('Mostrar mais')))).forEach(([k, v]) => { bagByRarity[k] = num(v); });
      const more = B.find((l) => l.startsWith('Mostrar mais'));
      const status = between(B, 'Variação', (l) => l.startsWith('◆ Arquétipo'));
      const deltas = {};
      const statsWithoutPartyBuffs = statBlock(status, deltas);
      return {
        equipment,
        equipableInBag: { byRarity: bagByRarity, remaining: more ? num(more.replace(/\D+/, '')) : null },
        statsWithoutPartyBuffs,
        // prévia: coluna "Variação" preenchida enquanto o mouse está numa peça
        ...(Object.keys(deltas).length ? { previewDeltas: deltas, previewRaw: status.slice(0, 80) } : {}),
      };
    };

    const parseVisual = (B) => ({
      visuals: B.find((l) => /visuais vestidos$/.test(l)) || null,
      pet: after(B, 'Acompanha o herói') || null,
      mount: after(B, 'Montaria', 2) || null,
      mountState: after(B, 'Montaria', 3) || null,
    });

    const PARSERS = { attributes: parseAttributes, power: parsePower, skills: parseSkills, evolution: parseEvolution, equipment: parseEquipment, visual: parseVisual };
    const parseHeroTab = (L) => {
      const B = heroBody(L);
      const type = tabType(B);
      return { header: heroHeader(L), type, data: PARSERS[type] ? PARSERS[type](B) : { raw: B.filter((l) => !NOISE.has(l)) } };
    };

    // ── outras janelas ──
    const parseRoster = (L) => {
      const out = [];
      for (let i = 0; i < L.length; i++) {
        const m = L[i].match(/^(.+) · Lv (\d+)\/(\d+)$/);
        if (!m) continue;
        const back = L.slice(Math.max(0, i - 5), i);
        const arch = back.reverse().find((l) => l.startsWith('◆'));
        const s = (L[i + 1] || '').match(/^HP (\d+) · (ATK|MATK) (\d+)$/);
        out.push({
          name: L[i - 1], class: m[1], baseLv: +m[2], jobLv: +m[3],
          inParty: back.includes('Grupo'),
          archetype: arch ? arch.slice(2) : null,
          ...(s ? { hp: +s[1], [s[2].toLowerCase()]: +s[3] } : {}),
        });
      }
      return out;
    };
    // Inventário: guarda as linhas da aba (sem textos de ajuda) para extrair instâncias depois.
    const parseInventory = (L, labels) => {
      const bag = L.map((l) => l.match(/^Bolsa ([\d.]+) \/ ([\d.]+)$/)).find(Boolean);
      const lupas = L.map((l) => l.match(/Lupas: (\d+)/)).find(Boolean);
      const more = L.find((l) => /^Mostrar mais/.test(l));
      return {
        zeny: num(L[1]),
        bag: bag ? { used: num(bag[1]), max: num(bag[2]) } : null,
        lupas: lupas ? +lupas[1] : null,
        remaining: more ? num(more.replace(/\D+/, '')) : null,
        rows: L.filter((l) => !NOISE.has(l) && l.length <= 120).slice(0, 2500),
        ...(labels && Object.keys(labels).length ? { labels } : {}),
      };
    };

    // ── tooltips ──
    const tooltipKind = (L) => {
      const l1 = L[1] || '';
      if (/^(Weapon|Armor|Card|Carta|Gema|Gem|Consum|Material|Pet|Visual)/.test(l1) || L.some((l) => /^Requer Nível/.test(l))) return 'item';
      if (/(ATIVO|TRANCADO|VÁLIDO)/.test(L[0]) || /^(Guardião|Regência|Elemental|Letalidade|Invocador|Combo)\b/.test(L[0])) return 'archetype';
      if (SKILL_KINDS.has(l1) || L.some((l) => /(^|· )(\dª classe|Transclasse)( ·|$)/i.test(l) || /Alcance:/.test(l))) return 'skill';
      return 'other';
    };
    const socket = (s) => { const m = String(s).match(/^(\d+)\/(\d+)/); return m ? { used: +m[1], total: +m[2] } : null; };
    const parseItem = (L) => {
      const parts = (L[1] || '').split(' · ');
      const it = { name: L[0], kind: parts[0], rarity: parts[parts.length - 1] };
      const slot = parts.find((p) => SLOTS.has(p));
      if (slot) it.slot = slot;
      if (parts.length > 3) it.subtype = parts[1];
      const stats = [], refineBonuses = [], effects = [], extra = [];
      for (const l of L.slice(2)) {
        let m;
        if ((m = l.match(/^Requer Nível (\d+)(?: · Classe: (.+))?/))) { it.reqLevel = +m[1]; if (m[2]) it.classes = m[2]; }
        // bônus FUTUROS de refino (não somados nos status atuais)
        else if ((m = l.match(/^✦ No (\+\d+)( \(máximo\))?: (.+)/))) refineBonuses.push({ at: +m[1], ...(m[2] ? { max: true } : {}), text: m[3] });
        else if ((m = l.match(/^✦ Cai d[oae]s? (.+)/))) it.dropSource = m[1];
        else if ((m = l.match(/^◈ Cartas (\d+\/\d+)/))) it.cards = socket(m[1]);
        else if ((m = l.match(/^◆ Gemas (\d+\/\d+)/))) it.gems = socket(m[1]);
        else if ((m = l.match(/^×(\d+) cópias/))) it.copies = +m[1];
        else if (/^Item criado em/.test(l)) it.obtained = l.replace(/^Item criado em /, '');
        else if ((m = l.match(/^(\d+) cópias, criadas entre (.+)/))) { it.copies = +m[1]; it.obtained = m[2]; }
        else if ((m = l.match(/^Refino:? \+?(\d+)/i))) it.refine = +m[1];
        else if ((m = l.match(/^Despertar:? ★?(\d+)/i))) it.awakening = +m[1];
        else if (/^(ao |quando |a cada |em )/i.test(l)) effects.push(l);
        else if (/\d/.test(l)) stats.push(l);
        else if (l.length > 40 || (/[.!…"]$/.test(l) && l.length > 20)) continue; // texto decorativo
        else extra.push(l);
      }
      if (stats.length) it.stats = stats;
      if (refineBonuses.length) it.refineBonuses = refineBonuses;
      if (effects.length) it.effects = effects;
      if (extra.length) it.extra = extra;
      return it;
    };
    const cleanTooltip = (L) => L.filter((l) => !HINT.some((r) => r.test(l)));

    // ── montagem: snapshots brutos → JSON (puro, sem DOM) ──
    const iso = (t) => (t == null ? null : new Date(t).toISOString());
    const itemCore = (x) => JSON.stringify(Object.keys(x).filter((k) => !['copies', 'obtained', 'variants', 'seenAt'].includes(k)).sort().map((k) => [k, x[k]]));
    const addItem = (items, it) => {
      const prev = items[it.name];
      if (!prev) { items[it.name] = it; return; }
      if (!prev.copies && it.copies) prev.copies = it.copies;
      if (!prev.obtained && it.obtained) prev.obtained = it.obtained;
      if (it.seenAt && (!prev.seenAt || it.seenAt > prev.seenAt)) prev.seenAt = it.seenAt;
      if (itemCore(prev) !== itemCore(it) && !(prev.variants || []).some((v) => itemCore(v) === itemCore(it))) (prev.variants ||= []).push(it);
    };

    // state: { heroTabs: [[key, {lines, at}]], winSnaps: [[key, {lines, labels, at, tab}]], tips: [{ctx, lines, at}], previews: [], meta, includeRaw }
    const assemble = (state) => {
      const data = {
        meta: state.meta || {},
        account: { ...(state.account || {}) },
        roster: [],
        heroes: {},
        items: {},
        equipmentPreviews: state.previews || [],
        otherTooltips: {},
        otherWindows: {},
      };
      for (const [, { lines: L, at }] of state.heroTabs || []) {
        const { header, type, data: d } = parseHeroTab(L);
        const h = (data.heroes[header.name] ||= { tabTimes: {}, skillTooltips: {}, archetypeTooltips: {} });
        // cabeçalho: vale o da aba capturada por último
        if (!h._headerAt || at >= h._headerAt) { Object.assign(h, header); h._headerAt = at; }
        h.tabTimes[type] = iso(at);
        if (type === 'unknown') (h.unknownTabs ||= []).push(d.raw);
        else { const { previewDeltas, previewRaw, ...rest } = d; Object.assign(h, rest); }
        if (state.includeRaw) (h.raw ||= {})[type] = L;
      }
      for (const h of Object.values(data.heroes)) delete h._headerAt;
      for (const [key, w] of state.winSnaps || []) {
        const title = key.split('|')[1];
        if (/^Personagens/.test(title)) data.roster = parseRoster(w.lines);
        else if (/^Invent/.test(title)) {
          const inv = (data.account.inventory ||= { tabs: {} });
          const p = parseInventory(w.lines, w.labels);
          Object.assign(inv, { zeny: p.zeny, bag: p.bag, lupas: p.lupas, capturedAt: iso(w.at) });
          inv.tabs[w.tab || 'desconhecida'] = { capturedAt: iso(w.at), remaining: p.remaining, rows: p.rows, ...(p.labels ? { labels: p.labels } : {}) };
        } else data.otherWindows[title] = { capturedAt: iso(w.at), lines: w.lines.filter((l) => !NOISE.has(l)) };
      }
      for (const { ctx, lines: raw, at } of state.tips || []) {
        const L = cleanTooltip(raw);
        const kind = tooltipKind(L);
        const hero = data.heroes[ctx];
        if (kind === 'item') addItem(data.items, { ...parseItem(L), seenAt: iso(at) });
        else if (kind === 'skill' && hero) hero.skillTooltips[L[0]] = L.slice(1);
        else if (kind === 'archetype' && hero) hero.archetypeTooltips[L[0]] = L.slice(1);
        else data.otherTooltips[L[0]] = L.slice(1);
      }
      return data;
    };

    // ── mesclar sessões: o mais recente vence, aba a aba; tooltips e itens se somam ──
    const newer = (a, b) => (a || '') > (b || '');
    const mergeHero = (a, b) => {
      if (!a) return b;
      if (!b) return a;
      const out = { ...a, tabTimes: { ...a.tabTimes }, skillTooltips: { ...a.skillTooltips, ...b.skillTooltips }, archetypeTooltips: { ...a.archetypeTooltips, ...b.archetypeTooltips } };
      for (const [tab, fields] of Object.entries(TAB_FIELDS)) {
        const tb = (b.tabTimes || {})[tab];
        if (tb && !newer(out.tabTimes[tab], tb)) { fields.forEach((f) => { if (f in b) out[f] = b[f]; }); out.tabTimes[tab] = tb; }
      }
      const lastA = Object.values(a.tabTimes || {}).sort().pop();
      const lastB = Object.values(b.tabTimes || {}).sort().pop();
      if (!newer(lastA, lastB)) for (const k of ['name', 'class', 'baseLv', 'jobLv', 'rosterPos', 'bestHit', 'mode', 'power', 'offenseDps', 'defenseEhp', 'groupPower', 'freeAttrPoints', 'freeSkillPoints', 'approx']) if (k in b) out[k] = b[k];
      return out;
    };
    const mergeCaptures = (a, b) => {
      if (!a) return b;
      if (!b) return a;
      const out = {
        meta: { ...b.meta, sessions: [...(a.meta.sessions || [sessionOf(a)]), ...(b.meta.sessions || [sessionOf(b)])] },
        account: { ...a.account, ...b.account },
        roster: (b.roster || []).length ? b.roster : a.roster || [],
        heroes: { ...a.heroes },
        items: {},
        equipmentPreviews: [...(a.equipmentPreviews || []), ...(b.equipmentPreviews || [])],
        otherTooltips: { ...a.otherTooltips, ...b.otherTooltips },
        otherWindows: { ...a.otherWindows, ...b.otherWindows },
      };
      const ia = (a.account || {}).inventory, ib = (b.account || {}).inventory;
      if (ia && ib) out.account.inventory = { ...ia, ...ib, tabs: { ...(ia.tabs || {}), ...(ib.tabs || {}) } };
      for (const [n, h] of Object.entries(b.heroes || {})) out.heroes[n] = mergeHero(out.heroes[n], h);
      for (const src of [a.items || {}, b.items || {}]) for (const it of Object.values(src)) { const { variants, ...base } = it; addItem(out.items, { ...base }); (variants || []).forEach((v) => addItem(out.items, v)); }
      const seen = new Set();
      out.equipmentPreviews = out.equipmentPreviews.filter((p) => { const k = `${p.hero}|${p.candidate}|${JSON.stringify(p.deltas)}`; if (seen.has(k)) return false; seen.add(k); return true; });
      return out;
    };
    const sessionOf = (d) => ({ capturedAt: d.meta.capturedAt, durationS: d.meta.durationS, collector: d.meta.collector || d.meta.format, game: d.meta.game || null });

    // ── cobertura: missing (ausente) · partial (parcial) · done (concluída) · n/a (não se aplica) ──
    const st = (have, total) => (total === 0 ? 'n/a' : have === 0 ? 'missing' : have < total ? 'partial' : 'done');
    const part = (names, has) => { const missing = names.filter((n) => !has(n)); return { status: st(names.length - missing.length, names.length), have: names.length - missing.length, total: names.length, missing }; };
    const heroStatus = (h, data) => {
      const tabs = {};
      TAB_ORDER.forEach((t) => { tabs[t] = h.tabTimes && h.tabTimes[t] ? 'done' : 'missing'; });
      const hasSkills = !!(h.tabTimes || {}).skills;
      const tree = hasSkills ? (h.skills || []) : [];
      const tips = h.skillTooltips || {};
      const equippedSkills = part(tree.filter((s) => s.rotation || s.equipped).map((s) => s.name), (n) => tips[n]);
      const allSkills = part(tree.map((s) => s.name), (n) => tips[n]);
      const archetypes = part(hasSkills && h.archetypes ? h.archetypes.options.map((o) => o.name) : [], (n) => (h.archetypeTooltips || {})[n]);
      const worn = (h.tabTimes || {}).equipment ? [...new Set((h.equipment || []).filter((e) => e.item).map((e) => e.item))] : [];
      const equipment = part(worn, (n) => data.items[n]);
      // cartas/gemas encaixadas: contagem vem do tooltip de cada peça vestida
      const known = worn.filter((n) => data.items[n]);
      const used = known.reduce((s, n) => s + ((data.items[n].cards || {}).used || 0) + ((data.items[n].gems || {}).used || 0), 0);
      const sockets = { status: !worn.length ? (tabs.equipment === 'done' ? 'n/a' : 'missing') : known.length < worn.length ? (known.length ? 'partial' : 'missing') : used ? 'partial' : 'done', socketed: used };
      if (sockets.status === 'partial' && used && known.length === worn.length) sockets.note = `${used} carta(s)/gema(s) encaixada(s): passe o mouse nelas para identificar`;
      const missingTabs = TAB_ORDER.filter((t) => tabs[t] !== 'done');
      const essential = !missingTabs.length && equippedSkills.status !== 'partial' && equippedSkills.status !== 'missing' && ['done', 'n/a'].includes(archetypes.status) && ['done', 'n/a'].includes(equipment.status);
      const full = essential && ['done', 'n/a'].includes(allSkills.status) && sockets.status !== 'missing';
      return { tabs, missingTabs, equippedSkills, allSkills, archetypes, equipment, sockets, done: { essential, full } };
    };
    const coverage = (data) => {
      const heroes = {};
      for (const [n, h] of Object.entries(data.heroes)) heroes[n] = heroStatus(h, data);
      const fromFicha = Math.max(0, ...Object.values(data.heroes).map((h) => +(String(h.rosterPos || '').split('/')[1] || 0)));
      const total = Math.max(fromFicha, (data.roster || []).length, Object.keys(heroes).length);
      const notOpened = (data.roster || []).map((r) => r.name).filter((n) => !heroes[n]);
      const inv = (data.account || {}).inventory;
      const invTabs = {};
      INVENTORY_TABS.forEach((t) => { invTabs[t] = inv && inv.tabs && inv.tabs[t] ? 'done' : 'missing'; });
      // aba não identificada no DOM: o inventário abre em Equipamento
      if (inv && inv.tabs && inv.tabs.desconhecida && invTabs.Equipamento === 'missing') invTabs.Equipamento = 'partial';
      const inventory = {
        status: !inv ? 'missing' : invTabs.Equipamento === 'done' && invTabs.Cartas === 'done' && invTabs.Gemas === 'done' ? 'done' : 'partial',
        tabs: invTabs,
        resources: inv && inv.bag && inv.zeny != null ? 'done' : 'missing',
      };
      const allOpened = total > 0 && Object.keys(heroes).length >= total;
      const essential = allOpened && Object.values(heroes).every((h) => h.done.essential) && invTabs.Equipamento !== 'missing';
      const full = essential && Object.values(heroes).every((h) => h.done.full) && inventory.status === 'done';
      return { legend: 'missing=ausente · partial=parcial · done=concluída · n/a=não se aplica', totalHeroes: total, heroesOpened: Object.keys(heroes).length, notOpened, items: Object.keys(data.items).length, previews: (data.equipmentPreviews || []).length, inventory, heroes, essential, complete: full };
    };

    // ── roteiro: um único próximo passo ──
    const TAB_NAMES = { attributes: 'Atributos → Atributos e números', power: 'Atributos → Análise de poder', skills: 'Habilidades', equipment: 'Equipamento', evolution: 'Evolução', visual: 'Visual' };
    const list = (a) => a.slice(0, 4).join(', ') + (a.length > 4 ? ` +${a.length - 4}` : '');
    const nextStep = (data, c, curName, curTab) => {
      const s = c.heroes[curName];
      if (s) {
        if (curTab === 'equipment' && s.equipment.missing.length) return `${curName}: passe o mouse em ${list(s.equipment.missing)}`;
        if (curTab === 'skills' && s.equippedSkills.missing.length) return `${curName}: passe o mouse nas skills equipadas ${list(s.equippedSkills.missing)}`;
        if (curTab === 'skills' && s.archetypes.missing.length) return `${curName}: passe o mouse nos arquétipos ${list(s.archetypes.missing)}`;
        if (curTab === 'skills' && s.allSkills.missing.length) return `${curName}: passe o mouse nas demais skills (${s.allSkills.have}/${s.allSkills.total}): ${list(s.allSkills.missing)}`;
        if (s.missingTabs.length) return `${curName}: abra ${TAB_NAMES[s.missingTabs[0]]}`;
        if (s.equipment.missing.length) return `${curName}: em Equipamento, passe o mouse em ${list(s.equipment.missing)}`;
        if (s.equippedSkills.missing.length || s.archetypes.missing.length || s.allSkills.missing.length) return `${curName}: em Habilidades, passe o mouse nas skills e arquétipos que faltam`;
        const pending = Object.entries(c.heroes).find(([, h]) => !h.done.full);
        if (pending) return `✔ ${curName} completo. Use ◀ ▶ até ${pending[0]}`;
        if (c.heroesOpened < c.totalHeroes) return `✔ ${curName} completo. Use ▶ para o próximo herói (${c.heroesOpened}/${c.totalHeroes})`;
      }
      if (!c.heroesOpened) return 'Abra a ficha de um herói (clique no herói do grupo)';
      const pending = Object.entries(c.heroes).find(([, h]) => !h.done.full);
      if (pending) return `Abra a ficha de ${pending[0]} e complete: ${pending[1].missingTabs.length ? TAB_NAMES[pending[1].missingTabs[0]] : 'passar o mouse nas skills/itens'}`;
      if (c.heroesOpened < c.totalHeroes) return `Abra a ficha e use ▶: faltam ${c.totalHeroes - c.heroesOpened} herói(s)`;
      const tabsLeft = ['Equipamento', 'Cartas', 'Gemas'].filter((t) => c.inventory.tabs[t] !== 'done');
      if (tabsLeft.length) return `Feche a ficha e abra o Inventário → ${tabsLeft[0]}${tabsLeft[0] === 'Equipamento' ? ' → ☰ Lista' : ''}`;
      return 'Tudo capturado. Passe o mouse em itens do inventário para enriquecer o catálogo';
    };

    return { num, qty, isApprox, stat, pairs, statBlock, parseHeroTab, parseRoster, parseInventory, tooltipKind, parseItem, cleanTooltip, assemble, mergeCaptures, coverage, heroStatus, nextStep, NOISE, TAB_ORDER, TAB_FIELDS, INVENTORY_TABS };
  })();

  if (typeof window === 'undefined') { if (typeof module !== 'undefined') module.exports = RG; return; }

  // ───────────────────────── coleta no navegador ─────────────────────────
  const PANEL_CORNER = 'bottom-left'; // top-left | top-right | bottom-left | bottom-right
  const FINISH_WHEN = 'full';   // 'full' = tudo (inclui skills não aprendidas, Cartas/Gemas) · 'essential' = o mínimo para análise · 'manual' = só rgStop()
  const AUTO_FINISH_S = 15;     // ao completar, baixa o arquivo após N segundos
  const MAX_MINUTES = 30;       // limite de segurança: encerra e baixa mesmo incompleto (0 = sem limite)
  const SNAPSHOT_EVERY = 1000;  // ms entre leituras das janelas que mudaram
  const INCLUDE_RAW = false;    // true = também guarda as linhas brutas de cada aba (debug)
  const TOOLTIP = '.tt-pop';
  const WINDOWS = '.modal, .ro-window';
  const IGNORE = '.floater, .w3d-overlay, .pbuff-bar, .hud-skill-timer, .hud-pots, [class*="chat"]';

  if (window.rgStop) { console.warn('[ragnalizer] já está rodando. Use rgStop() antes.'); return; }

  const t0 = Date.now();
  const heroTabs = new Map();  // "herói|tipo" → { lines, at }
  const winSnaps = new Map();  // "janela|título[|aba]" → { lines, labels, at, tab }
  const tips = new Map();      // "contexto|título" → { ctx, lines, at }
  const previews = [];         // prévias de troca de equipamento
  const dirty = new Set();
  const current = { hero: null, type: null }; // aba aberta agora (para o próximo passo)
  let prior = null;            // captura anterior carregada com rgLoad()
  let lastItemTip = null;      // último tooltip de item (candidato da prévia)

  const lines = (el) => (el.innerText || '').split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const kindOf = (el) => [...el.classList].find((c) => !['modal', 'ro-window', 'pixel', 'wide'].includes(c)) || el.tagName.toLowerCase();
  // Barato: não lê innerText (que força reflow). O nome vem do último snapshot da ficha.
  const heroCtx = () => (document.querySelector('.modal.ficha-heroi') ? current.hero || '' : '');
  // innerText força o navegador a recalcular layout; só lemos quando o texto bruto mudou.
  const lastText = new WeakMap();
  const textChanged = (el) => { const t = el.textContent; if (lastText.get(el) === t) return false; lastText.set(el, t); return true; };
  let version = 0; // sobe sempre que algo capturado muda → o painel só reconstrói nesse caso
  const labelsOf = (root) => {
    const c = {};
    root.querySelectorAll('[title], [aria-label], img[alt]').forEach((n) => {
      const v = (n.getAttribute('title') || n.getAttribute('aria-label') || n.getAttribute('alt') || '').trim();
      if (v) c[v] = (c[v] || 0) + 1;
    });
    return c;
  };
  // aba ativa de uma janela com sub-abas (Inventário): botão marcado como selecionado/ativo
  const activeTab = (root, names) => {
    for (const b of root.querySelectorAll('button, [role="tab"]')) {
      const t = (b.textContent || '').trim();
      if (!names.includes(t)) continue;
      const cls = typeof b.className === 'string' ? b.className : '';
      if (b.getAttribute('aria-selected') === 'true' || b.getAttribute('aria-pressed') === 'true' || /(^|[\s_-])(on|ativo|ativa|active|sel|selected|atual)($|[\s_-])/i.test(cls)) return t;
    }
    return null;
  };

  const snapshot = (root) => {
    if (!root.isConnected || root.closest(IGNORE) || !textChanged(root)) return;
    const L = lines(root);
    if (!L.length) return;
    const at = Date.now();
    if (root.classList.contains('ficha-heroi')) {
      const parsed = RG.parseHeroTab(L);
      const { type } = parsed;
      const key = `${L[0]}|${type}`;
      const prev = heroTabs.get(key);
      const changed = current.hero !== L[0] || current.type !== type || !prev || String(prev.lines) !== String(L);
      heroTabs.set(key, { lines: L, at });
      current.hero = L[0];
      current.type = type;
      if (type === 'equipment' && parsed.data.previewDeltas) {
        const deltas = parsed.data.previewDeltas;
        const candidate = lastItemTip && at - lastItemTip.at < 3000 ? lastItemTip.name : null;
        const k = `${L[0]}|${candidate}|${JSON.stringify(deltas)}`;
        if (!previews.some((p) => p._k === k)) {
          previews.push(Object.defineProperty({ at: new Date(at).toISOString(), hero: L[0], candidate, deltas, statsBefore: parsed.data.statsWithoutPartyBuffs, raw: parsed.data.previewRaw }, '_k', { value: k }));
          version++;
        }
      }
      if (changed) { version++; scheduleRender(); }
    } else {
      const isInv = /^Invent/.test(L[0]);
      const tab = isInv ? activeTab(root, RG.INVENTORY_TABS) : null;
      const key = `${kindOf(root)}|${L[0].slice(0, 40)}${tab ? '|' + tab : ''}`;
      const isNew = !winSnaps.has(key);
      winSnaps.set(key, { lines: L, labels: isInv ? labelsOf(root) : null, at, tab });
      version++;
      if (isNew) scheduleRender();
    }
  };
  const captureTip = (tip) => {
    if (!tip.isConnected || !textChanged(tip)) return;
    const L = lines(tip);
    if (!L.length) return;
    const ctx = heroCtx();
    const key = `${ctx}|${L[0]}`;
    const isNew = !tips.has(key);
    const at = Date.now();
    tips.set(key, { ctx, lines: L, at });
    if (RG.tooltipKind(RG.cleanTooltip(L)) === 'item') lastItemTip = { name: L[0], at };
    version++;
    if (isNew) scheduleRender();
  };

  // O callback do observer só anota o que mudou (sem ler layout); a leitura fica para depois,
  // em lote, fora do ciclo de renderização do jogo.
  const tipQueue = new Set();
  let tipTimer = null;
  const flushTips = () => {
    clearTimeout(tipTimer);
    tipTimer = null;
    if (!tipQueue.size) return;
    // a ficha primeiro, para o tooltip ficar no herói certo logo após ◀ ▶
    dirty.forEach((r) => { if (r.classList.contains('ficha-heroi')) { snapshot(r); dirty.delete(r); } });
    tipQueue.forEach(captureTip);
    tipQueue.clear();
  };
  const observer = new MutationObserver((muts) => {
    for (const m of muts) {
      const el = m.target.nodeType === 3 ? m.target.parentElement : m.target;
      if (!el || el.closest(IGNORE)) continue;
      const tip = el.closest(TOOLTIP) || [...m.addedNodes].find((n) => n.nodeType === 1 && n.matches(TOOLTIP));
      if (tip) { tipQueue.add(tip); if (!tipTimer) tipTimer = setTimeout(flushTips, 80); continue; }
      const root = el.closest(WINDOWS);
      if (root) dirty.add(root);
      else m.addedNodes.forEach((n) => { if (n.nodeType === 1 && n.matches(WINDOWS)) dirty.add(n); });
    }
  });
  const flush = () => { flushTips(); dirty.forEach(snapshot); dirty.clear(); };
  document.querySelectorAll(WINDOWS).forEach((el) => dirty.add(el));
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  const snapTimer = setInterval(flush, SNAPSHOT_EVERY);

  const accountHud = () => {
    const el = document.querySelector('.hud-acct') || document.querySelector('.hud-top');
    if (!el) return null;
    const L = lines(el);
    const i = L.findIndex((l) => /Conta Lv \d+/.test(l));
    if (i < 0) return null;
    return {
      name: (L[i - 1] || '').replace(/^[★\s]+/, '') || null,
      level: +L[i].match(/Conta Lv (\d+)/)[1],
      zeny: RG.num(L[i + 1]),
    };
  };
  // versão do jogo: lida da lista de recursos já carregados (performance API), sem nova requisição
  const gameRelease = () => {
    try {
      for (const e of performance.getEntriesByType('resource')) {
        const m = e.name.match(/[?&]v=([^&#]+)/);
        if (m && /^\d+\.\d+\.\d+/.test(decodeURIComponent(m[1]))) return decodeURIComponent(m[1]);
      }
    } catch (_) { /* sem performance API */ }
    return null;
  };
  const game = { release: gameRelease() };

  let hud = null;
  const build = (fresh) => {
    flush();
    if (fresh || !hud) hud = accountHud();
    const cur = RG.assemble({
      heroTabs: [...heroTabs], winSnaps: [...winSnaps], tips: [...tips.values()], previews: previews.slice(),
      account: { ...(hud || {}), capturedAt: new Date().toISOString() },
      includeRaw: INCLUDE_RAW,
      meta: { tool: 'ragnalizer-console', schema: SCHEMA, collector: COLLECTOR_VERSION, game, capturedAt: new Date(t0).toISOString(), durationS: Math.round((Date.now() - t0) / 1000), url: location.origin + location.pathname },
    });
    const data = prior ? RG.mergeCaptures(prior, cur) : cur;
    data.coverage = RG.coverage(data);
    return data;
  };

  // ───────────────────────── painel flutuante ─────────────────────────
  // Fica fora do <body> do jogo, num Shadow DOM, e não recebe cliques (pointer-events: none).
  const host = document.createElement('div');
  host.id = 'ragnalizer-panel';
  host.style.cssText = `position:fixed;${PANEL_CORNER.includes('top') ? 'top' : 'bottom'}:12px;${PANEL_CORNER.includes('left') ? 'left' : 'right'}:12px;z-index:2147483647;pointer-events:none;`;
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `<style>
    .p{font:12px/1.4 system-ui,sans-serif;color:#eaeaf0;background:rgba(18,18,26,.9);border:1px solid #3a3a4a;border-left:3px solid #4ea1ff;border-radius:8px;padding:10px 12px;width:350px;box-shadow:0 4px 18px rgba(0,0,0,.45)}
    .p.done{border-left-color:#3ccf7a}
    .h{display:flex;justify-content:space-between;color:#9a9ab0;font-size:11px;margin-bottom:6px}
    .h b{color:#eaeaf0;letter-spacing:.3px}
    .n{background:#2a2a1a;border:1px solid #6b5f2a;color:#ffe28a;border-radius:6px;padding:6px 8px;margin-bottom:8px;font-weight:600}
    .p.done .n{background:#15301f;border-color:#2e7d4f;color:#9ff0c0}
    .r{display:flex;gap:6px;margin:2px 0}.r span:first-child{width:14px;text-align:center}
    .ok{color:#3ccf7a}.no{color:#ff7a7a}.pa{color:#ffc24a}.m{color:#9a9ab0;font-size:11px}
    .f{margin-top:8px;color:#77778a;font-size:10.5px}
  </style><div class="p"></div>`;
  const box = shadow.querySelector('.p');
  document.documentElement.appendChild(host);

  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const ICON = { done: ['ok', '✔'], partial: ['pa', '◐'], missing: ['no', '✗'], 'n/a': ['m', '–'] };
  const row = (state, text, sub) => { const [c, i] = ICON[state] || ICON.missing; return `<div class="r"><span class="${c}">${i}</span><span>${esc(text)}${sub ? ` <span class="m">· ${esc(sub)}</span>` : ''}</span></div>`; };
  const frac = (p) => `${p.have}/${p.total}`;
  let finishing = null;

  // O painel tem partes fixas; o relógio e a contagem mudam por textContent, sem reconstruir nada.
  let view = { key: null, c: null, next: '', size: 0, body: '' };
  const render = () => {
    flush();
    const key = `${version}|${heroCtx()}|${current.type}`;
    if (key !== view.key) {
      // só reconstrói (parse + JSON) quando algo capturado mudou ou a ficha abriu/fechou
      const data = build();
      const c = data.coverage;
      const heroRows = Object.entries(c.heroes).map(([n, h]) => {
        const state = h.done.full ? 'done' : h.done.essential ? 'partial' : 'missing';
        const sub = h.done.full ? '' : [
          `abas ${RG.TAB_ORDER.length - h.missingTabs.length}/${RG.TAB_ORDER.length}`,
          `skills ${frac(h.allSkills)}${h.equippedSkills.missing.length ? ` (equip. ${frac(h.equippedSkills)})` : ''}`,
          h.archetypes.missing.length ? `arquét. ${frac(h.archetypes)}` : '',
          h.equipment.missing.length ? `itens ${frac(h.equipment)}` : '',
        ].filter(Boolean).join(' · ');
        return row(state, n, sub);
      });
      for (let i = c.heroesOpened; i < c.totalHeroes; i++) heroRows.push(row('missing', c.notOpened[i - c.heroesOpened] || `herói ${i + 1}`, 'ficha não aberta'));
      const invLeft = ['Equipamento', 'Cartas', 'Gemas'].filter((t) => c.inventory.tabs[t] !== 'done');
      const body = heroRows.join('') + row(c.inventory.status, 'Inventário', invLeft.length ? `falta: ${invLeft.join(', ')}` : '') +
        (c.previews ? row('done', `Prévias de equipamento: ${c.previews}`) : '');
      if (body !== view.body) ui.body.innerHTML = body;
      view = { key, c, next: RG.nextStep(data, c, heroCtx(), current.type), size: JSON.stringify(data).length, body };
      const ready = FINISH_WHEN === 'full' ? c.complete : FINISH_WHEN === 'essential' ? c.essential : false;
      if (ready && !finishing) finishing = Date.now() + AUTO_FINISH_S * 1000;
      if (!ready) finishing = null;
    }
    const next = finishing ? `✔ Roteiro completo — baixando em ${Math.max(0, Math.ceil((finishing - Date.now()) / 1000))}s (passe o mouse em mais itens se quiser)` : view.next;
    const meta = `${fmt((Date.now() - t0) / 1000)} · ~${(view.size / 1024).toFixed(0)} KB · ${view.c.items} itens${view.c.essential ? ' · essencial ✔' : ''}`;
    if (ui.meta.textContent !== meta) ui.meta.textContent = meta;
    if (ui.next.textContent !== next) ui.next.textContent = next;
    const cls = `p${finishing ? ' done' : ''}`;
    if (box.className !== cls) box.className = cls;
    if (finishing && Date.now() >= finishing) finish('roteiro completo');
  };
  box.innerHTML = `<div class="h"><b>RAGNALIZER</b><span class="meta"></span></div><div class="n"></div><div class="b"></div>` +
    `<div class="f">rgStop() encerra e baixa · rgSave() baixa sem parar · rgLoad(json) soma captura anterior · rgHide()/rgShow()</div>`;
  const ui = { meta: box.querySelector('.meta'), next: box.querySelector('.n'), body: box.querySelector('.b') };

  let renderTimer = null;
  const scheduleRender = () => { if (!renderTimer) renderTimer = setTimeout(() => { renderTimer = null; render(); }, 400); };
  const tick = setInterval(render, 1000); // relógio e contagem regressiva
  const maxTimer = MAX_MINUTES > 0 ? setTimeout(() => finish('limite de tempo'), MAX_MINUTES * 60 * 1000) : null;

  const download = (data) => {
    const text = JSON.stringify(data);
    const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `ragnaidle-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    document.documentElement.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    return text.length;
  };

  function finish(reason) {
    if (!window.rgStop) return;
    const data = build(true);
    observer.disconnect();
    clearInterval(snapTimer);
    clearInterval(tick);
    clearTimeout(maxTimer);
    clearTimeout(renderTimer);
    clearTimeout(tipTimer);
    ['rgStop', 'rgSave', 'rgLoad', 'rgStatus', 'rgData', 'rgHide', 'rgShow'].forEach((k) => delete window[k]);
    data.meta.end = reason;
    const size = download(data);
    box.className = 'p done';
    box.innerHTML = `<div class="h"><b>RAGNALIZER</b><span>${esc(reason)}</span></div><div class="n">Arquivo baixado: ~${(size / 1024).toFixed(0)} KB ≈ ${(size / 3500).toFixed(1)} mil tokens</div>`;
    setTimeout(() => host.remove(), 8000);
  }

  window.rgStop = () => finish('rgStop()');
  // snapshot sem encerrar (coleta incompleta também vale)
  window.rgSave = () => { const d = build(true); d.meta.end = 'rgSave() — parcial'; download(d); return d.coverage; };
  // captura complementar: rgLoad(<conteúdo do JSON anterior>) — o que já foi coletado conta no roteiro
  window.rgLoad = (json) => { prior = typeof json === 'string' ? JSON.parse(json) : json; version++; render(); return build().coverage; };
  window.rgStatus = () => build().coverage;
  window.rgData = () => build(true); // rgData() devolve o JSON atual sem encerrar
  window.rgHide = () => { host.style.display = 'none'; };
  window.rgShow = () => { host.style.display = ''; };
  render();
})();
