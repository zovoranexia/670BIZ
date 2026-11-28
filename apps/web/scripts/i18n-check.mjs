// Verifies every locale has exactly the same keys (and ICU placeholders) as English, for the
// public site (messages/*.json) and every backoffice module (messages/bo/<module>/*.json).
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../messages/', import.meta.url));
const LOCALES = ['en', 'pt', 'tet', 'id'];
const flat = (o, p = '') => Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' ? flat(v, p + k + '.') : [[p + k, v]]));
const holders = (s) => [...new Set([...String(s).matchAll(/\{(\w+)[,}]/g)].map((m) => m[1]))].sort().join(',');
const load = (f) => JSON.parse(readFileSync(f, 'utf8'));

const groups = [{ name: 'site', file: (l) => join(root, l + '.json') }];
const boDir = join(root, 'bo');
if (existsSync(boDir)) for (const m of readdirSync(boDir)) groups.push({ name: 'bo/' + m, file: (l) => join(boDir, m, l + '.json') });

let problems = 0;
for (const g of groups) {
  const en = Object.fromEntries(flat(load(g.file('en'))));
  for (const l of LOCALES.slice(1)) {
    const f = g.file(l);
    if (!existsSync(f)) { console.log(`MISSING ${g.name}/${l}`); problems++; continue; }
    const other = Object.fromEntries(flat(load(f)));
    for (const k of Object.keys(en)) {
      if (!(k in other)) { console.log(`${g.name}/${l}: missing key ${k}`); problems++; }
      else if (holders(en[k]) !== holders(other[k])) { console.log(`${g.name}/${l}: placeholder mismatch in ${k}`); problems++; }
      else if (typeof other[k] === 'string' && other[k] === '') { console.log(`${g.name}/${l}: empty value ${k}`); problems++; }
    }
    for (const k of Object.keys(other)) if (!(k in en)) { console.log(`${g.name}/${l}: extra key ${k}`); problems++; }
  }
}
console.log(problems ? `
${problems} i18n problem(s)` : 'i18n OK: all locales have identical keys');
process.exit(problems ? 1 : 0);
