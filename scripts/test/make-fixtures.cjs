#!/usr/bin/env node
// Gera fixtures ANONIMIZADAS a partir das capturas reais em data/ (que nunca vão para o git).
// Uso: node scripts/test/make-fixtures.cjs data/<captura-debug>.txt data/<captura>.json
// Troca nome da conta e nomes dos heróis por Conta/Heroi1..N; remove zeny e datas de obtenção.
'use strict';
const fs = require('fs');
const path = require('path');

const [txtFile, jsonFile] = process.argv.slice(2);
if (!txtFile || !jsonFile) { console.error('Uso: node make-fixtures.cjs captura.txt captura.json'); process.exit(1); }
const json = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
const names = Object.keys(json.heroes);
const map = new Map(names.map((n, i) => [n, `Heroi${i + 1}`]));
if (json.account && json.account.name) map.set(json.account.name, 'Conta');
// zeny da conta (como aparece na tela: "59.317.928") também identifica
const zenyStrings = [json.account && json.account.zeny, json.account && json.account.inventory && json.account.inventory.zeny]
  .filter((z) => z != null).map((z) => Math.round(z).toLocaleString('pt-BR'));
const anon = (s) => {
  let t = s;
  for (const [a, b] of map) t = t.replace(new RegExp(`(?<![\\p{L}])${a}(?![\\p{L}])`, 'gu'), b);
  for (const z of zenyStrings) t = t.split(z).join('0');
  return t
    .replace(/Item criado em [^"]*/g, 'Item criado em (removido)')
    .replace(/(\d+ cópias), criadas entre [^"]*/g, '$1, criadas entre (removido)');
};

// 1) abas da ficha e tooltips (linhas brutas) a partir do .txt de depuração
const txt = fs.readFileSync(txtFile, 'utf8').split('\n');
const heroTabs = [];
for (let k = 0; k < txt.length; k++) {
  const m = txt[k].match(/^### ficha-heroi: (.+?)( \[aba \d+\])?$/);
  if (!m) continue;
  const L = [];
  let j = k + 1;
  while (j < txt.length && txt[j] !== '' && !txt[j].startsWith('### ')) L.push(txt[j++]);
  heroTabs.push(L);
}
const tips = [];
let ctx = '';
const ts = txt.findIndex((l) => l.startsWith('## TOOLTIPS'));
for (let k = Math.max(0, ts); k < txt.length; k++) {
  const c = txt[k].match(/^### contexto: (.+)$/);
  if (c) { ctx = c[1].startsWith('(') ? '' : c[1]; continue; }
  if (!txt[k].startsWith('> ')) continue;
  const L = [txt[k].slice(2)];
  let j = k + 1;
  while (j < txt.length && txt[j] !== '') L.push(txt[j++]);
  tips.push({ ctx, lines: L });
}
const out = path.join(__dirname, 'fixtures');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'raw-snapshots.json'), anon(JSON.stringify({ heroTabs, tips }, null, 0)));

// 2) captura JSON (formato do coletor que a gerou)
const j2 = JSON.parse(anon(JSON.stringify(json)));
if (j2.account) { j2.account.zeny = null; if (j2.account.inventory) j2.account.inventory.zeny = null; }
for (const it of Object.values(j2.items || {})) { delete it.obtained; (it.variants || []).forEach((v) => delete v.obtained); }
j2.meta.url = 'https://example.invalid/play';
j2.meta.capturedAt = '2026-01-01T00:00:00.000Z'; // horário real da sessão não vai para o repo
fs.writeFileSync(path.join(out, 'capture-v1.json'), JSON.stringify(j2));
console.log(`fixtures: ${heroTabs.length} abas, ${tips.length} tooltips, ${names.length} heróis → ${out}`);
