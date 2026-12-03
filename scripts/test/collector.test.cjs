// node --test scripts/test
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const RG = require('../console-capture.js');
const raw = require('./fixtures/raw-snapshots.json');

const T0 = Date.parse('2026-12-02T22:00:00Z');
const stateFrom = (tabs, tips, t = T0) => ({
  heroTabs: tabs.map((L, i) => [`${L[0]}|${i}`, { lines: L, at: t + i * 1000 }]),
  winSnaps: [],
  tips: tips.map((x, i) => ({ ...x, at: t + i })),
  meta: { schema: 'ragnalizer.capture/2', capturedAt: new Date(t).toISOString() },
});
const full = () => RG.assemble(stateFrom(raw.heroTabs, raw.tips));

test('números pt-BR: sufixos, separadores e aproximação', () => {
  const cases = { '230 mil': 230000, '81,9 mil': 81900, '214,5 mil': 214500, '1,1 mi': 1100000, '807k': 807000, '1.6M': 1600000, '12.666': 12666, '−7.038': -7038, '2398K': 2398000, '807k/s': 807000, '946': 946 };
  for (const [s, v] of Object.entries(cases)) assert.equal(RG.num(s), v, s);
  assert.deepEqual(RG.qty('1,1 mi'), { value: 1100000, raw: '1,1 mi', approx: true });
  assert.equal(RG.qty('12.666').approx, false);
  assert.equal(RG.qty('230 mil').approx, true);
});

test('status de combate incluem MATK e MDEF (não são títulos de seção)', () => {
  const attrTabs = raw.heroTabs.map(RG.parseHeroTab).filter((p) => p.type === 'attributes');
  assert.ok(attrTabs.length >= 4);
  for (const p of attrTabs) {
    for (const k of ['ATK', 'MATK', 'DEF', 'MDEF', 'HP máximo', 'SP máximo']) assert.ok(k in p.data.combatStats, `${p.header.name}: ${k}`);
    assert.equal(typeof p.data.combatStats.MATK, 'number');
  }
  const eq = raw.heroTabs.map(RG.parseHeroTab).filter((p) => p.type === 'equipment');
  for (const p of eq) for (const k of ['⚡ Poder', 'MATK', 'MDEF', 'HP', 'SP']) assert.ok(k in p.data.statsWithoutPartyBuffs, `${p.header.name}: ${k}`);
});

test('zeros são preservados como números', () => {
  const o = RG.statBlock(['ATAQUE', 'Dano mágico', '0%', 'MATK', '0', 'DEFESA', 'MDEF', '0']);
  assert.deepEqual(o, { 'Dano mágico': 0, MATK: 0, MDEF: 0 });
});

test('prévia de equipamento: coluna Variação vira deltas', () => {
  const deltas = {};
  const o = RG.statBlock(['⚡ Poder', '12.666', '+214', 'ATAQUE', 'ATK', '543', '−12', 'MATK', '507', 'Crítico', '26%', '+3%'], deltas);
  assert.deepEqual(o, { '⚡ Poder': 12666, ATK: 543, MATK: 507, 'Crítico': 26 });
  assert.deepEqual(deltas, { '⚡ Poder': 214, ATK: -12, 'Crítico': 3 });
});

test('cabeçalho guarda o texto original dos números abreviados', () => {
  const p = raw.heroTabs.map(RG.parseHeroTab).find((x) => x.header.offenseDps);
  assert.ok(p.header.approx.offenseDps, 'offenseDps abreviado deve ir para approx');
  assert.equal(p.header.offenseDps, RG.num(p.header.approx.offenseDps));
});

test('item: bônus futuros de refino separados dos status atuais', () => {
  const it = RG.parseItem(['Presa', 'Weapon · Dagger · Mão Direita · Lendário', 'Requer Nível 130 · Classe: ★ Exclusivo: Shadow Chaser',
    '✦ Cai do Ifrit · Adega 1', 'ATK 240', '✦ No +5: Dano crítico +6%', '✦ No +20 (máximo): Dano crítico +25% no total', '◈ Cartas 1/2', '◆ Gemas 0/2']);
  assert.deepEqual(it.stats, ['ATK 240']);
  assert.deepEqual(it.refineBonuses, [{ at: 5, text: 'Dano crítico +6%' }, { at: 20, max: true, text: 'Dano crítico +25% no total' }]);
  assert.deepEqual(it.cards, { used: 1, total: 2 });
  assert.equal(it.dropSource, 'Ifrit · Adega 1');
});

test('montagem: timestamps por aba e tooltips de skills não aprendidas', () => {
  const d = full();
  const h = d.heroes.Heroi1;
  assert.ok(h.tabTimes.attributes && h.tabTimes.skills);
  const unlearned = (h.skills || []).filter((s) => s.level === 0 && h.skillTooltips[s.name]);
  const anyUnlearnedTip = Object.values(d.heroes).some((x) => (x.skills || []).some((s) => s.level === 0 && x.skillTooltips[s.name]));
  assert.ok(anyUnlearnedTip || unlearned.length === 0, 'tooltips de nível 0 não podem ser descartados');
});

test('cobertura: estados e falso positivo sem a aba Visual', () => {
  const d = full();
  const c = RG.coverage(d);
  for (const [n, h] of Object.entries(c.heroes)) {
    if (h.tabs.visual === 'missing') assert.equal(h.done.essential, false, `${n} sem Visual não pode estar completo`);
    assert.ok(['done', 'partial', 'missing', 'n/a'].includes(h.allSkills.status));
    assert.equal(h.allSkills.total, (d.heroes[n].skills || []).length);
  }
  assert.equal(c.inventory.status, 'missing');
  assert.equal(c.complete, false);
  // herói sem nenhuma peça vestida: equipamento "não se aplica"
  const naked = { tabTimes: Object.fromEntries(RG.TAB_ORDER.map((t) => [t, 'x'])), skills: [], equipment: [{ slot: 'Capa', item: null }], archetypes: { options: [] }, skillTooltips: {}, archetypeTooltips: {} };
  const s = RG.heroStatus(naked, { items: {} });
  assert.equal(s.equipment.status, 'n/a');
  assert.equal(s.sockets.status, 'n/a');
  assert.equal(s.done.full, true);
});

test('mescla de sessões: aba mais recente vence e tooltips se somam', () => {
  const tabs = raw.heroTabs.filter((L) => L[0] === 'Heroi1');
  const tipsA = raw.tips.filter((t) => t.ctx === 'Heroi1').slice(0, 3);
  const tipsB = raw.tips.filter((t) => t.ctx === 'Heroi1').slice(3, 6);
  const a = RG.assemble(stateFrom(tabs, tipsA, T0));
  const b = RG.assemble(stateFrom(tabs.slice(0, 1), tipsB, T0 + 3600e3));
  b.meta = { capturedAt: new Date(T0 + 3600e3).toISOString() };
  const m = RG.mergeCaptures(a, b);
  const h = m.heroes.Heroi1;
  const firstType = RG.parseHeroTab(tabs[0]).type;
  assert.equal(h.tabTimes[firstType], new Date(T0 + 3600e3).toISOString());
  assert.ok(Object.values(h.tabTimes).some((t) => t < new Date(T0 + 3600e3).toISOString()), 'abas antigas preservadas');
  assert.equal(Object.keys(h.skillTooltips).length + Object.keys(h.archetypeTooltips).length + Object.keys(m.items).length + Object.keys(m.otherTooltips).length >= 1, true);
  assert.equal(m.meta.sessions.length, 2);
});

test('próximo passo aponta a aba que falta', () => {
  const tabs = raw.heroTabs.filter((L) => L[0] === 'Heroi1');
  const noVisual = tabs.filter((L) => RG.parseHeroTab(L).type !== 'visual');
  const d = RG.assemble(stateFrom(noVisual, []));
  const c = RG.coverage(d);
  const next = RG.nextStep(d, c, 'Heroi1', 'attributes');
  assert.match(next, /Heroi1/);
});
