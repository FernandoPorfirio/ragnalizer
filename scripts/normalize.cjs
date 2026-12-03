#!/usr/bin/env node
// Uso: node normalize.cjs captura1.json [captura2.json ...] [-o saida.json]
// Mescla as sessões (a mais recente vence, aba a aba), normaliza e valida.
'use strict';
const fs = require('fs');
const path = require('path');
const { normalize } = require('./lib/normalize.cjs');

const args = process.argv.slice(2);
const oi = args.indexOf('-o');
const out = oi >= 0 ? args.splice(oi, 2)[1] : null;
if (!args.length) {
  console.error('Uso: node normalize.cjs captura1.json [captura2.json ...] [-o saida.json]');
  process.exit(1);
}
const captures = args.map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));
const norm = normalize(captures);
const target = out || path.join(path.dirname(args[args.length - 1]), 'ragnalizer-normalized.json');
fs.writeFileSync(target, JSON.stringify(norm, null, 1));

const c = norm.coverage;
const icon = { done: '✔', partial: '◐', missing: '✗', 'n/a': '–' };
console.log(`Sessões: ${norm.meta.sessions.length} · heróis ${c.heroesOpened}/${c.totalHeroes} · itens ${norm.items.definitions ? Object.keys(norm.items.definitions).length : 0} · instâncias ${norm.items.instances.length} · prévias ${norm.equipmentPreviews.length}`);
for (const [n, h] of Object.entries(c.heroes)) {
  const tabs = Object.entries(h.tabs).map(([t, s]) => `${icon[s]}${t}`).join(' ');
  console.log(`  ${h.done.full ? '✔' : h.done.essential ? '◐' : '✗'} ${n.padEnd(10)} ${tabs} · skills ${h.allSkills.have}/${h.allSkills.total} · arquét. ${h.archetypes.have}/${h.archetypes.total} · itens ${h.equipment.have}/${h.equipment.total} · encaixes ${icon[h.sockets.status]}`);
}
console.log(`  ${icon[c.inventory.status]} Inventário: ${Object.entries(c.inventory.tabs).map(([t, s]) => `${icon[s]}${t}`).join(' ')}`);
const v = norm.validation;
console.log(`Validação: ${v.errors} erro(s) · ${v.warnings} aviso(s) · ${v.infos} nota(s)`);
const byCode = {};
v.issues.forEach((i) => { (byCode[`${i.level}:${i.code}`] ||= []).push(i); });
for (const [k, list] of Object.entries(byCode).sort()) {
  if (k.startsWith('info:')) { console.log(`  ${k} ×${list.length}`); continue; }
  console.log(`  ${k} ×${list.length}: ${list.slice(0, 4).map((i) => [i.hero, i.stat || i.item || i.rawName || i.section || ''].filter(Boolean).join(' ')).join(' | ')}`);
}
console.log(`→ ${target}`);
