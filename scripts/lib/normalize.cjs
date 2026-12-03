// Normalização offline das capturas do console (Node, sem dependências).
// Entrada: um ou mais JSON do console-capture.js · Saída: modelo normalizado + validações.
// Nada aqui sobrescreve uma fonte pela outra em silêncio: divergências viram registros.
'use strict';
const RG = require('../console-capture.js');

const SCHEMA = 'ragnalizer.normalized/1';
const NORMALIZER_VERSION = '1.0.0';

// ───────────── utilitários ─────────────
const deaccent = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '');
const slug = (s) => deaccent(s).toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
// prefixos internos do jogo: "LG KINGS GRACE", "PA GOSPEL", "HP BASILICA", "RA UNLIMIT"
const stripInternal = (s) => String(s).replace(/^[A-Z]{2} (?=[A-Z])/, '');
const trigrams = (s) => { const t = ` ${slug(stripInternal(s)).replace(/-/g, ' ')} `; const out = new Set(); for (let i = 0; i < t.length - 2; i++) out.add(t.slice(i, i + 3)); return out; };
const similarity = (a, b) => { const A = trigrams(a), B = trigrams(b); let n = 0; A.forEach((x) => { if (B.has(x)) n++; }); return n / Math.max(1, Math.min(A.size, B.size)); };
const num = RG.num;
const ATTR_PT = { FOR: 'STR', AGI: 'AGI', VIT: 'VIT', INT: 'INT', DES: 'DEX', SOR: 'LUK', STR: 'STR', DEX: 'DEX', LUK: 'LUK' };
const ELEMENTS = new Set(['Neutro', 'Fogo', 'Água', 'Terra', 'Vento', 'Sagrado', 'Sombrio', 'Fantasma', 'Veneno', 'Maldito', 'Morto-vivo']);
const TIERS = /^(\dª classe|Transclasse)$/i;

// ───────────── tooltips de skill → propriedades ─────────────
const parseSkillTooltip = (lines) => {
  const L = lines || [];
  const fx = { kind: L[0] || null, element: null, tags: [], tier: null, scope: null, range: null, damage: null, extraDamage: [], ignoreDefPct: null,
    cooldownS: null, sp: null, durationS: null, uptime: null, alwaysOn: false, modifiers: [], heroLevel: null, perHit: null, dps: null, raw: L };
  const tagLine = (l) => l.split(' · ').forEach((p) => {
    if (ELEMENTS.has(p)) fx.element = p;
    else if (TIERS.test(p)) fx.tier = p;
    else if (p === 'Party') fx.scope = 'party';
    else if (p === 'Single') fx.scope = 'self';
    else fx.tags.push(p);
  });
  for (let i = 1; i < L.length; i++) {
    const l = L[i];
    let m;
    if (i <= 3 && !/[:.]/.test(l) && l.length < 50) { tagLine(l); continue; }
    if ((m = l.match(/Alcance: ([A-ZÀ-Ú ]+?)(?: —|$)/))) { fx.range = m[1].trim(); if (/PARTY/.test(m[1])) fx.scope = 'party'; continue; }
    if ((m = l.match(/^Dano (físico|mágico): ([\d,]+)% de ([A-Z]{3}) no nível (\d+) \(base ([\d,]+)% \+([\d,]+)%\/nível\)(?: × (\d+) golpes?)?/))) {
      fx.damage = { type: m[1] === 'físico' ? 'physical' : 'magic', pct: num(m[2]), attr: ATTR_PT[m[3]] || m[3], atLevel: +m[4], basePct: num(m[5]), perLevelPct: num(m[6]), hits: m[7] ? +m[7] : 1 };
      continue;
    }
    if ((m = l.match(/^Dano adicional: \+([\d,]+)% do seu HP máx/))) { fx.extraDamage.push({ source: 'maxHp', pct: num(m[1]), text: l }); continue; }
    if ((m = l.match(/Ignora ([\d,]+)% da (M?DEF)/))) { fx.ignoreDefPct = num(m[1]); continue; }
    if ((m = l.match(/^Recarga: ([\d,]+)s(?: · (\d+) SP)?/))) { fx.cooldownS = num(m[1]); if (m[2]) fx.sp = +m[2]; continue; }
    if ((m = l.match(/^Duração: ([\d,]+)s/))) { fx.durationS = num(m[1]); continue; }
    if ((m = l.match(/^Dura ([\d,]+)s a cada ([\d,]+)s(?:.*?valem ([\d,]+)% do tempo)?/))) { fx.durationS = num(m[1]); fx.uptime = { everyS: num(m[2]), pct: m[3] ? num(m[3]) : Math.round((num(m[1]) / num(m[2])) * 100) }; continue; }
    if ((m = l.match(/^Uptime: ([\d,]+)% do tempo no nível (\d+) e ([\d,]+)% no nível (\d+)/))) { fx.uptime = { byLevel: { [m[2]]: num(m[1]), [m[4]]: num(m[3]) } }; continue; }
    if (/^Passiva SEMPRE ativa/.test(l)) { fx.alwaysOn = true; if (/só para este personagem/.test(l)) fx.scope = 'self'; continue; }
    if ((m = l.match(/^• (.+?) ([+−-]?[\d,]+)(%?) por nível \(nv (\d+): ([+−-]?[\d,]+)%?\)(?: — (.+))?/))) {
      fx.modifiers.push({ stat: m[1], perLevel: num(m[2]), unit: m[3] || null, maxLevel: +m[4], atMax: num(m[5]), note: m[6] || null });
      continue;
    }
    if (/^• /.test(l)) { fx.modifiers.push({ text: l.slice(2) }); continue; }
    if ((m = l.match(/^Neste herói \(Nv (\d+)\)/))) { fx.heroLevel = +m[1]; continue; }
    if ((m = l.match(/^(.+?) por golpe · (.+?)\/s$/))) { fx.perHit = RG.qty(m[1]); fx.dps = RG.qty(m[2]); continue; }
  }
  if (!fx.scope && fx.alwaysOn) fx.scope = 'self';
  if (!fx.tags.length) delete fx.tags;
  return fx;
};

// ───────────── loadout ↔ árvore (ids estáveis + aliases) ─────────────
const SECTION_OF_KIND = { Buff: 'support', Suporte: 'support', Cura: 'support', Passiva: 'passive' };
const mapLoadout = (hero) => {
  const tree = hero.skills || [];
  const byName = new Map(tree.map((s) => [s.name, s]));
  const kindOf = (s) => ((hero.skillTooltips || {})[s.name] || [])[0];
  const used = new Set();
  const links = []; // { section, pos, rawName, skill, method }
  const lo = hero.loadout || { core: [], support: [], passive: [] };
  // CORE: a posição ★1/#2/#3 da árvore é a fonte mais confiável
  lo.core.forEach((c) => {
    const marker = c.pos === 1 ? '★1' : `#${c.pos}`;
    const byPos = tree.find((s) => s.rotation === marker);
    const exact = byName.get(c.skill);
    const s = exact || byPos;
    links.push({ section: 'core', pos: c.pos, rawName: c.skill, skill: s ? s.name : null, method: exact ? 'exact' : byPos ? 'position' : 'unmatched', weightPct: c.weightPct, dps: c.dps ?? null, dpsRaw: c.dpsRaw });
    if (s) used.add(s.name);
  });
  // SUPPORT/PASSIVA: nome exato → semelhança → eliminação (1 sobra de cada lado na mesma seção)
  const flat = [];
  ['support', 'passive'].forEach((sec) => lo[sec].forEach((n, i) => { if (n) flat.push({ section: sec, pos: i + 1, rawName: n }); }));
  const candidates = () => tree.filter((s) => s.equipped && !s.rotation && !used.has(s.name));
  const fits = (s, sec) => { const k = SECTION_OF_KIND[kindOf(s)]; return !k || k === sec; };
  flat.forEach((f) => { const s = byName.get(f.rawName); if (s) { f.skill = s.name; f.method = 'exact'; used.add(s.name); } });
  flat.filter((f) => !f.skill).forEach((f) => {
    const best = candidates().filter((s) => fits(s, f.section)).map((s) => ({ s, sc: similarity(f.rawName, s.name) })).sort((a, b) => b.sc - a.sc)[0];
    if (best && best.sc >= 0.4) { f.skill = best.s.name; f.method = 'similar'; used.add(best.s.name); }
  });
  for (const sec of ['support', 'passive']) {
    const left = flat.filter((f) => f.section === sec && !f.skill);
    const pool = candidates().filter((s) => SECTION_OF_KIND[kindOf(s)] === sec);
    if (left.length === 1 && pool.length === 1) { left[0].skill = pool[0].name; left[0].method = 'elimination'; used.add(pool[0].name); }
  }
  const restLeft = flat.filter((f) => !f.skill);
  const restPool = candidates();
  if (restLeft.length === 1 && restPool.length === 1) { restLeft[0].skill = restPool[0].name; restLeft[0].method = 'elimination'; }
  flat.forEach((f) => { if (!f.skill) { f.skill = null; f.method = 'unmatched'; } links.push(f); });
  return links;
};

const normalizeSkills = (hero, issues, heroName) => {
  const links = mapLoadout(hero);
  const out = (hero.skills || []).map((s) => {
    const tip = (hero.skillTooltips || {})[s.name];
    const fx = tip ? parseSkillTooltip(tip) : null;
    const slotLinks = links.filter((l) => l.skill === s.name);
    const aliases = [...new Set([s.name, ...slotLinks.map((l) => l.rawName)])];
    const divergences = [];
    if (fx) {
      const lvl = fx.heroLevel ?? (fx.damage && fx.damage.atLevel);
      if (lvl != null && s.level != null && lvl !== s.level && s.level > 0) divergences.push({ field: 'level', tree: s.level, tooltip: lvl });
      if (fx.cooldownS != null && s.cooldownS != null && fx.cooldownS !== s.cooldownS) divergences.push({ field: 'cooldownS', tree: s.cooldownS, tooltip: fx.cooldownS });
      if (fx.sp != null && s.sp != null && fx.sp !== s.sp) divergences.push({ field: 'sp', tree: s.sp, tooltip: fx.sp });
      const core = slotLinks.find((l) => l.section === 'core' && l.dps != null);
      if (core && fx.dps && Math.abs(core.dps - fx.dps.value) / Math.max(core.dps, fx.dps.value) > 0.05) divergences.push({ field: 'dps', loadout: core.dps, tooltip: fx.dps.value, note: 'o loadout pondera a rotação; o tooltip mostra a skill isolada' });
    }
    divergences.forEach((d) => issues.push({ level: 'info', code: 'skill-divergence', hero: heroName, skill: s.name, ...d }));
    return {
      id: slug(s.name), name: s.name, aliases, group: s.group, tier: s.tier, tag: s.tag || null,
      level: s.level ?? null, max: s.max ?? null, learned: (s.level || 0) > 0, cooldownS: s.cooldownS ?? null, sp: s.sp ?? null,
      slots: slotLinks.map((l) => ({ section: l.section, pos: l.pos, via: l.method })),
      tooltip: fx, divergences,
    };
  });
  const loadout = { core: [], support: [], passive: [] };
  links.forEach((l) => {
    const e = { pos: l.pos, skillId: l.skill ? slug(l.skill) : null, rawName: l.rawName, matchedBy: l.method };
    if (l.section === 'core') Object.assign(e, { weightPct: l.weightPct, dps: l.dps, ...(l.dpsRaw ? { dpsRaw: l.dpsRaw, dpsApprox: true } : {}) });
    loadout[l.section].push(e);
    if (!l.skill) issues.push({ level: 'warn', code: 'loadout-unmatched', hero: heroName, section: l.section, rawName: l.rawName });
    else if (l.method !== 'exact') issues.push({ level: 'info', code: 'loadout-alias', hero: heroName, rawName: l.rawName, skill: l.skill, via: l.method });
  });
  return { skills: out, loadout };
};

// ───────────── itens: definição × instância ─────────────
const BASE_CLASS = { Espadachim: 'Swordman', Mago: 'Mage', Arqueiro: 'Archer', Acólito: 'Acolyte', Ladrão: 'Thief', Mercador: 'Merchant', Justiceiro: 'Gunslinger', Taekwon: 'Taekwon', Ninja: 'Ninja' };
// true / false / null (não deu para decidir com o texto do tooltip)
const classEligible = (classes, hero) => {
  if (!classes) return null;
  if (/^Todas as classes/.test(classes)) return true;
  const path = hero.classPath || [];
  const names = new Set([hero.class, ...path].filter(Boolean).flatMap((n) => n.split('/')));
  let m;
  if ((m = classes.match(/^★ Exclusivo: (.+)/))) return m[1].split('/').some((c) => names.has(c.trim()));
  // "Arqueiro, Ladrão: Rogue → Stalker → Shadow Chaser" · "Espadachim: Crusader → Paladin → Royal Guard"
  const branches = classes.split(/,\s*(?=[A-ZÀ-Ú][a-zà-ú]+(?::|,|$| \())/);
  for (const b of branches) {
    const [base, chain] = b.split(':').map((x) => x.trim());
    const baseName = BASE_CLASS[base.replace(/^Linha /, '').replace(/ \(.+\)$/, '')];
    if (chain) { if (chain.split(/→|\//).map((x) => x.trim()).some((c) => names.has(c))) return true; continue; }
    if (baseName && path[0] === baseName) return !/2ª classe ou superior/.test(b) || path.length >= 2;
    if (!baseName) return null;
  }
  return false;
};

const normalizeItems = (data, issues) => {
  const definitions = {};
  const defIdOf = {};
  for (const it of Object.values(data.items || {})) {
    const { variants, copies, obtained, seenAt, refine, awakening, ...def } = it;
    const id = slug(it.name);
    defIdOf[it.name] = id;
    definitions[id] = {
      id, ...def,
      stats: def.stats || [], // status atuais mostrados no tooltip
      refineBonuses: def.refineBonuses || [], // bônus FUTUROS por faixa de refino (não somados)
      ...(variants ? { variants: variants.map((v) => ({ stats: v.stats || [], refineBonuses: v.refineBonuses || [], effects: v.effects || [] })) } : {}),
    };
  }
  const instances = [];
  const unknown = ['refine', 'awakening', 'awakeningTrait', 'cards', 'gems'];
  for (const [heroName, h] of Object.entries(data.heroes || {})) {
    for (const e of h.equipment || []) {
      if (!e.item) continue;
      const src = data.items[e.item];
      const defId = defIdOf[e.item] || slug(e.item);
      instances.push({
        id: `${slug(heroName)}:${slug(e.slot)}`, defId, name: e.item, quantity: 1,
        refine: src && src.refine != null ? src.refine : null,
        awakening: src && src.awakening != null ? src.awakening : null,
        awakeningTrait: null,
        cards: src && src.cards ? { used: src.cards.used, total: src.cards.total, names: null } : null,
        gems: src && src.gems ? { used: src.gems.used, total: src.gems.total, names: null } : null,
        owner: heroName, location: { type: 'equipped', slot: e.slot },
        eligibility: { [heroName]: eligibility(src, h) },
        unknown: unknown.filter((k) => !src || src[k] == null),
      });
      if (!src) issues.push({ level: 'warn', code: 'worn-item-without-tooltip', hero: heroName, item: e.item });
    }
  }
  for (const it of Object.values(data.items || {})) {
    if (!it.copies) continue;
    instances.push({
      id: `bag:${slug(it.name)}`, defId: defIdOf[it.name], name: it.name, quantity: it.copies, stack: true,
      refine: it.refine ?? null, awakening: it.awakening ?? null, awakeningTrait: null,
      cards: it.cards ? { used: it.cards.used, total: it.cards.total, names: null } : null,
      gems: it.gems ? { used: it.gems.used, total: it.gems.total, names: null } : null,
      owner: null, location: { type: 'bag' },
      eligibility: Object.fromEntries(Object.entries(data.heroes || {}).map(([n, h]) => [n, eligibility(it, h)])),
      unknown: unknown.filter((k) => it[k] == null),
    });
  }
  return { definitions, instances };
};
const eligibility = (it, h) => {
  if (!it) return { ok: null };
  const level = it.reqLevel == null || h.baseLv == null ? null : h.baseLv >= it.reqLevel;
  const cls = classEligible(it.classes, h);
  return { ok: level === false || cls === false ? false : level && cls ? true : null, level, class: cls };
};

// ───────────── prévias de equipamento ─────────────
const normalizePreviews = (data) => (data.equipmentPreviews || []).map((p) => {
  const h = data.heroes[p.hero] || {};
  const cand = data.items[p.candidate];
  const slot = cand && cand.slot;
  const currentItem = slot ? ((h.equipment || []).find((e) => e.slot.startsWith(slot)) || {}).item || null : null;
  const stats = {};
  for (const [k, d] of Object.entries(p.deltas || {})) {
    const before = p.statsBefore && typeof p.statsBefore[k] === 'number' ? p.statsBefore[k] : null;
    stats[k] = { before, delta: d, after: before != null ? before + d : null };
  }
  return { at: p.at, hero: p.hero, candidate: p.candidate, candidateWorn: (h.equipment || []).some((e) => e.item === p.candidate), currentItem, slot: slot || null, stats };
});

// ───────────── validações semânticas e cruzadas ─────────────
const REQUIRED_COMBAT = ['ATK', 'MATK', 'DEF', 'MDEF', 'HP máximo', 'SP máximo', 'Hit', 'Flee', 'Crítico', 'Dano crítico'];
const REQUIRED_NOPARTY = ['⚡ Poder', 'ATK', 'MATK', 'DEF', 'MDEF', 'HP', 'SP'];
const validate = (data, norm, issues) => {
  const heroes = Object.entries(data.heroes || {});
  const total = Math.max(0, ...heroes.map(([, h]) => +(String(h.rosterPos || '').split('/')[1] || 0)));
  if (total && heroes.length < total) issues.push({ level: 'warn', code: 'roster-incomplete', expected: total, got: heroes.length });
  if ((data.roster || []).length) for (const r of data.roster) {
    const h = data.heroes[r.name];
    if (h && h.baseLv != null && r.baseLv !== h.baseLv) issues.push({ level: 'warn', code: 'roster-level-mismatch', hero: r.name, roster: r.baseLv, sheet: h.baseLv });
  }
  for (const [n, h] of heroes) {
    const tt = h.tabTimes || {};
    if (tt.attributes) {
      for (const k of REQUIRED_COMBAT) if (!(k in (h.combatStats || {}))) issues.push({ level: 'error', code: 'combat-stat-missing', hero: n, stat: k });
      for (const [a, v] of Object.entries(h.attributes || {})) if (v.total !== v.base + v.equip) issues.push({ level: 'info', code: 'attribute-total-differs', hero: n, attr: a, base: v.base, equip: v.equip, total: v.total, note: 'pode incluir buffs/passivas' });
    }
    if (tt.equipment) {
      for (const k of REQUIRED_NOPARTY) if (!(k in (h.statsWithoutPartyBuffs || {}))) issues.push({ level: 'error', code: 'noparty-stat-missing', hero: n, stat: k });
      const slots = (h.equipment || []).length;
      if (slots !== 10) issues.push({ level: 'warn', code: 'equipment-slot-count', hero: n, got: slots, expected: 10 });
      const p = (h.statsWithoutPartyBuffs || {})['⚡ Poder'];
      if (p != null && h.power != null && p !== h.power) issues.push({ level: 'info', code: 'power-header-vs-status', hero: n, header: h.power, status: p });
      const ns = h.statsWithoutPartyBuffs || {}, cs = h.combatStats || {};
      if (tt.attributes && typeof ns.HP === 'number' && typeof cs['HP máximo'] === 'number' && ns.HP > cs['HP máximo']) issues.push({ level: 'warn', code: 'hp-noparty-above-total', hero: n, noParty: ns.HP, total: cs['HP máximo'] });
    }
    if (tt.power && tt.equipment) {
      const worn = new Set((h.equipment || []).map((e) => e.item).filter(Boolean));
      for (const w of h.pieceWeights || []) if (!worn.has(w.item)) issues.push({ level: 'warn', code: 'piece-weight-not-worn', hero: n, item: w.item });
    }
    if (tt.skills && tt.evolution && h.loadoutSlots) {
      for (const sec of ['core', 'support', 'passive']) {
        const len = ((h.loadout || {})[sec] || []).length;
        if (len && h.loadoutSlots[sec] != null && len !== h.loadoutSlots[sec]) issues.push({ level: 'warn', code: 'loadout-slot-count', hero: n, section: sec, got: len, expected: h.loadoutSlots[sec] });
      }
    }
    if (tt.skills) {
      const nh = norm.heroes[n];
      for (const s of nh.skills) if (s.slots.length && !s.learned) issues.push({ level: 'error', code: 'equipped-skill-not-learned', hero: n, skill: s.name });
      const a = h.archetypes || {};
      const active = (a.options || []).find((o) => o.state === 'active');
      if (a.current && active && a.current.name !== active.name) issues.push({ level: 'warn', code: 'archetype-current-mismatch', hero: n, current: a.current.name, active: active.name });
    }
    if (tt.equipment) for (const inst of norm.items.instances.filter((i) => i.owner === n)) {
      const e = inst.eligibility[n];
      if (e && e.ok === false) issues.push({ level: 'warn', code: 'worn-item-ineligible', hero: n, item: inst.name, level: e.level, class: e.class });
    }
    for (const [k, raw] of Object.entries(h.approx || {})) issues.push({ level: 'info', code: 'approximate-number', hero: n, field: k, raw, value: h[k] });
  }
};

// ───────────── ponto de entrada ─────────────
const normalize = (captures) => {
  const sorted = captures.slice().sort((a, b) => String(a.meta.capturedAt).localeCompare(String(b.meta.capturedAt)));
  const data = sorted.reduce((acc, c) => RG.mergeCaptures(acc, upgrade(c)), null);
  data.coverage = RG.coverage(data);
  const issues = [];
  const heroes = {};
  for (const [n, h] of Object.entries(data.heroes || {})) {
    const { skills, loadout } = normalizeSkills(h, issues, n);
    const { skillTooltips, archetypeTooltips, skills: _s, loadout: _l, ...rest } = h;
    const archetypes = h.archetypes ? { ...h.archetypes, options: (h.archetypes.options || []).map((o) => ({ ...o, id: slug(o.name), tooltip: archetypeTooltips[o.name] || null })) } : null;
    heroes[n] = { ...rest, id: slug(n), skills, loadout, archetypes };
  }
  const norm = {
    meta: { schema: SCHEMA, normalizer: NORMALIZER_VERSION, generatedAt: new Date().toISOString(), sessions: data.meta.sessions || [{ capturedAt: data.meta.capturedAt, collector: data.meta.collector || data.meta.format, game: data.meta.game || null }] },
    account: data.account,
    roster: data.roster,
    heroes,
    items: null,
    equipmentPreviews: null,
    coverage: data.coverage,
  };
  norm.items = normalizeItems(data, issues);
  norm.equipmentPreviews = normalizePreviews(data);
  validate(data, norm, issues);
  const count = (lv) => issues.filter((i) => i.level === lv).length;
  norm.validation = { errors: count('error'), warnings: count('warn'), infos: count('info'), issues };
  return norm;
};

// formato 1 (coletor ≤1.x) → formato 2
const upgrade = (c) => {
  if (c.meta && c.meta.schema === 'ragnalizer.capture/2') return c;
  const at = c.meta.capturedAt;
  const heroes = {};
  for (const [n, h] of Object.entries(c.heroes || {})) {
    const { tabsCaptured, ...rest } = h;
    heroes[n] = { ...rest, tabTimes: Object.fromEntries((tabsCaptured || []).map((t) => [t, at])) };
  }
  const items = {};
  for (const [k, it] of Object.entries(c.items || {})) {
    const { cardSlots, gemSlots, refine, ...rest } = it;
    const sock = (s) => { const m = String(s || '').match(/^(\d+)\/(\d+)/); return m ? { used: +m[1], total: +m[2] } : undefined; };
    items[k] = { ...rest, ...(cardSlots ? { cards: sock(cardSlots) } : {}), ...(gemSlots ? { gems: sock(gemSlots) } : {}), ...(refine ? { refineBonuses: refine.map((t) => ({ at: +t.split(' ')[0], text: t.split(' ').slice(1).join(' ') })) } : {}) };
  }
  const inv = c.account && c.account.inventory;
  return {
    ...c,
    meta: { ...c.meta, schema: 'ragnalizer.capture/2', collector: `1 (format ${c.meta.format})`, upgradedFrom: c.meta.format },
    account: { ...c.account, ...(inv ? { inventory: { zeny: inv.zeny, bag: inv.bag, lupas: inv.lupas, capturedAt: at, tabs: { desconhecida: { capturedAt: at, rows: inv.text || [] } } } } : {}) },
    heroes, items, equipmentPreviews: c.equipmentPreviews || [],
  };
};

module.exports = { normalize, upgrade, parseSkillTooltip, mapLoadout, classEligible, similarity, slug, SCHEMA };
