#!/usr/bin/env node
/**
 * Remover em sequência (reteste b26) — mutações da guarda de herdeiro do "Remover".
 *
 * Cada mutação é uma troca textual exata em ficheiros do repositório. O executor:
 *   1. guarda os bytes originais;
 *   2. aplica a troca (contando as ocorrências: a mutação só é válida se mudar exatamente 1);
 *   3. corre a suíte inteira (vitest, relatório JSON);
 *   4. restaura os bytes originais (sempre, mesmo que a suíte falhe);
 *   5. grava o resultado por mutação: morta (≥1 teste falhou) ou sobrevivente.
 *
 * Uso (na raiz do repositório, depois de `npm ci`):
 *   node scripts/mutacoes-remover-sequencia.mjs              # todas as mutações
 *   node scripts/mutacoes-remover-sequencia.mjs B1c2 M2b     # só as indicadas
 *   node scripts/mutacoes-remover-sequencia.mjs --check      # só confere se cada padrão casa 1 vez (não corre testes)
 *   node scripts/mutacoes-remover-sequencia.mjs --out=resultado.json
 *
 * O resultado sai no stdout (resumo) e, com --out, num ficheiro JSON. Nenhuma mutação fica no
 * repositório: o script restaura os ficheiros antes de terminar.
 * Custo zero; sem rede; sem segredos.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const VITEST = join(ROOT, 'node_modules', 'vitest', 'vitest.mjs');
const JSON_OUT = join(ROOT, 'node_modules', '.cache', 'mutacoes-remover-sequencia-vitest.json');
const LIST = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'mutacoes-remover-sequencia.json'), 'utf8'));

const args = process.argv.slice(2);
const checkOnly = args.includes('--check');
const outFile = (args.find(arg => arg.startsWith('--out=')) ?? '').slice('--out='.length);
const only = args.filter(arg => !arg.startsWith('--'));
const selected = only.length ? LIST.filter(m => only.includes(m.id)) : LIST;

function apply(edit) {
  const full = join(ROOT, edit.file);
  const raw = readFileSync(full);
  const text = raw.toString('utf8');
  const crlf = text.includes('\r\n');
  const oldText = crlf ? edit.old.replace(/\n/g, '\r\n') : edit.old;
  const newText = crlf ? edit.new.replace(/\n/g, '\r\n') : edit.new;
  const count = text.split(oldText).length - 1;
  if (count !== 1) throw new Error(`${edit.file}: trecho esperado 1 vez, achado ${count}: ${JSON.stringify(edit.old.slice(0, 80))}`);
  writeFileSync(full, Buffer.from(text.replace(oldText, newText), 'utf8'));
}

if (checkOnly) {
  let bad = 0;
  for (const mutation of selected) {
    for (const edit of mutation.edits) {
      const text = readFileSync(join(ROOT, edit.file)).toString('utf8');
      const crlf = text.includes('\r\n');
      const oldText = crlf ? edit.old.replace(/\n/g, '\r\n') : edit.old;
      const count = text.split(oldText).length - 1;
      if (count !== 1) { bad += 1; console.log(`NAO CASA ${mutation.id} ${edit.file}: ${count}`); }
    }
  }
  console.log(bad === 0 ? `${selected.length} mutacoes: todos os padroes casam 1 vez` : `${bad} padroes nao casam`);
  process.exit(bad === 0 ? 0 : 1);
}

if (!existsSync(VITEST)) { console.error('vitest nao instalado: corre npm ci primeiro'); process.exit(2); }

const results = [];
for (const mutation of selected) {
  const backups = new Map();
  let entry;
  try {
    for (const edit of mutation.edits) {
      const full = join(ROOT, edit.file);
      if (!backups.has(full)) backups.set(full, readFileSync(full));
      apply(edit);
    }
    if (existsSync(JSON_OUT)) rmSync(JSON_OUT);
    let exitCode = 0;
    try {
      execFileSync(process.execPath, [VITEST, 'run', '--reporter=json', `--outputFile=${JSON_OUT}`], {
        cwd: ROOT, stdio: 'ignore', env: { ...process.env, CI: 'true', NO_COLOR: '1' }, timeout: 600_000,
      });
    } catch (error) {
      exitCode = error.status ?? 1;
    }
    const data = JSON.parse(readFileSync(JSON_OUT, 'utf8'));
    const failed = [];
    for (const suite of data.testResults) {
      const rel = relative(ROOT, suite.name).replace(/\\/g, '/');
      for (const assertion of suite.assertionResults ?? []) {
        if (assertion.status === 'failed') failed.push({ file: rel, test: assertion.fullName ?? assertion.title });
      }
    }
    const expected = mutation.expect ?? 'killed';
    const killed = data.numFailedTests > 0;
    entry = {
      id: mutation.id, what: mutation.what, files: [...new Set(mutation.edits.map(e => e.file))].sort(),
      expected, exitCode, total: data.numTotalTests, passed: data.numPassedTests, failedCount: data.numFailedTests, failed,
      verdict: killed ? 'killed' : (expected === 'equivalent' ? 'equivalent' : 'SURVIVED'),
      ok: killed ? expected === 'killed' : expected === 'equivalent',
      ...(mutation.reason ? { reason: mutation.reason } : {}),
    };
  } catch (error) {
    entry = { id: mutation.id, what: mutation.what, verdict: 'ERROR', ok: false, error: String(error?.message ?? error) };
  } finally {
    for (const [full, raw] of backups) writeFileSync(full, raw);
  }
  results.push(entry);
  const line = `${entry.ok ? 'OK ' : 'FALHA'} ${entry.id}: ${entry.verdict}${entry.failedCount !== undefined ? ` (${entry.failedCount} teste(s) falharam de ${entry.total})` : ''} — ${entry.what}`;
  console.log(line);
  for (const f of (entry.failed ?? []).slice(0, 4)) console.log(`      ${f.file} :: ${f.test.slice(0, 140)}`);
}
const killedN = results.filter(r => r.verdict === 'killed').length;
const equivN = results.filter(r => r.verdict === 'equivalent').length;
const survivedN = results.filter(r => r.verdict === 'SURVIVED').length;
const errorN = results.filter(r => r.verdict === 'ERROR').length;
console.log(`\nResumo: ${results.length} mutacoes | ${killedN} detetadas (mortas) | ${equivN} equivalentes | ${survivedN} sobreviveram | ${errorN} erros`);
if (outFile) writeFileSync(resolve(outFile), JSON.stringify(results, null, 2));
process.exit(survivedN === 0 && errorN === 0 ? 0 : 1);
