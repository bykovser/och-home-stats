import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyShell } from '../lib/shell-classify.mjs';

const stats = () => ({ shellSearches: 0, shellReads: 0, shellWrites: 0 });
const run = (command) => {
  const s = stats();
  classifyShell(s, command);
  return s;
};

test('search commands count as searches', () => {
  for (const command of [
    'rg -n "openchamber" src',
    'grep -r foo .',
    'findstr /s foo *.*',
    'Select-String -Path app.log -Pattern error',
    'git grep -n "plugin.update"',
    'C:\\tools\\rg.exe pattern',
  ]) {
    assert.deepEqual(run(command), { shellSearches: 1, shellReads: 0, shellWrites: 0 }, command);
  }
});

test('read commands count as reads', () => {
  for (const command of ['cat package.json', 'Get-Content app.log', 'type notes.txt', 'head -n 20 file']) {
    assert.deepEqual(run(command), { shellSearches: 0, shellReads: 1, shellWrites: 0 }, command);
  }
});

test('write commands and redirects count as writes', () => {
  for (const command of [
    'Set-Content out.txt "x"',
    'Add-Content -Path out.txt -Value x',
    'Out-File -FilePath out.txt',
    'New-Item -ItemType Directory out',
    'rm -rf dist',
    'echo hi > out.txt',
    'node build.mjs >> build.log',
  ]) {
    assert.deepEqual(run(command), { shellSearches: 0, shellReads: 0, shellWrites: 1 }, command);
  }
});

test('a single command is split on separators and counted per segment', () => {
  assert.deepEqual(run('rg foo && Get-Content out.txt; Set-Content out.txt x'), {
    shellSearches: 1,
    shellReads: 1,
    shellWrites: 1,
  });
  assert.deepEqual(run('node build.mjs || rg "failed" build.log'), {
    shellSearches: 1,
    shellReads: 0,
    shellWrites: 0,
  });
});

test('redirection of stderr alone is not a write', () => {
  assert.deepEqual(run('node build.mjs 2>&1'), { shellSearches: 0, shellReads: 0, shellWrites: 0 });
});

test('command wrappers are stripped before the first word is read', () => {
  assert.deepEqual(run('powershell -Command "Get-Content app.log"'), {
    shellSearches: 0,
    shellReads: 1,
    shellWrites: 0,
  });
  assert.deepEqual(run('cmd /c "rg foo ."'), { shellSearches: 1, shellReads: 0, shellWrites: 0 });
});

test('empty input and unknown commands stay quiet', () => {
  assert.deepEqual(run(''), { shellSearches: 0, shellReads: 0, shellWrites: 0 });
  assert.deepEqual(run('   '), { shellSearches: 0, shellReads: 0, shellWrites: 0 });
  assert.deepEqual(run('node server.mjs'), { shellSearches: 0, shellReads: 0, shellWrites: 0 });
});

test('at most forty segments are inspected', () => {
  const command = Array.from({ length: 60 }, () => 'rg foo').join('; ');
  assert.equal(run(command).shellSearches, 40);
});
