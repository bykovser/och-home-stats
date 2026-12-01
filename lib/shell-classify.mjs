// Shell commands hide the real work: rg/grep for searches, cat/Get-Content for
// reads, Set-Content/redirects for writes. Count the obvious ones, best effort.
// Kept apart from turns.mjs so the heuristics can be tested on their own.

const SHELL_SEARCH = /^(rg|ripgrep|grep|egrep|fgrep|findstr|select-string|fd|ag|ack)(\.exe)?$/;
const SHELL_READ = /^(cat|type|get-content|gc|head|tail|less|more|bat)(\.exe)?$/;
const SHELL_WRITE =
  /^(set-content|add-content|out-file|tee|new-item|copy-item|move-item|remove-item|del|erase|rm|mkdir|md|ren|rename-item)(\.exe)?$/;

export function classifyShell(stats, command) {
  if (typeof command !== 'string' || !command.trim()) return;
  const segments = command.split(/&&|\|\||[;|\n]/).slice(0, 40);
  for (const raw of segments) {
    let seg = raw.trim();
    if (!seg) continue;
    seg = seg.replace(/^(?:powershell(?:\.exe)?|pwsh|cmd(?:\.exe)?|bash|sh)\b\s*(?:[-/]\S+\s+)*["']?/i, '');
    seg = seg.replace(/["']$/, '');
    seg = seg.replace(/^\(|\)$/g, '').trim();
    if (!seg) continue;
    if (/^git\s+(?:grep|ls-files)\b/i.test(seg) || /^(?:rg|grep|findstr|select-string)\b/i.test(seg)) {
      stats.shellSearches += 1;
      continue;
    }
    const first = seg.split(/\s+/)[0].replace(/^["']|["']$/g, '').toLowerCase();
    const base = first.split(/[\\/]/).pop() || '';
    if (SHELL_SEARCH.test(base)) stats.shellSearches += 1;
    else if (SHELL_READ.test(base)) stats.shellReads += 1;
    else if (SHELL_WRITE.test(base)) stats.shellWrites += 1;
    if (/(^|[^<])>{1,2}\s*\S/.test(seg) && !/2>&1/.test(seg)) stats.shellWrites += 1;
  }
}
