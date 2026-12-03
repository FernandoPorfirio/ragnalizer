'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const RG = require('../console-capture.js');
const N = require('../lib/normalize.cjs');
const capV1 = require('./fixtures/capture-v1.json');
const raw = require('./fixtures/raw-snapshots.json');

test('tooltip de ataque vira propriedades estruturadas', () => {
  const fx = N.parseSkillTooltip(['Ataque', 'Neutro · Área · 3ª classe', '📏 Alcance: À DISTÂNCIA — sai de longe.',
    'Dano físico: 276% de FOR no nível 5 (base 180% +24%/nível) × 3 golpes.', 'Dano adicional: +30% do seu HP máx (o da ficha, sem buffs) somado ao golpe.',
    'Ignora 12% da DEF do alvo.', 'Recarga: 3s · 40 SP.', 'Neste herói (Nv 5)', '1.6M por golpe · 807k/s']);
  assert.equal(fx.element, 'Neutro');
  assert.equal(fx.range, 'À DISTÂNCIA');
  assert.deepEqual(fx.damage, { type: 'physical', pct: 276, attr: 'STR', atLevel: 5, basePct: 180, perLevelPct: 24, hits: 3 });
  assert.equal(fx.extraDamage[0].pct, 30);
  assert.equal(fx.ignoreDefPct, 12);
  assert.equal(fx.cooldownS, 3);
  assert.equal(fx.sp, 40);
  assert.deepEqual(fx.dps, { value: 807000, raw: '807k', approx: true });
  assert.ok(fx.raw.length > 0, 'texto original preservado');
});

test('tooltip de buff: escopo, uptime e modificadores por nível', () => {
  const fx = N.parseSkillTooltip(['Buff', 'Party', 'Transclasse', 'Alcance: PARTY — o efeito vale para o GRUPO INTEIRO.',
    'Dura 30s a cada 60s — os status abaixo valem 50% do tempo.', '• ATK% +5% por nível (nv 5: +25%) — aumenta todo o dano FÍSICO.']);
  assert.equal(fx.scope, 'party');
  assert.equal(fx.durationS, 30);
  assert.deepEqual(fx.uptime, { everyS: 60, pct: 50 });
  assert.deepEqual(fx.modifiers[0], { stat: 'ATK%', perLevel: 5, unit: '%', maxLevel: 5, atMax: 25, note: 'aumenta todo o dano FÍSICO.' });
  const pas = N.parseSkillTooltip(['Passiva', 'Transclasse', 'Passiva SEMPRE ativa (não precisa conjurar, vale só para este personagem):', '• Reflete dano +2,5% por nível (nv 10: +25%) — devolve.']);
  assert.equal(pas.alwaysOn, true);
  assert.equal(pas.scope, 'self');
  assert.equal(pas.modifiers[0].perLevel, 2.5);
});

test('loadout com nomes internos/inglês liga na árvore por id estável', () => {
  const norm = N.normalize([capV1]);
  const expect = {
    Heroi1: { 'LG KINGS GRACE': 'graca-do-rei', 'PA GOSPEL': 'canto-de-batalha', "Martyr's Reckoning": 'sacrificio' },
    Heroi2: { 'HP BASILICA': 'basilica', 'HP MEDITATIO': 'meditacao', 'Holy Mastery': 'maestria-sagrada' },
    Heroi3: { 'Focused Arrow Strike': 'tiro-certeiro', 'RA UNLIMIT': 'caminho-do-vento', 'Bow Mastery': 'maestria-com-arco' },
  };
  for (const [hero, map] of Object.entries(expect)) {
    const lo = norm.heroes[hero].loadout;
    const all = [...lo.core, ...lo.support, ...lo.passive];
    for (const [rawName, id] of Object.entries(map)) assert.equal(all.find((e) => e.rawName === rawName).skillId, id, `${hero}: ${rawName}`);
    const skill = norm.heroes[hero].skills.find((s) => s.id === Object.values(map)[0]);
    assert.ok(skill.aliases.includes(Object.keys(map)[0]), 'alias registrado na skill');
  }
  assert.equal(norm.validation.issues.filter((i) => i.code === 'loadout-unmatched').length, 0);
});

test('divergências tooltip × árvore ficam registradas, sem sobrescrever', () => {
  const norm = N.normalize([capV1]);
  const s = norm.heroes.Heroi1.skills.find((x) => x.id === 'disparo-perfurante');
  assert.equal(s.sp, 50, 'valor da árvore mantido');
  assert.equal(s.tooltip.sp, 40, 'valor do tooltip mantido');
  assert.deepEqual(s.divergences.find((d) => d.field === 'sp'), { field: 'sp', tree: 50, tooltip: 40 });
});

test('validação acusa MATK/MDEF ausentes na captura antiga', () => {
  const norm = N.normalize([capV1]);
  const miss = norm.validation.issues.filter((i) => i.code === 'combat-stat-missing').map((i) => i.stat);
  assert.ok(miss.includes('MATK') && miss.includes('MDEF'));
});

test('captura remontada com o parser atual passa nas validações de status', () => {
  const cur = RG.assemble({ heroTabs: raw.heroTabs.map((L, i) => [`${L[0]}|${i}`, { lines: L, at: Date.parse('2026-12-03T00:00:00Z') + i }]), winSnaps: [], tips: raw.tips.map((t) => ({ ...t, at: Date.parse('2026-12-03T00:00:00Z') })), meta: { schema: 'ragnalizer.capture/2', capturedAt: '2026-12-03T00:00:00.000Z' } });
  const norm = N.normalize([capV1, cur]);
  const errs = norm.validation.issues.filter((i) => i.level === 'error' && /stat-missing/.test(i.code));
  assert.deepEqual(errs, []);
  assert.equal(norm.meta.sessions.length, 2);
});

test('itens: definição separada de instância, com dono e elegibilidade', () => {
  const norm = N.normalize([capV1]);
  const worn = norm.items.instances.filter((i) => i.location.type === 'equipped');
  assert.ok(worn.length > 0);
  for (const i of worn) {
    assert.ok(norm.items.definitions[i.defId], `definição de ${i.name}`);
    assert.ok(i.owner);
    assert.ok(i.unknown.includes('refine') || i.refine != null, 'refino desconhecido marcado como ausente');
  }
  const def = Object.values(norm.items.definitions).find((d) => d.refineBonuses.length);
  assert.ok(def.refineBonuses[0].at > 0);
});

test('elegibilidade por classe', () => {
  const rg = { class: 'Royal Guard', classPath: ['Swordman', 'Crusader', 'High Swordman', 'Paladin', 'Royal Guard'] };
  assert.equal(N.classEligible('Todas as classes', rg), true);
  assert.equal(N.classEligible('★ Exclusivo: Ranger', rg), false);
  assert.equal(N.classEligible('Espadachim: Crusader → Paladin → Royal Guard', rg), true);
  assert.equal(N.classEligible('Espadachim (2ª classe ou superior)', rg), true);
  assert.equal(N.classEligible('Arqueiro: Hunter → Sniper → Ranger', rg), false);
  assert.equal(N.classEligible('Espadachim, Mago, Arqueiro, Ladrão, Mercador', rg), true);
  assert.equal(N.classEligible('Mago', rg), false);
});
