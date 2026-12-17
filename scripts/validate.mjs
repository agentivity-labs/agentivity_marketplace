// Checks every Template of a folder against the rules of the format, and says what to fix.
//   node scripts/validate.mjs [folder]        (default: ../agentivity_templates, or TEMPLATES_DIR)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateTemplate } from '../src/lib/format/validate-template.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const folder = path.resolve(process.argv[2] ?? (process.env.TEMPLATES_DIR || path.join(here, '..', '..', 'agentivity_templates')));
const files = fs.existsSync(folder) ? fs.readdirSync(folder).filter((f) => f.endsWith('.template.json')).sort() : [];

if (files.length === 0) {
  console.error(`No *.template.json file in ${folder}.`);
  process.exit(1);
}

let failed = 0;
for (const name of files) {
  const rawText = fs.readFileSync(path.join(folder, name), 'utf8');
  let file;
  try {
    file = JSON.parse(rawText);
  } catch (error) {
    console.log(`FAIL  ${name}\n      not JSON: ${error.message}`);
    failed += 1;
    continue;
  }
  const result = validateTemplate(file, { rawText });
  console.log(`${result.ok ? 'OK   ' : 'FAIL '} ${name}`);
  for (const p of result.problems) console.log(`      [${p.code}] ${p.message}`);
  for (const w of result.warnings) console.log(`      (warning) [${w.code}] ${w.message}`);
  if (!result.ok) failed += 1;
}
console.log(`\n${files.length - failed} of ${files.length} Templates are valid.`);
process.exit(failed === 0 ? 0 : 1);
