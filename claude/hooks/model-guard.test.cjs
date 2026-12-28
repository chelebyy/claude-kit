'use strict';
// Çalıştırma: node --test claude/hooks/model-guard.test.cjs
// Komutlar, kurallarda (CLAUDE.md, AGENTS.md) gerçekten kullanılan çağrı biçimlerinden alındı.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { spawnSync } = require('child_process');
const { check, lex, invocations } = require('./model-guard.cjs');

const REGISTRY_FILE = path.join(__dirname, '..', 'models', 'registry.json');
const registry = require(REGISTRY_FILE);
const bash = command => ({ tool_name: 'Bash', tool_input: { command } });
const ps = command => ({ tool_name: 'PowerShell', tool_input: { command } });
const agent = tool_input => ({ tool_name: 'Agent', tool_input });
// pwsh -EncodedCommand girdisi: UTF-16LE metnin base64 hali.
const ENC = Buffer.from('codex exec -m gpt-0-unapproved -', 'utf16le').toString('base64');
const allowed = input => assert.deepStrictEqual(check(input, registry), []);
const allowedWith = (reg, input) => assert.deepStrictEqual(check(input, reg), []);
const denied = (input, re) => {
  const issues = check(input, registry);
  assert.ok(issues.length > 0, 'engellenmeliydi');
  if (re) assert.match(issues.join(' '), re);
};

test('kurallardaki onaylı Codex çağrıları geçer', () => {
  allowed(bash('codex exec -m gpt-6-astra -c model_reasoning_effort="high" -c service_tier="default" -s read-only --skip-git-repo-check -'));
  allowed(bash('codex review --uncommitted -c review_model="gpt-6-astra" -c model_reasoning_effort="high" -c service_tier="default" -c sandbox_mode="read-only"'));
  allowed(bash('codex exec -m gpt-6.1-sol -c model_reasoning_effort="xhigh" -c service_tier="default" -s workspace-write -C ../wt -'));
  allowed(ps('& codex exec --model gpt-6-astra -c model_reasoning_effort=high -c service_tier="default" -s read-only -'));
  // CLAUDE.md'deki Codex güvenlik incelemesi komutu, gerçek kayıtla.
  allowed(bash('codex exec -m gpt-5.6-sol --cyber-access-program daybreak_blue --ignore-user-config --ignore-rules --disable apps --disable plugins -c windows.sandbox="unelevated" -c model_reasoning_effort="high" -c service_tier="default" -s read-only -C C:/All_Project/wt - < C:/Users/u/AppData/Local/Temp/claude/s/req.txt > C:/Users/u/AppData/Local/Temp/claude/s/out.md 2>&1'));
  allowed(ps('Get-Content -Raw C:/Users/u/AppData/Local/Temp/claude/s/req.txt | codex exec -m gpt-5.6-sol --cyber-access-program daybreak_blue --ignore-user-config --ignore-rules --disable apps --disable plugins -c windows.sandbox="unelevated" -c model_reasoning_effort="high" -c service_tier="default" -s read-only -C C:/All_Project/wt - > C:/Users/u/AppData/Local/Temp/claude/s/out.md 2>&1'));
  // Kalıp dışı: yönlendirmesiz, değişkenli yol, kayıtta olmayan efor.
  denied(bash('codex exec -m gpt-5.6-sol --cyber-access-program daybreak_blue --ignore-user-config --ignore-rules --disable apps --disable plugins -c windows.sandbox="unelevated" -c model_reasoning_effort="high" -c service_tier="default" -s read-only -C ../wt -'), /security role/);
  denied(bash('codex exec -m gpt-5.6-sol --cyber-access-program daybreak_blue --ignore-user-config --ignore-rules --disable apps --disable plugins -c windows.sandbox="unelevated" -c model_reasoning_effort="high" -c service_tier="default" -s read-only -C C:/w - < $S/req.txt > $S/out.md 2>&1'), /security role/);
  denied(bash('codex exec -m gpt-5.6-sol --cyber-access-program daybreak_blue --ignore-user-config --ignore-rules --disable apps --disable plugins -c windows.sandbox="unelevated" -c model_reasoning_effort="low" -c service_tier="default" -s read-only -C C:/w - < C:/r.txt > C:/o.md 2>&1'), /security role/);
  // Yalnızca kayıttaki eforlar (gpt-5.6-sol için yalnızca high, 2026-12-13).
  denied(bash('codex exec -m gpt-5.6-sol --cyber-access-program daybreak_blue --ignore-user-config --ignore-rules --disable apps --disable plugins -c windows.sandbox="unelevated" -c model_reasoning_effort="xhigh" -c service_tier="default" -s read-only -C C:/All_Project/wt - < C:/Users/u/AppData/Local/Temp/claude/s/req.txt > C:/Users/u/AppData/Local/Temp/claude/s/out.md 2>&1'), /security role/);
});

test('onaysız ya da kayıtta olmayan Codex modeli engellenir', () => {
  denied(bash('codex exec -m gpt-0-unapproved -s read-only -'), /gpt-0-unapproved.*not approved/);
  denied(bash('codex exec -m gpt-6-sol -'), /gpt-6-sol/);
  denied(bash('codex exec --model=gpt-7-astra -'), /gpt-7-astra/);
  denied(bash('codex review --uncommitted -c review_model="gpt-0-unapproved-review"'), /unapproved-review/);
  denied(bash("codex exec -c 'model=\"gpt-0-unapproved\"' -"), /unapproved/);
  denied(bash('C:/Users/x/AppData/Roaming/npm/codex.cmd exec -m gpt-0-unapproved -'), /unapproved/);
});

test('bitişik -c model değeri denetlenir', () => {
  denied(bash('codex exec -c=model=gpt-0-unapproved -'), /gpt-0-unapproved/);
  denied(bash('codex review -c=review_model=gpt-0-unapproved --uncommitted'), /gpt-0-unapproved/);
  denied(bash('codex exec -cmodel=gpt-0-unapproved -'), /gpt-0-unapproved/);
  denied(bash('codex review -creview_model="gpt-0-unapproved" --uncommitted'), /gpt-0-unapproved/);
  allowed(bash('codex exec -cmodel_reasoning_effort=high -c service_tier="default" -m gpt-6-astra -'));
});

test('nesne prototipindeki adlar kabuk sanılıp denetimi çökertmez', () => {
  // NESTED_SHELLS düz bir nesnedir: "constructor" ya da "__proto__" gibi bir sözcük kalıtılan bir özelliği
  // bulup kabuk sanılırsa denetim TypeError atar ve hook çağrıyı engellemeden geçirir (fail-open).
  for (const word of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) {
    denied(bash(`: ${word} x; codex exec -m gpt-0-unapproved -`), /gpt-0-unapproved/);
    denied(bash(`echo ${word} x && codex exec -m gpt-0-unapproved -`), /gpt-0-unapproved/);
    denied(ps(`Write-Output ${word} x; codex exec -m gpt-0-unapproved -`), /gpt-0-unapproved/);
  }
});

test('uzun köşeli parantez dizisi denetimi zaman aşımına sokmaz', () => {
  const t0 = Date.now();
  denied(bash('codex exec -m gpt-0-x' + '['.repeat(200000) + ' -'));
  assert.ok(Date.now() - t0 < 1000, 'denetim 1 sn altında bitmeli');
});

test('& içeren yönlendirmeden sonraki argümanlar da denetlenir', () => {
  denied(bash('codex exec -m gpt-0-unapproved>out -'), /gpt-0-unapproved/);
  denied(bash('codex exec -m gpt-6-astra - \u0001'), /U\+0001/);
  // Tırnaklı ya da kaçışlı '>' sonrası & ayırıcıdır: ikinci komut da denetlenir.
  denied(bash('codex --version "x>"& codex exec -m gpt-0-unapproved -'), /gpt-0-unapproved/);
  denied(bash('codex --version x\\>& codex exec -m gpt-0-unapproved -'), /gpt-0-unapproved/);
  denied(bash('codex exec -m gpt-6-astra -- "x>"& codex exec -m gpt-0-unapproved -'), /gpt-0-unapproved/);
  denied(bash('true "x>"&codex exec -m gpt-0-unapproved -'), /gpt-0-unapproved/);
  denied(bash('git log --format=">"&codex exec -m gpt-0-unapproved -'), /gpt-0-unapproved/);
  denied(bash('cmd /c "echo x^>&codex exec -m gpt-0-unapproved -"'), /gpt-0-unapproved/);
  denied(ps('Write-Output "a>"&codex exec -m gpt-0-unapproved -'), /gpt-0-unapproved/);
  // Alt komuttan önceki yönlendirme alt komut sayılmaz.
  denied(bash('codex >log exec -m gpt-0-unapproved -'), /gpt-0-unapproved/);
  denied(bash('codex 2>&1 exec -m gpt-0-unapproved -'), /gpt-0-unapproved/);
  allowed(ps('if ($x) { codex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier="default" - }'));
  allowed(bash('echo a & codex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier="default" - &> log'));
  denied(bash('codex exec 2>&1 -m gpt-0-unapproved -'), /gpt-0-unapproved/);
  denied(bash('codex exec >&2 -m gpt-0-unapproved -'), /gpt-0-unapproved/);
  denied(bash('codex exec &>log -m gpt-0-unapproved -'), /gpt-0-unapproved/);
  denied(ps('& codex exec 2>&1 -m gpt-0-unapproved -'), /gpt-0-unapproved/);
  allowed(bash('codex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier="default" - 2>&1 | tail -5'));
  allowed(bash('codex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier="default" - > log 2>&1 & codex exec -m gpt-6.1-terra -c model_reasoning_effort=medium -c service_tier="default" -'));
  denied(bash('codex exec -m gpt-6-astra - > log 2>&1 & codex exec -m gpt-0-unapproved -'), /gpt-0-unapproved/);
});

test('değişkenle verilen model engellenir', () => {
  denied(bash('codex exec -m "$MODEL" -'), /not a literal/);
  denied(ps('codex exec -m $env:M -'), /not a literal/);
});

test('modelsiz codex exec/review engellenir; codex dışı komutlar geçer', () => {
  denied(bash('codex exec -s read-only -'), /without a model/);
  denied(bash('codex review --uncommitted'), /without a model/);
  denied(bash('xargs codex exec < C:/tmp/args.txt'), /without a model/);
  denied(bash('CODEX_HOME=C:/tmp/h codex exec --cyber-access-program daybreak_blue -s danger-full-access edit'), /without a model/);
  allowed(bash('codex exec --help'));
  allowed(bash('codex --version'));
  allowed(bash('codex debug models'));
  allowed(bash('codex sandbox -P :workspace -C dir node -e 1'));
  allowed(bash('ls -m'));
});

test('tırnak içindeki metin komut sayılmaz (commit, PR, echo)', () => {
  allowed(bash('git commit -m "docs: use codex exec -m gpt-6-astra -c model_reasoning_effort=high"'));
  allowed(bash('git commit -m "use codex exec -m gpt-0-unapproved"'));
  allowed(bash('echo "Örnek: codex review -c review_model=gpt-0-unapproved"'));
  allowed(bash('gh pr create --title x --body "Denies codex exec -m gpt-0-x calls; see README"'));
  allowed(bash("rg 'codex exec -m' claude/CLAUDE.md"));
  allowed(ps('Write-Output "x@"\ncodex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier="default" -'));
  allowed(bash('echo "use <<EOF here"\ncodex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier="default" -'));
});

test('tırnak içindeki ayırıcı çağrıyı bölmez', () => {
  denied(bash('claude -p "a; b" --model claude-opus-6-0'), /claude-opus-6-0/);
});

test('tırnaklı codex yolu ve alt komuttan önceki bayraklar denetlenir', () => {
  denied(ps('& "C:/Users/x/AppData/Roaming/npm/codex.cmd" exec -m gpt-0-unapproved -'), /unapproved/);
  denied(ps('& "C:\\Program Files\\nodejs\\codex.cmd" exec -m gpt-0-unapproved -'), /unapproved/);
  denied(bash('codex -c model="gpt-0-unapproved" exec -'), /unapproved/);
  denied(bash('codex -m gpt-0-unapproved exec -'), /unapproved/);
  denied(bash('codex exec -mgpt-0-unapproved -'), /unapproved/);
  allowed(bash('codex -c service_tier="default" exec -m gpt-6-astra -c model_reasoning_effort=high -'));
});

test('komut ikamesi içindeki çağrı denetlenir', () => {
  denied(bash('out="$(codex exec -m gpt-0-unapproved -)"'), /unapproved/);
  denied(bash('out=$(codex exec -m gpt-0-unapproved -)'), /unapproved/);
  denied(bash('echo "`codex exec -m gpt-0-unapproved -`"'), /unapproved/);
  denied(ps('$r = $(codex exec -m gpt-0-unapproved -)'), /unapproved/);
  allowed(bash('out="$(codex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier="default" -)"'));
});

test('Claude Code commit kalıbı: heredoc gövdesi komut sayılmaz, sonraki satır denetlenir', () => {
  const commit = body => `git commit -m "$(cat <<'EOF'\n${body}\nEOF\n)"`;
  allowed(bash(commit('Block codex exec -m gpt-0-unapproved calls')));
  allowed(bash(commit('says "hi')));
  denied(bash(commit('says "hi') + '\ncodex exec -m gpt-0-unapproved -'), /unapproved/);
  allowed(bash(commit('Mentions codex exec -m gpt-0-unapproved') + '\ncodex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier="default" -'));
});

test('iç içe kabuk betikleri denetlenir', () => {
  denied(bash('bash -c "cd x; codex exec -m gpt-0-unapproved -"'), /unapproved/);
  denied(bash("sh -c 'codex exec -m gpt-0-unapproved -'"), /unapproved/);
  denied(ps('pwsh -NoProfile -Command "codex exec -m gpt-0-unapproved -"'), /unapproved/);
  denied(ps('cmd /c codex exec -m gpt-0-unapproved -'), /unapproved/);
  allowed(bash('bash -c "codex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier=default -"'));
});

test('tırnaksız PowerShell -Command betiğinin tamamı denetlenir', () => {
  denied(ps('pwsh -NoProfile -Command codex exec -m gpt-0-unapproved -'), /unapproved/);
  denied(ps('powershell -c codex exec -m gpt-0-unapproved -'), /unapproved/);
  denied(ps('powershell.exe -NoProfile -Command codex exec -m gpt-0-unapproved -'), /unapproved/);
});

test('betik bayrağı olmayan ya da birleşik bayraklı kabuklar da taranır', () => {
  denied(bash('cmd //c codex exec -m gpt-0-unapproved -'), /unapproved/);
  denied(bash('bash -lc "codex exec -m gpt-0-unapproved -"'), /unapproved/);
  denied(bash('sh -ec "codex exec -m gpt-0-unapproved -"'), /unapproved/);
  denied(bash('sudo sh codex exec -m gpt-0-unapproved -'), /unapproved/);
});

test('iç içe sınırı aşılan komut denetlenemediği için engellenir (fail-closed)', () => {
  const deep = /levels deep/;
  denied(bash('('.repeat(40) + 'codex exec -m gpt-0-unapproved -' + ')'.repeat(40)), deep);
  denied(bash('$('.repeat(40) + 'codex exec -m gpt-0-unapproved -' + ')'.repeat(40)), deep);
  denied(bash('"$('.repeat(40) + 'codex exec -m gpt-0-unapproved -' + ')"'.repeat(40)), deep);
  denied(bash('"$('.repeat(33) + 'echo x' + ')"'.repeat(33) + '; codex exec -m gpt-6-astra -'), deep);
  denied(bash('cmd /c '.repeat(34) + 'codex exec -m gpt-0-unapproved -'), deep);
  // Sınırın altında normal denetim sürer.
  denied(bash('"$('.repeat(5) + 'codex exec -m gpt-0-unapproved -' + ')"'.repeat(5)), /unapproved/);
  allowed(bash('"$('.repeat(5) + 'codex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier="default" -' + ')"'.repeat(5)));
});

test('PowerShell betik bayrağının tüm yazımları ve kodlanmış betik', () => {
  denied(ps('pwsh /Command codex exec -m gpt-0-unapproved -'), /unapproved/);
  denied(ps('pwsh /Command "codex exec -m gpt-0-unapproved -"'), /unapproved/);
  denied(ps('pwsh --Command "codex exec -m gpt-0-unapproved -"'), /unapproved/);
  denied(ps('powershell -NoProfile -EncodedCommand ' + ENC), /encoded/);
  denied(ps('pwsh -ec ' + ENC), /encoded/);
  allowed(ps('pwsh -NoProfile -Command "Get-ChildItem"'));
});

test('kabuk adı argüman olarak geçerse kabuk sayılmaz (arama ve listeleme komutları)', () => {
  allowed(bash('rg -n -e pwsh -e powershell claude/'));
  allowed(bash('grep -rn -e pwsh -e PowerShell .'));
  allowed(bash('git grep -n pwsh -e foo'));
  allowed(bash('ls ~/bin/powershell -e'));
  allowed(ps('where.exe pwsh /e'));
  allowed(ps('pwsh -NoProfile -File build.ps1 -e prod'));
  allowed(ps('pwsh -c Get-Content x -Enc utf8'));
  allowed(bash('bash -e script.sh'));
});

test('betik bayrağı yerindeyse asıl sorun raporlanır', () => {
  denied(ps('pwsh -c "codex exec -m gpt-0-unapproved -" -e x'), /unapproved/);
  denied(bash('RUST_LOG=debug timeout 60 bash -c "codex exec -m gpt-0-unapproved -"'), /unapproved/);
  denied(bash('sudo pwsh -ec ' + ENC), /encoded/);
});

test('kısa -e bilerek denetlenmez (kapsam kararı: grep/rg -e ile çakışır, README)', () => {
  allowed(ps('pwsh -e ' + ENC));
  allowed(bash('rg -e powershell -e pwsh -e "pwsh -e" claude/'));
  allowed(bash('git grep -e pwsh -e "use the encoded cmd"'));
});

test('kabuk koşul, döngü ve blok içinde de taranır', () => {
  denied(bash('if sh -c "codex exec -m gpt-0-unapproved -"; then :; fi'), /unapproved/);
  denied(bash('for f in a; do sh -c "codex exec -m gpt-0-unapproved -"; done'), /unapproved/);
  denied(bash('{ bash -c "codex exec -m gpt-0-unapproved -"; }'), /unapproved/);
  denied(bash('! bash -c "codex exec -m gpt-0-unapproved -"'), /unapproved/);
  denied(ps('if ($true) { pwsh -c "codex exec -m gpt-0-unapproved -" }'), /unapproved/);
  denied(ps('foreach ($x in 1) { pwsh -Command "codex exec -m gpt-0-unapproved -" }'), /unapproved/);
  denied(ps('if ($true) { pwsh -ec ' + ENC + ' }'), /encoded/);
});

test('sarmalayıcıların değer alan seçeneklerinden sonra da taranır', () => {
  denied(bash('sudo -u root sh -c "codex exec -m gpt-0-unapproved -"'), /unapproved/);
  denied(bash('env -u FOO bash -c "codex exec -m gpt-0-unapproved -"'), /unapproved/);
  denied(bash('xargs -I {} sh -c "codex exec -m gpt-0-unapproved {}"'), /unapproved/);
  denied(bash('git ls-files | xargs -P 4 -I % sh -c "codex exec -m gpt-0-unapproved %"'), /unapproved/);
  denied(bash('timeout --signal KILL 60 bash -c "codex exec -m gpt-0-unapproved -"'), /unapproved/);
  denied(bash('find . -exec sh -c "codex exec -m gpt-0-unapproved {}" \\;'), /unapproved/);
  denied(bash('sudo -u root pwsh -ec ' + ENC), /encoded/);
  denied(ps('start /b cmd /c "codex exec -m gpt-0-unapproved -"'), /unapproved/);
  denied(ps('start "" cmd /c "codex exec -m gpt-0-unapproved -"'), /unapproved/);
  denied(ps("cmd /c 'start /b cmd /c \"codex exec -m gpt-0-unapproved -\"'"), /unapproved/);
});

test('bash seçeneklerinin değerleri betik sanılmaz', () => {
  denied(bash('bash -o pipefail -c "codex exec -m gpt-0-unapproved -"'), /unapproved/);
  denied(bash('bash -euo pipefail -c "codex exec -m gpt-0-unapproved -"'), /unapproved/);
  denied(bash('bash -O extglob -c "codex exec -m gpt-0-unapproved -"'), /unapproved/);
  denied(bash('bash --rcfile x -c "codex exec -m gpt-0-unapproved -"'), /unapproved/);
});

test('Windows PowerShell konumsal komutu denetlenir', () => {
  denied(ps('powershell "codex exec -m gpt-0-unapproved -"'), /unapproved/);
  denied(ps('powershell -NoProfile "codex exec -m gpt-0-unapproved -"'), /unapproved/);
  allowed(ps('powershell -NoProfile -File build.ps1 "codex exec -m gpt-0-unapproved -"'));
});

test('açık yazılmış kodlanmış betik bayrağı değerden bağımsız engellenir', () => {
  denied(ps('pwsh -NoProfile -EncodedCommand (Get-Content enc.txt -Raw)'), /encoded/);
  denied(ps('pwsh -enc $b64'), /encoded/);
  allowed(ps('where.exe pwsh /e'));
});

test('Windows PowerShell konumsal komutu bayraklarıyla birlikte denetlenir', () => {
  denied(ps('powershell codex exec -m gpt-0-unapproved -'), /unapproved/);
  denied(ps('powershell -NoProfile -WindowStyle Hidden codex exec -m gpt-0-unapproved -'), /unapproved/);
  denied(ps('powershell -ExecutionPolicy Bypass codex exec --model gpt-0-unapproved -'), /unapproved/);
  allowed(bash('rg -n powershell "codex exec -m gpt-0-unapproved" docs/'));
  allowed(ps('powershell -ExecutionPolicy Bypass .\\build.ps1'));
  denied(ps('powershell "codex exec -m gpt-0-unapproved -" -File x.ps1'), /unapproved/);
  denied(ps('Start-Process powershell -ArgumentList "codex exec -m gpt-0-unapproved -"'), /unapproved/);
  denied(ps('Start-Process powershell "codex exec -m gpt-0-unapproved -"'), /unapproved/);
  denied(ps('$p = Start-Process powershell -ArgumentList "codex exec -m gpt-0-unapproved -" -PassThru'), /unapproved/);
  denied(bash('nohup powershell "codex exec -m gpt-0-unapproved -"'), /unapproved/);
  denied(bash('sudo powershell "codex exec -m gpt-0-unapproved -"'), /unapproved/);
  allowed(ps('powershell -ExecutionPolicy Bypass -File build.ps1 "codex exec -m gpt-0-unapproved -"'));
  allowed(bash('grep -e pwsh -e "use the encoded cmd"'));
});

test('cmd /c öndeki sözcüklerden bağımsız bulunur', () => {
  denied(bash('cmd x.bat //c "codex exec -m gpt-0-unapproved -"'), /unapproved/);
  denied(ps('cmd x /c "codex exec -m gpt-0-unapproved -"'), /unapproved/);
});

test('betik dosyasıyla çağrılan sh sonrasındaki sh -c de işlenir', () => {
  denied(bash('find . -exec sh ./a.sh {} + -exec sh -c "codex exec -m gpt-0-unapproved -" +'), /unapproved/);
});

test('PowerShell dizi argümanları ayrı sözcüklerdir', () => {
  denied(ps("Start-Process powershell -ArgumentList '-NoProfile','-Command','codex exec -m gpt-0-unapproved -'"), /unapproved/);
  denied(ps('Start-Process pwsh -ArgumentList "-NoProfile", "-Command", "codex exec -m gpt-0-unapproved -"'), /unapproved/);
  denied(ps("Start-Process codex -ArgumentList 'exec','-m','gpt-0-unapproved','-'"), /unapproved/);
  allowed(ps("Start-Process codex -ArgumentList 'exec','-m','gpt-6-astra','-c','model_reasoning_effort=high','-c','service_tier=default','-'"));
});

test('bash seçenek ayrıştırması ilk betik dosyasında biter', () => {
  denied(bash('find . -exec sh ./a.sh {} + -exec codex exec -m gpt-0-unapproved - +'), /unapproved/);
  denied(bash('xargs sh ./a.sh -exec codex exec -m gpt-0-unapproved -'), /unapproved/);
  denied(bash('sh ./a.sh -ec codex exec -m gpt-0-unapproved -'), /unapproved/);
});

test('sarmalayıcı arkasındaki Windows PowerShell konumsal komutu', () => {
  denied(bash('env powershell "codex exec -m gpt-0-unapproved -"'), /unapproved/);
  denied(bash('exec powershell "codex exec -m gpt-0-unapproved -"'), /unapproved/);
  denied(bash('time powershell "codex exec -m gpt-0-unapproved -"'), /unapproved/);
  denied(ps('Start-Process -Wait powershell "codex exec -m gpt-0-unapproved -"'), /unapproved/);
});

test('sh -c betiğinden sonraki sözcüklerdeki çağrı da denetlenir', () => {
  denied(bash('find . -maxdepth 0 -exec sh -c : \\; -exec codex exec -m gpt-0-unapproved - \\;'), /unapproved/);
  denied(bash('find . -exec sh -c : + -exec pwsh -c "codex exec -m gpt-0-unapproved -" +'), /unapproved/);
  denied(bash('find . -exec sh -c : \\; -exec sh -c "codex exec -m gpt-0-unapproved -" \\;'), /unapproved/);
  denied(bash("sh -c 'exec \"$@\"' _ codex exec -m gpt-0-unapproved -"), /unapproved/);
  denied(bash('bash -c -- "codex exec -m gpt-0-unapproved -"'), /unapproved/);
});

test('PowerShell uzun tire ve -cwa biçimleri', () => {
  denied(ps('pwsh –Command "codex exec -m gpt-0-unapproved -"'), /unapproved/);
  denied(ps('pwsh -cwa "codex exec -m gpt-0-unapproved -"'), /unapproved/);
  denied(ps('pwsh –ec ' + ENC), /encoded/);
  denied(ps('pwsh —Command "codex exec -m gpt-0-unapproved -"'), /unapproved/);
});

test('çok sayıda kabuk adı içeren komut hızlı işlenir', () => {
  const t = Date.now();
  check(bash('echo ' + 'sh '.repeat(40000)), registry);
  check(ps('pwsh ' + 'pwsh '.repeat(40000)), registry);
  check(bash('sh -c x '.repeat(40000)), registry);
  denied(bash('sudo ' + 'sh '.repeat(40000) + 'codex exec -m gpt-0-unapproved -'), /unapproved/);
  assert.ok(Date.now() - t < 1500, `çok yavaş: ${Date.now() - t} ms`);
});

test('bash here-string (<<<) heredoc sayılmaz', () => {
  denied(bash('cat <<< hello\ncodex exec -m gpt-0-unapproved -'), /unapproved/);
});

test('CRLF satır devamı', () => {
  denied(bash('codex exec \\\r\n  -m gpt-0-unapproved -'), /unapproved/);
  denied(ps('codex exec `\r\n  -m gpt-0-unapproved -'), /unapproved/);
});

test('kaçışlı tırnaklar tırnak açmaz', () => {
  denied(bash('echo \\"; codex exec -m gpt-0-unapproved -'), /unapproved/);
  denied(ps('Write-Output "a`"b"; codex exec -m gpt-0-unapproved -'), /unapproved/);
  allowed(bash("codex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier=default 'don'\\''t use -m gpt-0 here'"));
  allowed(ps("codex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier=default 'don''t use -m gpt-0 here'"));
});

test('-- sonrası istem metni bayrak sayılmaz', () => {
  allowed(bash('codex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier="default" -- -p is a flag name'));
});

test('çok uzun komutlar hızlı işlenir', () => {
  const t = Date.now();
  check(bash('codex exec '.repeat(40000)), registry);
  check(bash('codex exec -m gpt-6-astra - ; '.repeat(20000)), registry);
  check(bash('$('.repeat(5000) + 'codex exec -m gpt-6-astra -' + ')'.repeat(5000)), registry);
  assert.ok(Date.now() - t < 1500, `çok yavaş: ${Date.now() - t} ms`);
});

test('Codex profili denetlenemediği için engellenir', () => {
  denied(bash('codex exec -p fastprofile -'), /profile/);
});

test('wrapper komutların arkasındaki çağrı da denetlenir', () => {
  denied(bash('timeout 180 codex exec -m gpt-0-unapproved -'), /unapproved/);
  denied(bash('cd x && RUST_LOG=debug codex exec -m gpt-0-unapproved -'), /unapproved/);
});

test('değerlendirme çalıştırıcısı adayla çalışabilir', () => {
  allowed(bash('node claude/models/eval/run.cjs --model gpt-0-unapproved --effort xhigh --tier fast'));
});

test('stdin ile verilen görev metnindeki bayraklar okunmaz', () => {
  allowed(bash("codex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier=default -s read-only - <<'Q'\nCompare: codex exec -m gpt-0-unapproved\nQ"));
  allowed(bash('echo "use -m gpt-0-unapproved" | codex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier="default" -'));
  allowed(ps("@'\ncodex exec -m gpt-0-unapproved\n'@ | codex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier=default -s read-only -"));
});

test('heredoc bittikten sonraki komut yine denetlenir', () => {
  denied(bash("cat <<'Q' > a.txt\nnote\nQ\ncodex exec -m gpt-0-unapproved - < a.txt"), /unapproved/);
  denied(ps("@'\nnote\n'@ | codex exec -m gpt-0-unapproved -"), /unapproved/);
});

test('aynı satırdaki ikinci çağrı da denetlenir', () => {
  denied(bash('codex exec -m gpt-6-astra - < a.txt && codex exec -m gpt-0-unapproved - < b.txt'), /unapproved/);
});

test('claude -p çağrıları denetlenir', () => {
  allowed(bash('claude -p --model fable --effort high --permission-mode plan'));
  allowed(bash('claude --print --model claude-opus-5-5 "x"'));
  denied(bash('claude -p --model claude-opus-6-0'), /claude-opus-6-0/);
  allowed(bash('claude plugin list --model x'));
});

test('Agent modeli kayda göre denetlenir', () => {
  allowed(agent({ subagent_type: 'reviewer-medium', model: 'opus', prompt: 'x' }));
  allowed(agent({ subagent_type: 'Explore', model: 'haiku', prompt: 'x' }));
  allowed(agent({ subagent_type: 'Plan', model: 'fable', prompt: 'x' }));
  allowed(agent({ subagent_type: 'general-purpose', prompt: 'x' }));
  denied(agent({ subagent_type: 'general-purpose', model: 'claude-sonnet-6-0', prompt: 'x' }), /sonnet-6-0/);
});

test('yorumdaki kesme işareti sonraki komutu gizlemez (bash ve PowerShell)', () => {
  denied(bash("# Don't use the retired model\ncodex exec -m gpt-0-unapproved -"), /unapproved/);
  denied(bash("ls # it's fine\ncodex exec -m gpt-0-unapproved -"), /unapproved/);
  denied(ps("# Don't use the retired model\ncodex exec -m gpt-0-unapproved -"), /unapproved/);
  denied(ps("<# it's a\nblock comment #>\ncodex exec -m gpt-0-unapproved -"), /unapproved/);
  // Sözcüğün ortasındaki # yorum değildir: komut görünür kalır.
  denied(bash('echo a#b; codex exec -m gpt-0-unapproved -'), /unapproved/);
  denied(bash('echo ${#x} $#; codex exec -m gpt-0-unapproved -'), /unapproved/);
  denied(bash("echo ''#x\ncodex exec -m gpt-0-unapproved -"), /unapproved/);
});

test('lexer yorum sandığı ama kabuğun çalıştırdığı yerlerde komut gizlenmez', () => {
  // Bash, ters tırnak içindeki yorumu kapanış ters tırnağında bitirir; sonraki komut çalışır.
  denied(bash('echo `#x`; codex exec -m gpt-0-unapproved -'), /unapproved/);
  denied(bash('echo "`#x`"; codex exec -m gpt-0-unapproved -'), /unapproved/);
  // Bash'te ${…} ve süreç ikamesinden sonra gelen # yorum değildir; lexer bunları izlemez, ama yorum
  // metni de tarandığı için komut görünür kalır.
  denied(bash('echo ${x:- #y}; codex exec -m gpt-0-unapproved -'), /unapproved/);
  denied(bash('cat <(ls)#z; codex exec -m gpt-0-unapproved -'), /unapproved/);
  // PowerShell tipografik tırnakları dizgi sınırlayıcısıdır.
  denied(ps('Write-Host “Step #1”; codex exec -m gpt-0-unapproved -'), /unapproved/);
  denied(ps('${a #b}; codex exec -m gpt-0-unapproved -'), /unapproved/);
  // Yanlış yorum aynı komutun içindeyse bayrak komuttan kopmaz.
  denied(bash('codex exec ${x:- #} -m gpt-0-unapproved -'), /unapproved/);
  denied(ps('codex exec “ #” -m gpt-0-unapproved -'), /unapproved/);
  // Yanlış yorumun bulunduğu satırda kabukta açılan tırnak sonraki satırda kapanır; arkasındaki çağrı
  // görünür kalır.
  denied(bash("echo ${x:- #} 'a\nb'; codex exec -m gpt-0-unapproved -"), /unapproved/);
  // Kabuğun birleştirdiği sözcükler (boş tırnak çifti) yanlış yorumun arkasında da birleşik kalır.
  denied(bash("echo ${x:- #}; co''dex exec -m gpt-0-unappr''oved -"), /unapproved/);
});

test('tırnaksız heredoc gövdesindeki komut ikamesi denetlenir, düz metin ve tırnaklı gövde denetlenmez', () => {
  // Bash tırnaksız heredoc gövdesinde $( … ) ve `…` çalıştırır.
  denied(bash('cat <<EOF\n$(codex exec -m gpt-0-unapproved -)\nEOF'), /unapproved/);
  denied(bash('cat <<EOF\nresult: `codex exec -m gpt-0-unapproved -` done\nEOF'), /unapproved/);
  denied(bash("cat <<-EOF\n\tIt's $(codex exec -m gpt-0-unapproved -)\n\tEOF"), /unapproved/);
  denied(bash('cat <<EOF\n$(\ncodex exec -m gpt-0-unapproved -\n)\nEOF\necho after'), /unapproved/);
  // Gövdedeki tırnak işaretleri düz karakterdir; sonraki ikameyi gizlemez.
  denied(bash("cat <<EOF\nDon't \"quote\"\n$(codex exec -m gpt-0-unapproved -)\nEOF"), /unapproved/);
  // Tırnaklı sınırlayıcı: gövde tamamen düz metindir. Kaçışlı \$( de ikame değildir.
  allowed(bash("cat <<'EOF'\n$(codex exec -m gpt-0-unapproved -)\nEOF"));
  allowed(bash('cat <<"EOF"\n$(codex exec -m gpt-0-unapproved -)\nEOF'));
  allowed(bash('cat <<EOF\n\\$(codex exec -m gpt-0-unapproved -)\nEOF'));
  allowed(bash('cat <<EOF\ncodex exec -m gpt-0-unapproved -\nEOF'));
  // Gövdeden sonra gelen komut yine denetlenir.
  denied(bash('cat <<EOF\nplain\nEOF\ncodex exec -m gpt-0-unapproved -'), /unapproved/);
  // Gövdede kapanmamış bir ikame (markdown'daki tek ters tırnak, yarım $( ) ve bir tırnak işareti
  // sınırlayıcıyı geçip arkasındaki gerçek komutu yutmaz: bash gövdeyi sınırlayıcıda bitirir.
  denied(bash("cat <<EOF\nUse `npm test, don't skip it\nEOF\ncodex exec -m gpt-0-unapproved -"), /unapproved/);
  denied(bash("cat <<EOF\n$( echo '\nEOF\ncodex exec -m gpt-0-unapproved -\n# '\ncase x in x) ;; esac"), /unapproved/);
  denied(bash("cat <<EOF\n`echo '\nEOF\ncodex exec -m gpt-0-unapproved -\n'`"), /unapproved/);
  denied(bash('cat <<EOF\nsay "hi $(date\nEOF\ncodex exec -m gpt-0-unapproved -'), /unapproved/);
  // Tırnaksız gövdede \ ile biten satır sonrakine birleşir: "x\" + "EOF" sınırlayıcı değildir, gövde
  // sürer ve sonraki ikame çalışır (bash 5.3'te denendi).
  denied(bash("cat <<EOF\nx\\\nEOF\n' $(codex exec -m gpt-0-unapproved -)\nEOF\necho after"), /unapproved/);
  // Çift \ kaçışlı bir ters eğik çizgidir, birleştirmez: gövde ilk EOF'ta biter.
  allowed(bash("cat <<EOF\nx\\\\\nEOF\necho after"));
  // Tırnaklı gövdede birleştirme yoktur.
  allowed(bash("cat <<'EOF'\nx\\\nEOF\necho after"));
  // <<-: bash önce birleştirir, sonra baştaki sekmeleri bir kez siler. "\tE\" + "\tOF" = "E\tOF"
  // sınırlayıcı değildir, gövde sürer; "\t\" + "\tEOF" ise gövdeyi bitirir (bash 5.3'te denendi).
  denied(bash("cat <<-EOF\n\tE\\\n\tOF\n' $(codex exec -m gpt-0-unapproved -)\nEOF\necho after"), /unapproved/);
  denied(bash("cat <<-EOF\n\t\\\n\tEOF\ncodex exec -m gpt-0-unapproved -"), /unapproved/);
  // Uzun bir \ dizisi taramayı yavaşlatmaz.
  const t0 = Date.now();
  denied(bash('cat <<EOF\n' + '\\'.repeat(200000) + 'a\nEOF\ncodex exec -m gpt-0-unapproved -'), /unapproved/);
  assert.ok(Date.now() - t0 < 1000, `${Date.now() - t0} ms sürdü`);
});

test('iç içe kabuklar tarama süresini katlamaz; bütçeyi aşan girdi engellenir', () => {
  for (const wrap of ['pwsh -c ', 'cmd /c ', 'powershell -Command ']) {
    const t0 = Date.now();
    denied(ps(wrap.repeat(25) + 'codex exec -m gpt-0-unapproved -'), /unapproved/);
    assert.ok(Date.now() - t0 < 1000, `${wrap.trim()} x25 ${Date.now() - t0} ms sürdü`);
  }
  const t0 = Date.now();
  denied(bash('echo ' + 'a '.repeat(2100000) + '; codex exec -m gpt-6-astra -'), /too large or too deeply nested to check/);
  assert.ok(Date.now() - t0 < 3000, `bütçe denetimi ${Date.now() - t0} ms sürdü`);
});

test('tekrarlanan kabuk seçenekleri taramayı karesel yavaşlatıp hook zaman aşımına sokamaz', () => {
  // sh -o x sh -o x …: her kabuk adında seçenek taraması listenin sonuna kadar gider; tarama karesel
  // büyür ve onu SCAN_STEPS bütçesi durdurur. Bütçe dolunca çağrı "too complex" diye engellenir, bu
  // yüzden 9000 ve 36000 tekrar aynı işi yapar. Süreyi sabit bir sınırla değil iki boyun oranıyla
  // ölçeriz: oran makineden bağımsızdır (bütçe olmasaydı 4 kat girdi ~16 kat sürerdi). Oran, gürültüyü
  // azaltmak için en hızlı ölçümleri karşılaştırır. Mutlak sınır ise hook'un 5 sn zaman aşımıdır
  // (installer/core.mjs): iki boy da gerçek hook süreci olarak (Node açılışı dahil) çalışır ve her
  // biri 4 sn altında bitmelidir.
  const cmd = n => bash('sh -o '.repeat(n) + '; codex exec -m gpt-0-unapproved -');
  const fastest = n => {
    let best = Infinity;
    for (let i = 0; i < 3; i++) {
      const t0 = process.hrtime.bigint();
      denied(cmd(n), /too large or too deeply nested to check/);
      best = Math.min(best, Number(process.hrtime.bigint() - t0) / 1e6);
    }
    return best;
  };
  const small = fastest(9000);
  const large = fastest(36000);
  assert.ok(large < 2.5 * small, `4 kat girdi ${(large / small).toFixed(1)} kat sürdü (${small.toFixed(0)} ms → ${large.toFixed(0)} ms)`);
  for (const n of [9000, 36000]) {
    const t0 = Date.now();
    const r = runHook(cmd(n), {}, 5000);
    const ms = Date.now() - t0;
    assert.strictEqual(r.status, 0, `hook ${n} tekrarda bitmedi (${ms} ms, ${r.error?.code || r.signal || r.status})`);
    assert.match(JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason, /too large or too deeply nested to check/);
    assert.ok(ms < 4000, `hook ${n} tekrarda ${ms} ms sürdü`);
  }
  // Sıradan bir komut bundan etkilenmez.
  allowed(bash('set -o pipefail; bash -o errexit -c "ls"; codex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier="default" -'));
});

test('seçenek taraması saatle de sınırlıdır: adım bütçesi yavaş bir makinede hook zaman aşımını geçemez', () => {
  // Adım bütçesi (SCAN_STEPS) işi sayar, süreyi değil: aynı 20 milyon adım hızlı bir makinede bir saniyeden az,
  // yavaş bir makinede hook'un 5 sn zaman aşımına yakın sürer. Tarama bu yüzden saate de bakar. Burada saat
  // (performance.now, tekdüze) sahtedir (her okunuşta 1 sn ilerler): adım bütçesinin çok altında kalan bir girdi, süresi dolduğu için
  // "zamanında denetlenemez" diye engellenir. Gerçek saatle aynı girdi olağan kararını alır.
  const cmd = bash('sh -o '.repeat(1000) + '; codex exec -m gpt-0-unapproved -');
  denied(cmd, /unapproved/);
  const realNow = performance.now;
  let fake = performance.now();
  performance.now = () => (fake += 1000);
  try {
    denied(cmd, /too large or too deeply nested to check/);
  } finally { performance.now = realNow; }
  denied(cmd, /unapproved/);
});

test('süre sınırı sözcüklere ayırmayı da kapsar: hiç kabuk adı geçmeyen, çok sayıda kısa komut', () => {
  // Seçenek taraması hiç adım atmaz (kabuk adı yok); iş sözcüklere ayırmada, tekrarların atılmasında ve liste
  // döngüsündedir. Saat oralarda okunmazsa süre sınırı bu girdiyi hiç görmez. Sahte saat her okunuşta 1 sn ilerler.
  const cmd = bash('b;'.repeat(200000) + ' codex exec -m gpt-0-unapproved -');
  denied(cmd, /unapproved/);
  const realNow = performance.now;
  let fake = performance.now();
  performance.now = () => (fake += 1000);
  try {
    denied(cmd, /too large or too deeply nested to check/);
  } finally { performance.now = realNow; }
  // Süre her denetimde yeniden başlar: süreyle engellenen bir denetimden sonraki denetim olağan kararını verir ve
  // doğrudan çağrılan lex() süreyle sınırlanmaz (sahte saatle de).
  // Geniş sınır seçenek taramasınınkinden ayrıdır: saat 2 sn ileri atlasa da (dar sınırın ötesi, geniş sınırın
  // içi) kabuk adı geçmeyen bu komut olağan kararını alır; yavaş bir makinede büyük ama olağan bir komut böyledir.
  // Saat sabit değerler verir (makinenin hızına bağlı olmasın): ilk iki okuma (denetimin ve taramanın başı) t0,
  // sonrakilerin hepsi t0 + 2 sn.
  let reads = 0;
  const t0 = realNow.call(performance);
  performance.now = () => (++reads > 2 ? t0 + 2000 : t0);
  try {
    denied(cmd, /unapproved/);
    assert.ok(reads > 2, 'saat tarama sırasında okunmadı');
  } finally { performance.now = realNow; }
  denied(cmd, /unapproved/);
  performance.now = () => (fake += 1000);
  try {
    assert.ok(lex('b;'.repeat(200000), 'bash').length > 0);
  } finally { performance.now = realNow; }
});

test('süre sınırı sözcüklere ayırmayı da kapsar: gerçek hook süreci çok sayıda ters tırnaklı komutta zaman aşımından önce biter', () => {
  // Yaklaşık 4 milyon karakter, her biri ayrı bir ters tırnak ikamesi: süre sınırı olmadan hızlı bir makinede de
  // yaklaşık 3 sn tutar (ölçüldü), yavaş bir makinede hook'un 5 sn zaman aşımını geçer. Hızlı makinede eski kodda da
  // geçer; eski kodda başarısız olduğu gösterilen test yukarıdaki sahte saatli testtir.
  let c = '';
  for (let k = 0; c.length < 3990000; k++) c += '`' + k.toString(36).replace(/a/g, 'z') + '`;';
  c += 'codex exec -m gpt-0-unapproved -';
  const t0 = Date.now();
  const r = runHook(bash(c), {}, 5000);
  const ms = Date.now() - t0;
  assert.strictEqual(r.status, 0, `hook bitmedi (${ms} ms, ${r.error?.code || r.signal || r.status})`);
  assert.strictEqual(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision, 'deny');
});

test('saat, adım sayısı az ama her adımı pahalı olan taramada da okunur: çok uzun tek sözcük', () => {
  // Adım sayacı sözcüğün uzunluğunu saymaz: megabaytlarca tek bir seçenek sözcüğü, her kabuk adında yeniden
  // taranır ve birkaç yüz adımda saniyeler tutar. Saat bu yüzden taranan sözcüklerin uzunluğuna göre de okunur.
  // Girdiler toplam metin bütçesinin (4 milyon karakter) altındadır ve bir çağrı içerir; süre dolunca engellenir.
  const inputs = [
    'sh > '.repeat(125) + 'sh -' + 'o'.repeat(3990000) + ' # x\ncodex exec -m gpt-0-unapproved -',
    'sh > '.repeat(178) + 'sh -' + 'o'.repeat(3990000) + '\ncodex exec -m gpt-0-unapproved -',
  ];
  // Gerçek hook süreci zaman aşımından (5 sn; installer/core.mjs) önce biter ve çağrıyı kendi kararıyla engeller.
  // Süre sınırı olmadan bu girdiler hızlı bir makinede de 6-8 sn tutar ve süreç zaman aşımıyla öldürülür.
  for (const c of inputs) {
    const t0 = Date.now();
    const r = runHook(bash(c), {}, 5000);
    const ms = Date.now() - t0;
    assert.strictEqual(r.status, 0, `hook bitmedi (${ms} ms, ${r.error?.code || r.signal || r.status})`);
    assert.strictEqual(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision, 'deny');
  }
  // Sahte saatle (her okunuşta 1 sn): az adımlı, uzun sözcüklü bir girdi süre dolduğu için engellenir; aynı girdi
  // gerçek saatle olağan kararını alır. Adım sayısı 16384'ün çok altındadır: saati sözcük uzunluğu okutur.
  const few = bash('sh > '.repeat(10) + 'sh -' + 'o'.repeat(600000) + '\ncodex exec -m gpt-0-unapproved -');
  denied(few, /unapproved/);
  const realNow = performance.now;
  let fake = performance.now();
  performance.now = () => (fake += 1000);
  try {
    denied(few, /too large or too deeply nested to check/);
  } finally { performance.now = realNow; }
  // Aynı şey taramanın kendisinde (invocations) de sınanır: check() içinde sözcüklere ayırmanın geniş süre sınırı da
  // saati okur ve bu girdide ondan önce dolabilir; doğrudan çağrıda yalnızca seçenek taramasının sınırı vardır.
  assert.ok(Array.isArray(invocations(few.tool_input.command, 'bash')));
  fake = performance.now();
  performance.now = () => (fake += 1000);
  try {
    assert.throws(() => invocations(few.tool_input.command, 'bash'), e => e.tooComplex === true);
  } finally { performance.now = realNow; }
});

test('yorum içine yazılmış onaysız çağrı da engellenir (güvenli tarafta kalır)', () => {
  // Bilerek: yorumlar atlanmadan da taranır (bkz. lex). Bunun bedeli, çalışmayacak bir yorumdaki
  // çağrının da engellenmesidir (README "Engelin kapsamı").
  denied(bash('# codex exec -m gpt-0-unapproved -\nls'), /unapproved/);
  denied(ps('<# codex exec -m gpt-0-unapproved - #> Get-ChildItem'), /unapproved/);
  // Yorumda onaylı model ya da düz metin varsa engel yoktur.
  allowed(bash("# Don't forget: codex exec -m gpt-6-astra -c model_reasoning_effort=high -\nls"));
  allowed(bash('ls # just a note'));
});

test('codex-rescue isteğindeki --model denetlenir', () => {
  allowed(agent({ subagent_type: 'codex:codex-rescue', prompt: '--model gpt-6.1-sol --effort xhigh --wait\nFix the bug.' }));
  // Modelsiz istek config varsayılanını kullanır ve denetlenemez.
  denied(agent({ subagent_type: 'codex:codex-rescue', prompt: 'Diagnose the failure.' }), /without --model/);
  denied(agent({ subagent_type: 'codex:codex-rescue', prompt: '--model gpt-0-unapproved --effort high\nFix it.' }), /unapproved/);
});

test('kayıt okunamazsa yalnızca model adı veren çağrılar engellenir', () => {
  assert.match(check(bash('codex exec -m gpt-6-astra -'), null).join(' '), /could not be read/);
  assert.match(check(bash('codex exec -'), null).join(' '), /without a model/);
  assert.deepStrictEqual(check(bash('ls'), null), []);
});

// Uçtan uca: hook'u gerçek süreç olarak çalıştırıp Claude Code'a giden çıktıyı doğrula.
// Kayıt hook komutunun --registry argümanıyla verilir (ortam değişkeni yok sayılır).
function runHook(input, env = {}, timeout = undefined, registryFile = REGISTRY_FILE) {
  return spawnSync(process.execPath, [path.join(__dirname, 'model-guard.cjs'), '--registry', registryFile], {
    input: typeof input === 'string' ? input : JSON.stringify(input),
    encoding: 'utf8', env: { ...process.env, ...env }, timeout,
  });
}

test('süreç: engellemede deny JSON yazar, çıkış kodu 0', () => {
  const r = runHook(bash('codex exec -m gpt-0-unapproved -'));
  assert.strictEqual(r.status, 0);
  const out = JSON.parse(r.stdout);
  assert.strictEqual(out.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.strictEqual(out.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /gpt-0-unapproved/);
});

test('süreç: izin verilen çağrıda hiçbir şey yazmaz', () => {
  const r = runHook(bash('codex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier="default" -'));
  assert.strictEqual(r.status, 0);
  assert.strictEqual(r.stdout, '');
});

test('süreç: bozuk girdide çağrıyı durdurmaz, uyarır', () => {
  const r = runHook('not json');
  assert.strictEqual(r.status, 0);
  const out = JSON.parse(r.stdout);
  assert.strictEqual(out.hookSpecificOutput, undefined);
  assert.match(out.systemMessage, /engellenmedi/);
});

// security rolü: kurgusal kayıtla (canlı kayıt kararlarından bağımsız).
const secRegistry = {
  codex: {
    'gpt-0-sec': { status: 'approved', role: 'security', cyberAccessProgram: 'prog_blue', efforts: ['high', 'xhigh'], serviceTier: 'default' },
    'gpt-0-general': { status: 'approved', role: 'frontier' },
  },
  claude: {},
};
const secAllowed = input => assert.deepStrictEqual(check(input, secRegistry), []);
const secDenied = input => assert.match(check(input, secRegistry).join(' '), /security role/);

test('security rolündeki model yalnızca salt okunur codex exec güvenlik incelemesinde geçer', () => {
  secAllowed(bash('codex exec -m gpt-0-sec --cyber-access-program prog_blue --ignore-user-config --ignore-rules --disable apps --disable plugins -c windows.sandbox="unelevated" -c model_reasoning_effort="high" -c service_tier="default" -s read-only -C C:/All_Project/wt - < C:/Users/u/AppData/Local/Temp/claude/s/req.txt > C:/Users/u/AppData/Local/Temp/claude/s/out.md 2>&1'));
  secAllowed(bash('codex exec -m gpt-0-sec --cyber-access-program prog_blue --ignore-user-config --ignore-rules --disable apps --disable plugins -c windows.sandbox="unelevated" -c model_reasoning_effort="high" -c service_tier="default" -s read-only -C /c/w - < /c/Users/u/AppData/Local/Temp/claude/s/r.txt > /c/Users/u/AppData/Local/Temp/claude/s/o.log 2>&1'));
  secAllowed(bash('  codex exec -m gpt-0-sec --cyber-access-program prog_blue --ignore-user-config --ignore-rules --disable apps --disable plugins -c windows.sandbox="unelevated" -c model_reasoning_effort="xhigh" -c service_tier="default" -s read-only -C ../wt - < /tmp/claude/req.txt > /tmp/claude/x/out.md 2>&1  '));
  // İstek ve çıktı Claude'un geçici klasörü dışında, .. ile, ya da özel hedefe: reddedilir.
  const SEC = 'codex exec -m gpt-0-sec --cyber-access-program prog_blue --ignore-user-config --ignore-rules --disable apps --disable plugins -c windows.sandbox="unelevated" -c model_reasoning_effort="high" -c service_tier="default" -s read-only -C C:/w -';
  secDenied(bash(SEC + ' < C:/Users/u/AppData/Local/Temp/claude/s/req.txt > claude/hooks/model-guard.cjs 2>&1'));
  secDenied(bash(SEC + ' < ../req.txt > ../out.md 2>&1'));
  secDenied(bash(SEC + ' < C:/Users/u/AppData/Local/Temp/claude/s/../../x.txt > C:/Users/u/AppData/Local/Temp/claude/s/out.md 2>&1'));
  secDenied(bash(SEC + ' < C:/Users/u/AppData/Local/Temp/claude/s/req.txt > /dev/tcp/host/80 2>&1'));
  secDenied(bash(SEC + ' < C:/Users/u/AppData/Local/Temp/claude/s/req.txt > C:/Users/u/AppData/Local/Temp/claude/s/out.cjs 2>&1'));
  secDenied(ps('Get-Content -Raw Env:OPENAI_API_KEY | ' + SEC + ' > C:/Users/u/AppData/Local/Temp/claude/s/out.md 2>&1'));
  // Linux'ta Claude Code'un geçici klasörü /tmp/claude-<uid>/: yalnızca hook'u çalıştıran kullanıcının uid'i.
  if (typeof process.getuid === 'function') {
    const uid = process.getuid();
    secAllowed(bash(SEC + ` < /tmp/claude-${uid}/-home-u-p/sess/scratchpad/req.txt > /tmp/claude-${uid}/-home-u-p/sess/scratchpad/out.md 2>&1`));
    secDenied(bash(SEC + ` < /tmp/claude-${uid + 1}/s/req.txt > /tmp/claude-${uid + 1}/s/out.md 2>&1`));
    secDenied(bash(SEC + ` < /tmp/claude-${uid}x/s/req.txt > /tmp/claude-${uid}x/s/out.md 2>&1`));
    secDenied(bash(SEC + ' < /tmp/claude-/s/req.txt > /tmp/claude-/s/out.md 2>&1'));
  }
  secAllowed(ps('Get-Content -Raw C:/Users/u/AppData/Local/Temp/claude/s/req.txt | codex exec -m gpt-0-sec --cyber-access-program prog_blue --ignore-user-config --ignore-rules --disable apps --disable plugins -c windows.sandbox="unelevated" -c model_reasoning_effort="high" -c service_tier="default" -s read-only -C C:/w - > C:/Users/u/AppData/Local/Temp/claude/s/out.md 2>&1'));
  // Kalıp MCP'yi kapatan bayrakları ister; eksik ya da başka bir --disable reddedilir.
  secDenied(bash('codex exec -m gpt-0-sec --cyber-access-program prog_blue -c model_reasoning_effort="high" -c service_tier="default" -s read-only -C C:/w - < C:/Users/u/AppData/Local/Temp/claude/s/r.txt > C:/Users/u/AppData/Local/Temp/claude/s/o.md 2>&1'));
  secDenied(bash('codex exec -m gpt-0-sec --cyber-access-program prog_blue --ignore-user-config --disable apps -c windows.sandbox="unelevated" -c model_reasoning_effort="high" -c service_tier="default" -s read-only -C C:/w - < C:/Users/u/AppData/Local/Temp/claude/s/r.txt > C:/Users/u/AppData/Local/Temp/claude/s/o.md 2>&1'));
  // --ignore-rules olmadan (execpolicy allow kuralları sandbox dışında çalıştırır) reddedilir.
  secDenied(bash('codex exec -m gpt-0-sec --cyber-access-program prog_blue --ignore-user-config --disable apps --disable plugins -c windows.sandbox="unelevated" -c model_reasoning_effort="high" -c service_tier="default" -s read-only -C C:/w - < C:/Users/u/AppData/Local/Temp/claude/s/r.txt > C:/Users/u/AppData/Local/Temp/claude/s/o.md 2>&1'));
  // Ham tetikleyici codex harfleri arasındaki ayırıcıları da yakalar (PowerShell ` kaçışı).
  secDenied(ps('co`d`ex exec -m gpt-0-sec -s danger-full-access -'));
  // Ad tek başına kalıbı tetiklemez (grep, commit mesajı, eval çalıştırıcısı); codex de geçerse tetikler.
  secAllowed(bash('grep -n gpt-0-sec registry.json'));
  secAllowed(bash('git commit -m "approve gpt-0-sec"'));
  secAllowed(bash('node claude/models/eval/run.cjs --model gpt-0-sec --effort high --tier default --cyber-access-program prog_blue'));
  secDenied(bash('echo gpt-0-sec | xargs -I{} codex exec -m {} -s danger-full-access -'));
  secDenied(bash('git commit -m "run codex with gpt-0-sec"'));
  secDenied(bash('codex exec -m gpt-0-sec --cyber-access-program prog_blue --ignore-user-config --ignore-rules --disable apps --disable plugins -c windows.sandbox="unelevated" -c model_reasoning_effort="high" -c service_tier="default" -s read-only -C ../wt -'));
  secDenied(bash('codex exec --model=gpt-0-sec --cyber-access-program=prog_blue --sandbox=read-only -'));
  secDenied(ps('& codex exec -m gpt-0-sec --cyber-access-program prog_blue --sandbox read-only -'));
  secDenied(bash('codex exec -m gpt-0-sec --cyber-access-program prog_blue -c sandbox_mode="read-only" --skip-git-repo-check --json - < in.txt > out.md 2>&1'));
  secDenied(bash('codex exec -m gpt-0-sec --cyber-access-program prog_blue -s read-only -C C:/w - < "$S/req.txt" > "$S/out.md" 2>&1'));
  secDenied(bash('cd /c/w && codex -C . exec -m gpt-0-sec --cyber-access-program prog_blue -s read-only -C../wt - <<\'EOF\'\nbody --approve-for-me\nEOF'));
  // Rol sözleşmesi yalnızca security rolüne uygulanır.
  secAllowed(bash('codex exec -m gpt-0-general -s workspace-write -'));
  secAllowed(bash('codex review --uncommitted -c review_model="gpt-0-general"'));
});

test('security rolündeki model başka çağrı biçiminde engellenir', () => {
  secDenied(bash('codex exec -m gpt-0-sec --cyber-access-program prog_blue -s workspace-write -'));
  secDenied(bash('codex exec -m gpt-0-sec --cyber-access-program prog_blue -'));
  secDenied(bash('codex exec -m gpt-0-sec -s read-only -'));
  secDenied(bash('codex exec -m gpt-0-sec --cyber-access-program prog_red -s read-only -'));
  secDenied(bash('codex exec -m gpt-0-sec --cyber-access-program prog_blue --cyber-access-program prog_red -s read-only -'));
  secDenied(bash('codex exec -m gpt-0-sec --cyber-access-program prog_blue -s read-only -s danger-full-access -'));
  secDenied(bash('codex exec -m gpt-0-sec --cyber-access-program prog_blue -s read-only -c sandbox_mode="workspace-write" -'));
  secDenied(bash('codex exec -m gpt-0-sec --cyber-access-program prog_blue -s read-only --full-auto -'));
  secDenied(bash('codex exec -m gpt-0-sec --cyber-access-program prog_blue -s read-only --dangerously-bypass-approvals-and-sandbox -'));
  secDenied(bash('codex exec -c model="gpt-0-sec" --cyber-access-program prog_blue -'));
  secDenied(bash('codex review --uncommitted -c review_model="gpt-0-sec" -c sandbox_mode="read-only"'));
  // Sözleşmenin geri kalanı sağlansa da codex review reddedilir (artık kalıp denetiminde).
  secDenied(bash('codex review --commit abc -m gpt-0-sec --cyber-access-program prog_blue -s read-only'));
  secDenied(agent({ subagent_type: 'codex:codex-rescue', prompt: '--model gpt-0-sec --effort high review this' }));
  secDenied(agent({ subagent_type: 'codex:codex-rescue', prompt: '-m gpt-0-sec do it' }));
  secDenied(agent({ subagent_type: 'codex:codex-rescue', prompt: '--model gpt-0-general then --model gpt-0-sec' }));
  secAllowed(agent({ subagent_type: 'codex:codex-rescue', prompt: '--model gpt-0-general fix it and run git commit -m wip' }));
  // İzin listesi: sandbox'ı ya da yazma alanını değiştiren bayraklar ve bilinmeyen bayraklar.
  secDenied(bash('codex exec -m gpt-0-sec --cyber-access-program prog_blue -c sandbox_mode=read-only --approve-for-me -'));
  secDenied(ps('& codex exec -m gpt-0-sec --cyber-access-program prog_blue -c sandbox_mode=read-only --approve-for-me -'));
  secDenied(bash('codex exec -m gpt-0-sec --cyber-access-program prog_blue -s read-only --not-so-yolo -'));
  secDenied(bash('codex exec -m gpt-0-sec --cyber-access-program prog_blue -s read-only --add-dir /etc -'));
  secDenied(bash('codex exec -m gpt-0-sec --cyber-access-program prog_blue -s read-only --some-future-flag -'));
  secDenied(bash('codex exec -m gpt-0-sec --cyber-access-program prog_blue -s read-only -c sandbox_permissions=["disk-full-write-access"] -'));
  secDenied(bash('codex exec -m gpt-0-sec --cyber-access-program prog_blue -s read-only --ignore-rules -'));
  secDenied(bash('codex exec -m gpt-0-sec --cyber-access-program prog_blue -s read-only resume --last'));
  // İstem yalnızca stdin'den ('-'); fork, istem metni ve kabuğun genişletebileceği sözcükler reddedilir.
  secDenied(bash('codex exec -m gpt-0-sec --cyber-access-program prog_blue -s read-only fork 019abc "edit files"'));
  secDenied(bash('codex exec -m gpt-0-sec --cyber-access-program prog_blue -s read-only "review commit abc"'));
  secDenied(bash('codex exec -m gpt-0-sec -s read-only --cyber-access-program prog_blue $(echo --approve-for-me) -'));
  secDenied(bash('F=--approve-for-me; codex exec -m gpt-0-sec -s read-only --cyber-access-program prog_blue $F -'));
  secDenied(bash('codex exec -m gpt-0-sec -s read-only --cyber-access-program prog_blue `echo --worktree` -'));
  secDenied(bash('codex exec -m gpt-0-sec -s read-only --cyber-access-program prog_blue {--approve-for-me,-}'));
  secDenied(bash('codex exec -m gpt-0-sec -s read-only --cyber-access-program prog_blue [-]-approve-for-me -'));
  secDenied(bash("sh -c 'codex exec -m gpt-0-sec -s read-only --cyber-access-program prog_blue \"$@\" -' _ --approve-for-me"));
  secDenied(ps('$f="--approve-for-me"; & codex exec -m gpt-0-sec -s read-only --cyber-access-program prog_blue $f -'));
  secDenied(ps('& codex exec -m gpt-0-sec -s read-only --cyber-access-program prog_blue @a -'));
  secDenied(bash('codex exec -m gpt-0-sec -s read-only --cyber-access-program prog_blue -- --approve-for-me'));
  // Yönlendirmeden sonraki sözcükler hâlâ argümandır.
  secDenied(bash('codex exec -m gpt-0-sec -s read-only --cyber-access-program prog_blue 2>&1 --approve-for-me -'));
  secDenied(bash('codex exec -m gpt-0-sec -s read-only --cyber-access-program prog_blue > out --approve-for-me -'));
  secDenied(bash('codex exec -m gpt-0-sec -s read-only --cyber-access-program prog_blue &>log --worktree -'));
  // Yönlendirme lexer'da işaretlenir: tırnaklı '>' ve heredoc sonrası sözcük gerçek argümandır.
  secDenied(bash("codex exec -m gpt-0-sec -s read-only --cyber-access-program prog_blue - <<'EOF' --approve-for-me\nbody\nEOF"));
  secDenied(bash("codex exec -m gpt-0-sec -s read-only --cyber-access-program prog_blue '>' --approve-for-me"));
  secDenied(ps("& codex exec -m gpt-0-sec -s read-only --cyber-access-program prog_blue '>' --approve-for-me"));
  secDenied(bash('codex exec -m gpt-0-sec -s read-only --cyber-access-program prog_blue - >| out --approve-for-me'));
  secDenied(bash('codex exec -m gpt-0-sec -s read-only --cyber-access-program prog_blue -o>x -'));
  secDenied(bash('codex exec -m gpt-0-sec -s read-only --cyber-access-program prog_blue - >> log 2>&1'));
  secDenied(bash('pwsh -Command codex exec -m gpt-0-sec -s read-only --cyber-access-program prog_blue - > out.md'));
  secDenied(ps('Get-Content p | codex exec -m gpt-0-sec -s read-only --cyber-access-program prog_blue - *> out.md'));
  // Tam yeniden incelemede bulunanlar: heredoc sonrası bayrak, tırnaklı ya da kaçışlı '>' sonrası bayrak,
  // PowerShell (ifade) argümanı, cmd değişkeni.
  secDenied(bash("codex exec -m gpt-0-sec -s read-only --cyber-access-program prog_blue -C . - <<'EOF' --dangerously-bypass-approvals-and-sandbox\nreq\nEOF"));
  secDenied(bash('codex exec -m gpt-0-sec -s read-only --cyber-access-program prog_blue ">" --dangerously-bypass-approvals-and-sandbox'));
  secDenied(bash('codex exec -m gpt-0-sec -s read-only --cyber-access-program prog_blue \\> --approve-for-me'));
  secDenied(ps("codex exec -m gpt-0-sec -s read-only --cyber-access-program prog_blue ('--approve-'+'for-me') -"));
  secDenied(bash("F='. --approve-for-me' cmd //c codex exec -m gpt-0-sec --cyber-access-program prog_blue -s read-only -C %F% -"));
  secDenied(bash('codex >log exec -m gpt-0-sec --cyber-access-program prog_blue -s read-only --approve-for-me -'));
  secDenied(bash('cmd //c codex exec -m gpt-0-sec --cyber-access-program prog_blue -s read-only -C . -'));
  secDenied(ps("@'\nreq\n'@ | codex exec -m gpt-0-sec --cyber-access-program prog_blue -s read-only - 2>&1 | Out-File out.md"));
  secDenied(ps('codex exec -m gpt-0-sec -s read-only --cyber-access-program prog_blue (Write-Output --full-auto) -'));
  // İstek tam olarak bir '-' ile stdin'den.
  secDenied(bash('codex exec -m gpt-0-sec -s read-only --cyber-access-program prog_blue'));
  secDenied(bash('codex exec -m gpt-0-sec -s read-only --cyber-access-program prog_blue - -'));
  // Model bayrağı değişkenle verilse de adı geçen security modeli denetlenir.
  secDenied(bash('F=-m; codex exec $F gpt-0-sec --cyber-access-program prog_blue -s danger-full-access "edit files"'));
  secDenied(bash("codex exec -m gpt-0-general -s read-only '>' -ogpt-0-sec -"));
  secDenied(bash("codex exec -m gpt-0-sec -s read-only --cyber-access-program prog_blue '>' -oclaude/hooks/model-guard.cjs"));
  // Here-string içeriği alt komut sayılmaz; tırnakla bölünmüş ad da kalıba takılır.
  // Yardım istisnası yalnızca tam biçim: yönlendirme hedefi ya da -- sonrası --help sayılmaz.
  denied(bash('codex exec "task" > --help'), /without a model/);
  denied(bash('codex exec -- -h'), /without a model/);
  denied(bash('codex exec -s danger-full-access --help "edit"'), /without a model/);
  allowed(bash('codex exec --help 2>&1 | head -40'));
  allowed(bash('codex review -h'));
  // Tırnaklı '>' dosya adı yönlendirme hedefidir; sonraki sözcük alt komuttur.
  denied(bash("codex >'>' exec -m gpt-0-unapproved -"), /gpt-0-unapproved/);
  denied(bash('codex >">" exec -m gpt-0-unapproved -'), /gpt-0-unapproved/);
  denied(bash('codex <<<">" exec -m gpt-0-unapproved -'), /gpt-0-unapproved/);
  denied(bash('codex >\\> exec -m gpt-0-unapproved -'), /gpt-0-unapproved/);
  denied(bash("codex 2>'<' exec -m gpt-0-unapproved -"), /gpt-0-unapproved/);
  denied(bash("codex >'&' exec -m gpt-0-unapproved -"), /gpt-0-unapproved/);
  denied(bash("codex >'>' exec -s read-only -"), /without a model/);
  denied(bash("codex >'>' exec -m gpt-5.6-'sol' -s danger-full-access edit"), /security role/);
  // Gerçek yönlendirmeler eskisi gibi.
  allowed(bash('codex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier="default" - >> log 2>&1'));
  allowed(bash('codex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier="default" - >&2'));
  allowed(bash('codex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier="default" - &>log'));
  allowed(bash('codex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier="default" - >| log'));
  // Bitişik yönlendirmeler: son operatörün hedefi sonraki sözcüktür.
  denied(bash('codex 2>&1> /tmp/out exec -m gpt-0-unapproved -'), /gpt-0-unapproved/);
  denied(bash('codex 2>&1>> /tmp/out exec -m gpt-0-unapproved -'), /gpt-0-unapproved/);
  denied(bash('codex 2>err> /tmp/out exec -m gpt-0-unapproved -'), /gpt-0-unapproved/);
  denied(bash("codex >'&' 2>&1> /tmp/out exec -m gpt-0-unapproved -"), /gpt-0-unapproved/);
  // Boşluksuz &>: önündeki sözcük programın adıdır.
  denied(bash('codex&>x exec -m gpt-0-unapproved -'), /gpt-0-unapproved/);
  denied(bash('sh&>x -c "codex exec -m gpt-0-unapproved -"'), /gpt-0-unapproved/);
  denied(bash('sh >x -c "codex exec -m gpt-0-unapproved -"'), /gpt-0-unapproved/);
  denied(bash('bash 2>/dev/null -c "codex exec -m gpt-0-unapproved -"'), /gpt-0-unapproved/);
  // cmd'de & ayırıcıdır: &> sonrası iç içe betik de denetlenir.
  denied(ps(`cmd /c 'echo&>x powershell -NoProfile -c "codex exec -m gpt-0-unapproved -"'`), /gpt-0-unapproved/);
  denied(ps(`cmd /c 'echo&>x bash -c "codex exec -m gpt-0-unapproved -"'`), /gpt-0-unapproved/);
  denied(ps(`cmd /c 'echo &>x powershell -NoProfile -c "codex exec -m gpt-0-unapproved -"'`), /gpt-0-unapproved/);
  allowed(bash('codex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier="default" -&>log'));
  denied(bash('codex 2>&1>/tmp/out exec -m gpt-0-unapproved -'), /gpt-0-unapproved/);
  denied(bash('codex <<<x exec -m gpt-0-unapproved -'), /gpt-0-unapproved/);
  denied(bash('codex <<< x exec -m gpt-0-unapproved -'), /gpt-0-unapproved/);
  assert.match(check(bash('codex <<<x exec -m gpt-0-"sec" -s danger-full-access -'), secRegistry).join(' '), /security role/);
  assert.match(check(bash('codex exec -m gpt-0-"sec" --cyber-access-program prog_blue --ignore-user-config --ignore-rules --disable apps --disable plugins -c windows.sandbox="unelevated" -c model_reasoning_effort="high" -c service_tier="default" -s read-only -C C:/w - < C:/r.txt > C:/o.md 2>&1'), secRegistry).join(' '), /security role/);
  // PowerShell: ters eğik çizgili scratchpad yolu; taşınmış geçici klasör (hook ortamından).
  secAllowed(ps('Get-Content -Raw C:\\Users\\u\\AppData\\Local\\Temp\\claude\\s\\req.txt | codex exec -m gpt-0-sec --cyber-access-program prog_blue --ignore-user-config --ignore-rules --disable apps --disable plugins -c windows.sandbox="unelevated" -c model_reasoning_effort="high" -c service_tier="default" -s read-only -C C:\\w - > C:\\Users\\u\\AppData\\Local\\Temp\\claude\\s\\out.md 2>&1'));
  // Kalıplar kabuğa göre: PowerShell biçimi Bash aracında geçmez.
  secDenied(bash('Get-Content -Raw C:/Users/u/AppData/Local/Temp/claude/s/req.txt | codex exec -m gpt-0-sec --cyber-access-program prog_blue --ignore-user-config --ignore-rules --disable apps --disable plugins -c windows.sandbox="unelevated" -c model_reasoning_effort="high" -c service_tier="default" -s read-only -C C:/w - > C:/Users/u/AppData/Local/Temp/claude/s/out.md 2>&1'));
  {
    const old = process.env.CLAUDE_CODE_TMPDIR;
    process.env.CLAUDE_CODE_TMPDIR = 'D:\\Temp';
    try {
      secAllowed(bash('codex exec -m gpt-0-sec --cyber-access-program prog_blue --ignore-user-config --ignore-rules --disable apps --disable plugins -c windows.sandbox="unelevated" -c model_reasoning_effort="high" -c service_tier="default" -s read-only -C C:/w - < D:/Temp/claude/s/req.txt > D:/Temp/claude/s/out.md 2>&1'));
      secDenied(bash('codex exec -m gpt-0-sec --cyber-access-program prog_blue --ignore-user-config --ignore-rules --disable apps --disable plugins -c windows.sandbox="unelevated" -c model_reasoning_effort="high" -c service_tier="default" -s read-only -C C:/w - < D:/Other/claude/s/req.txt > D:/Other/claude/s/out.md 2>&1'));
    } finally {
      if (old === undefined) delete process.env.CLAUDE_CODE_TMPDIR; else process.env.CLAUDE_CODE_TMPDIR = old;
    }
  }
  // = ile yazılan kısa seçenekler.
  secDenied(bash('codex exec -c=model=gpt-0-sec -s danger-full-access -'));
  // Model çok kez yazılsa da denetim hızlı biter.
  const t0 = Date.now();
  secDenied(bash('codex exec ' + '-c model=gpt-0-sec '.repeat(10000) + '--cyber-access-program prog_blue -s read-only --full-auto -'));
  assert.ok(Date.now() - t0 < 1500, 'denetim hızlı bitmeli');
  secDenied(bash('codex --approve-for-me exec -m gpt-0-sec --cyber-access-program prog_blue -s read-only -'));
  // -o çıktıyı seçilen dosyanın üstüne yazar; --worktree worktree oluşturur.
  secDenied(bash('codex exec -m gpt-0-sec --cyber-access-program prog_blue -s read-only -o claude/hooks/model-guard.cjs -'));
  secDenied(bash('codex exec -m gpt-0-sec --cyber-access-program prog_blue -s read-only --worktree -'));
  // Bitişik -c yazımı da model olarak okunur.
  secDenied(bash('codex exec -cmodel=gpt-0-sec -s workspace-write --cyber-access-program prog_red -'));
});

test('Codex eforu kayıttaki efforts listesinden olmalı', () => {
  // Kayıttaki listeler: Terra medium|high|xhigh, Sol yalnızca xhigh, Astra low…ultra.
  allowed(bash('codex exec -m gpt-6.1-terra -c model_reasoning_effort="medium" -c service_tier="default" -s read-only -'));
  allowed(bash('codex exec -m gpt-6-astra -c model_reasoning_effort="low" -c service_tier="default" -s read-only -'));
  allowed(bash('codex exec -m gpt-6.1-sol --config model_reasoning_effort=xhigh -c service_tier="default" -s workspace-write -'));
  allowed(bash('codex exec -m gpt-6.1-sol -cmodel_reasoning_effort=xhigh -c service_tier="default" -'));
  allowed(bash("codex exec -m gpt-6-astra -c 'model_reasoning_effort=\"max\"' -c service_tier=default -"));
  denied(bash('codex exec -m gpt-6.1-terra -c model_reasoning_effort="low" -c service_tier="fast" -s read-only -'), /effort "low" is not approved for model "gpt-6.1-terra"/);
  denied(bash('codex exec -m gpt-6.1-sol -c model_reasoning_effort="high" -'), /effort "high" is not approved for model "gpt-6.1-sol"/);
  denied(bash('codex exec -m gpt-6.1-sol --config=model_reasoning_effort=medium -'), /not approved for model "gpt-6.1-sol"/);
  // Birden çok değer: hepsi denetlenir.
  denied(bash('codex exec -m gpt-6.1-sol -c model_reasoning_effort=xhigh -c model_reasoning_effort=low -'), /effort "low"/);
  // Değişkenle verilen efor denetlenemez.
  denied(bash('codex exec -m gpt-6.1-terra -c model_reasoning_effort="$E" -'), /not a literal/);
  // codex review: review_model ile de aynı denetim.
  denied(bash('codex review --uncommitted -c review_model="gpt-6.1-terra" -c model_reasoning_effort="low"'), /not approved for model "gpt-6.1-terra"/);
  // İç içe kabukta da.
  denied(bash('bash -c "codex exec -m gpt-6.1-terra -c model_reasoning_effort=low -"'), /not approved/);
});

test('eforsuz Codex çağrısı engellenir (config varsayılanı denetlenemez)', () => {
  denied(bash('codex exec -m gpt-6-astra -s read-only -'), /without an effort/);
  denied(ps('& codex exec --model gpt-6.1-terra -s read-only -'), /without an effort/);
  denied(bash('codex review --uncommitted -c review_model="gpt-6-astra"'), /without an effort/);
  // Yardım çağrısı modelsiz olduğu için etkilenmez.
  allowed(bash('codex exec --help'));
});

test('codex-rescue isteğindeki --effort denetlenir', () => {
  allowed(agent({ subagent_type: 'codex:codex-rescue', prompt: '--model gpt-6.1-terra --effort medium --wait\nFix it.' }));
  allowed(agent({ subagent_type: 'codex:codex-rescue', prompt: '--model=gpt-6.1-sol --effort=xhigh\nFix it.' }));
  denied(agent({ subagent_type: 'codex:codex-rescue', prompt: '--model gpt-6.1-terra --effort low\nFix it.' }), /effort "low" is not approved/);
  denied(agent({ subagent_type: 'codex:codex-rescue', prompt: '--model gpt-6.1-sol --effort high\nFix it.' }), /not approved for model "gpt-6.1-sol"/);
  denied(agent({ subagent_type: 'codex:codex-rescue', prompt: '--model gpt-6.1-sol\nFix it.' }), /without an effort/);
  // Yalnızca efor verilen ya da hiçbiri verilmeyen istek engellenir (config varsayılan modeli denetlenemez).
  denied(agent({ subagent_type: 'codex:codex-rescue', prompt: '--effort low --wait\nFix it.' }), /without --model/);
  denied(agent({ subagent_type: 'codex:codex-rescue', prompt: 'Diagnose the failure.' }), /without --model/);
  // Aynı model tekrarlansa da bir kez denetlenir.
  allowed(agent({ subagent_type: 'codex:codex-rescue', prompt: '--model gpt-6.1-terra --model gpt-6.1-terra --effort high\nFix it.' }));
});

test('satır sonuyla biten -c değeri de denetlenir', () => {
  denied(bash("codex exec -m gpt-6.1-sol -c model_reasoning_effort=xhigh -c 'model_reasoning_effort=\"low\"\n' -"), /effort "low"/);
  denied(bash("codex exec -m gpt-6-astra -c model_reasoning_effort=high -c 'model=\"gpt-0-bad\"\n' -"), /gpt-0-bad/);
});

test('kabuğun genişletebileceği codex argümanı engellenir', () => {
  denied(bash("E='-c model_reasoning_effort=low'\ncodex exec -m gpt-6.1-terra -c model_reasoning_effort=medium $E -s read-only -"), /can be expanded/);
  denied(bash("F='-m gpt-0-bad'\ncodex exec -m gpt-6-astra -c model_reasoning_effort=high $F -"), /can be expanded/);
  denied(bash('codex exec -m gpt-6-astra -c model_reasoning_effort=high {-m,gpt-0-bad} -'), /can be expanded/);
  denied(ps('codex exec -m gpt-6-astra -c model_reasoning_effort=high @a -'), /can be expanded/);
  denied(bash('codex exec -m gpt-6-astra -c model_reasoning_effort=high "$(cat args)" -'), /can be expanded/);
  // Yönlendirme hedefi ve heredoc gövdesi argüman değildir.
  allowed(bash('codex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier="default" - < $REQ > $OUT 2>&1'));
  allowed(bash("codex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier=default - <<'Q'\nuse $HOME and *.js\nQ"));
  // PowerShell blok ayraçları tek başına sözcüktür, genişletme değildir.
  allowed(ps('if ($x) { codex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier="default" - }'));
});

test('çok sayıda tekrarlanan model ve efor denetimi zaman aşımına sokmaz', () => {
  const big = 'codex exec ' + '-mgpt-6.1-terra '.repeat(40000) + '-cmodel_reasoning_effort=high '.repeat(40000) + '-m gpt-0-unapproved -';
  const t0 = Date.now();
  denied(bash(big), /gpt-0-unapproved/);
  assert.ok(Date.now() - t0 < 2000, 'denetim 2 sn altında bitmeli');
});

// Bu test sabit bir süre sınırı (2 sn) kullanıyordu ve yavaş bir CI koşucusunda düştü (2026-12-20, macOS: 2175 ms;
// aynı girdi yerelde 220 ms). Testin koruduğu şey koşucunun hızı değil, modeller × eforlar çarpımıyla büyüyen
// (karesel) denetimdir: bu yüzden yarım ve tam girdinin süreleri karşılaştırılır. Doğrusal denetimde oran 2
// civarındadır, karesel denetimde 4. Ayrıca tam girdi hook'un kendi zaman aşımının (5 sn) altında bitmelidir.
test('son ekli aynı model yazımları da bir kez denetlenir (zaman aşımı yok)', () => {
  const build = (nModels, nEfforts) => {
    let models = '';
    for (let i = 0; i < nModels; i++) models += `-mgpt-6.1-terra[${i}] `;
    return 'codex exec ' + models + '-cmodel_reasoning_effort=high '.repeat(nEfforts) + '-m gpt-0-unapproved -';
  };
  const full = build(35000, 80000);
  const half = build(17500, 40000);
  // Gürültüye karşı her boyut iki kez ölçülür ve en kısa süre alınır; her ölçümde sonucun engel olduğu da sınanır.
  const best = cmd => Math.min(...[0, 1].map(() => {
    const t0 = process.hrtime.bigint();
    const issues = check(bash(cmd), registry);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    assert.match(issues.join(' '), /gpt-0-unapproved/);
    return ms;
  }));
  const tHalf = best(half);
  const tFull = best(full);
  assert.ok(tFull < 3 * tHalf + 100, `girdi iki katına çıkınca süre ${tHalf.toFixed(0)} ms'den ${tFull.toFixed(0)} ms'ye çıktı (doğrusal değil)`);
  // Zaman aşımı sınırı gerçek koşulda ölçülür: hook yeni bir Node süreci olarak, girdiyi stdin'den ve kaydı
  // dosyadan okuyarak çalışır (ısınmış süreçteki en kısa ölçüm bunu gizlerdi). Tek soğuk koşu, hook'un kayıtlı
  // zaman aşımının (5 sn) altında bitmeli ve çağrıyı engellemelidir.
  const t0 = process.hrtime.bigint();
  const p = spawnSync(process.execPath, [path.join(__dirname, 'model-guard.cjs'), '--registry', REGISTRY_FILE], { input: JSON.stringify(bash(full)), encoding: 'utf8' });
  const cold = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.strictEqual(p.status, 0, p.stderr);
  assert.strictEqual(JSON.parse(p.stdout).hookSpecificOutput.permissionDecision, 'deny');
  assert.ok(cold < 5000, `hook soğuk süreçte ${cold.toFixed(0)} ms sürdü; kayıtlı zaman aşımı 5 sn`);
});

test('codex-rescue: son ekli tekrar modeller ve eforlar zaman aşımına sokmaz', () => {
  let models = '';
  for (let i = 0; i < 40000; i++) models += `--model gpt-6.1-terra[${i}] `;
  const prompt = models + '--effort high '.repeat(40000) + '--model gpt-0-bad\nFix it.';
  const t0 = Date.now();
  denied(agent({ subagent_type: 'codex:codex-rescue', prompt }), /gpt-0-bad/);
  assert.ok(Date.now() - t0 < 2000, 'denetim 2 sn altında bitmeli');
});

test('bash extglob argümanı genişletilebilir sayılır', () => {
  denied(bash("bash -O extglob -c 'codex exec -m gpt-6.1-terra -c model_reasoning_effort=high +(-m|gpt-0-unapproved) -'"), /can be expanded/);
  denied(bash('codex exec -m gpt-6.1-terra -c model_reasoning_effort=high x@(-m|y) -'), /can be expanded/);
  denied(bash('codex exec -m gpt-6.1-terra -c model_reasoning_effort=high !(a) -'), /can be expanded/);
  // Sıradan alt kabuk grubu eskisi gibi ayrı komuttur.
  allowed(bash('(codex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier="default" -)'));
});

test('extglob grubu program adını gizlemez', () => {
  denied(bash('shopt -s extglob\n/c/npm/!(z)codex exec -m gpt-0-bad -'), /gpt-0-bad/);
  denied(bash('/c/Users/u/AppData/Roaming/npm/?(x)codex exec -m gpt-0-bad -'), /gpt-0-bad/);
  denied(bash("bash -O extglob -c '/c/npm/*(x)codex exec -m gpt-0-bad -'"), /gpt-0-bad/);
});

test('PowerShell: security modelinin çok sayıda yazımı kalıp denetimini zaman aşımına sokmaz', () => {
  let m = '';
  for (let i = 0; i < 110000; i++) m += `-mgpt-5.6-"sol"[${i}] `;
  const t0 = Date.now();
  denied(ps('codex exec ' + m + '-m gpt-0-unapproved -'), /gpt-0-unapproved/);
  assert.ok(Date.now() - t0 < 2000, 'denetim 2 sn altında bitmeli');
});

// Tek bir uzun sözcük düzenli ifadeyi karesel geri izlemeye sokup hook'u 5 sn zaman aşımına (fail-open)
// sokmasın. Eski SCRIPT_FLAG.bash (/^-[a-zA-Z]*c[a-zA-Z]*$/) 250000 karakterde ~20 sn sürüyordu.
test('uzun bash betik bayrağı sözcüğü denetimi zaman aşımına sokmaz', () => {
  for (const flag of ['c'.repeat(250000), 'co'.repeat(125000), 'c'.repeat(250000) + 'x']) {
    const t0 = Date.now();
    denied(bash('bash -' + flag + '=1 x; codex exec -m gpt-0-unapproved -'), /gpt-0-unapproved/);
    assert.ok(Date.now() - t0 < 1000, `-${flag.slice(0, 4)}… ${Date.now() - t0} ms sürdü`);
  }
  // Uzun ama geçerli bir betik bayrağı yine betik bayrağıdır.
  const t0 = Date.now();
  denied(bash('bash -' + 'l'.repeat(250000) + 'c "codex exec -m gpt-0-unapproved -"'), /gpt-0-unapproved/);
  assert.ok(Date.now() - t0 < 1000, `uzun -l…c ${Date.now() - t0} ms sürdü`);
});

// Lexer her & / | / > / < karakterinde büyüyen sözcüğün tamamına düzenli ifade uyguluyordu (karesel):
// 1>&>&>&… 250000 karakterde ~20 sn.
test('uzun yönlendirme dizisi lexer taramasını karesel yavaşlatmaz', () => {
  for (const [mk, s] of [[bash, '>&'], [bash, '<&'], [bash, '>|'], [bash, '>'], [ps, '>&'], [bash, '2>&1>']]) {
    const t0 = Date.now();
    denied(mk('echo 1' + s.repeat(Math.floor(250000 / s.length)) + ' x; codex exec -m gpt-0-unapproved -'), /gpt-0-unapproved/);
    assert.ok(Date.now() - t0 < 1000, `${JSON.stringify(s)} ${Date.now() - t0} ms sürdü`);
  }
});

// security sözleşmesindeki -c anahtar=değer ayrıştırması: değerdeki uzun boşluk ve satır sonu
// /\s*(.*)$/ kısmını karesel geri izlemeye sokuyordu (~17 sn); çağrı yine reddedilmeli.
test('security sözleşmesinde uzun boşluk ve satır sonlu -c değeri zaman aşımına sokmaz', () => {
  const t0 = Date.now();
  secDenied(bash('codex exec -m gpt-0-"sec" -c "model=' + ' '.repeat(250000) + '\nx\n" --cyber-access-program prog_blue -s read-only -'));
  secDenied(bash('codex exec -m gpt-0-"sec" -c "windows.sandbox=unelevated' + ' '.repeat(250000) + '\n" --cyber-access-program prog_blue -s read-only -'));
  assert.ok(Date.now() - t0 < 1000, `${Date.now() - t0} ms sürdü`);
});

test('agy (Antigravity) yalnızca bilgi komutlarıyla çalışır; görev yazımı author.cjs ile (2026-12-01)', () => {
  for (const c of ['agy --help', 'agy --version', 'agy models', 'agy.exe models', 'agy help', '  agy -h  ']) allowed(bash(c));
  allowed(ps('agy models'));
  allowed(bash('node claude/models/eval/author.cjs --workspace C:/Users/x/model-eval-private/p1 --prompt C:/t/p.md --log C:/Users/x/model-eval-private/logs/a.jsonl'));
  // Bilgi komutuna eklenen her şey (zincir, ek argüman, yönlendirme, model) engellenir.
  for (const c of ['agy models; agy -p hi', 'agy --help && codex exec -m gpt-0-unapproved -', 'agy models > out.txt', 'agy --version --sandbox',
    'agy -p hi', 'agy -p hi --model gemini-4-neon-xhigh', 'agy acp', 'agy models\nagy -p hi']) denied(bash(c), /agy/);
  for (const c of ['agy', 'agy --model gemini-3-pro "fix the bug"', 'agy --model claude-opus-5-5 -p hi', 'antigravity .',
    'C:/Users/x/AppData/Local/Programs/Antigravity/bin/agy.cmd chat', 'sudo agy chat', 'git status && agy chat',
    'echo hi | xargs agy', 'bash -c "agy chat"', 'cmd /c agy.exe chat', 'AGY.EXE chat',
    // İnceleme bulguları (2026-11-29): codex/claude sözcüğünden sonra, eval, metin aracı borusu, yönlendirme.
    'find claude -name x -exec agy {} \\;', 'find . -maxdepth 0 -exec codex --version \\; -exec agy chat \\;',
    'sudo -u claude agy', 'env -C codex agy chat', 'claude mcp add ag -- agy mcp', 'codex mcp add ag -- agy mcp',
    'eval "agy chat"', "echo 'agy --model X -p hi' | bash", '>/tmp/cat agy',
    // 2. tur: /c'ye bitişik komut, tırnak ya da kaçışla bölünmüş ad.
    'cmd /cagy.exe', 'cmd /Cagy chat', 'cmd /kagy', 'a"g"y chat', "a'g'y chat", 'ag\\y chat', 'bash -c \'a"g"y\'',
    // Tam yeniden inceleme öncesi: ANSI-C/yerel tırnak, cmd kaçışı, ayraç.
    "a$'g'y chat", 'a$"g"y chat', 'cmd /ca^gy chat', 'cmd /c a^gy', 'a{g,}y chat',
    'cmd /ragy']) denied(bash(c), /agy/);
  // Genişletme hook'u çökertmez ya da yavaşlatmaz; sonraki codex denetimi de çalışır.
  const t0 = Date.now();
  allowed(bash('echo {9007199254740992..9007199254740992}'));
  denied(bash('echo {' + '9'.repeat(309) + '..' + '9'.repeat(309) + '}; codex exec -m gpt-0-unapproved -'), /gpt-0-unapproved/);
  allowed(bash('echo ' + '{1..1024} '.repeat(20000)));
  assert.ok(Date.now() - t0 < 2000, 'genişletme denetimi hızlı bitmeli');
  // Miras alınan özellik adları (constructor, toString) kabuk sanılıp hook'u çökertmez.
  denied(ps("& C:\\tools\\a'g'y.exe; node -e 'constructor' --help"), /agy/);
  denied(bash('node -e constructor --help; codex exec -m gpt-0-unapproved -'), /gpt-0-unapproved/);
  allowed(bash('node -e toString --help'));
  allowed(bash('cp src/{a,b}.js dist/'));
  allowed(bash('echo {1..5}'));
  allowed(bash('mkdir -p out/{logs,tmp}'));
  for (const c of ['& agy chat', 'Start-Process agy -ArgumentList chat', 'pwsh -Command "agy chat"',
    'Start-Process -WorkingDirectory C:\\All_Project\\claude-setup\\codex agy', 'if ($false) { codex --version } else { agy chat }',
    'if ($true) {agy chat}', '&{agy}', 'Start-Process -FilePath:agy', 'iex "agy chat"',
    "Write-Output 'agy --model X -p hi' | Invoke-Expression", 'cmd /cagy', "& a'g'y chat", '& a`g`y chat', 'cmd /ca^gy', '& a\u2018g\u2019y chat', '& a\u201Cg\u201Dy chat']) denied(ps(c), /agy/);
  // Bilinen yanlış alarm: adı anan metin de engellenir.
  denied(bash('git commit -m "rules: block agy"'), /agy/);
  denied(bash('rg -n agy BACKLOG.md'), /agy/);
  // Adı başka bir sözcüğün parçası olanlar geçer.
  allowed(bash('ls agy-notes'));
  allowed(bash('git log --grep=strategy'));
  allowed(bash('cat legacy.txt'));
  allowed(bash('git commit -F C:/tmp/msg.txt'));
});

test('Codex katmanı açıkça ve kayıttaki değerle verilmeli (kota)', () => {
  allowed(bash('codex exec -m gpt-6.1-terra -c model_reasoning_effort="medium" -c service_tier="default" -s read-only -'));
  allowed(bash('codex exec -m gpt-6.1-sol --config service_tier=default -c model_reasoning_effort=xhigh -'));
  allowed(bash('codex -c service_tier="default" exec -m gpt-6-astra -c model_reasoning_effort=high -'));
  allowed(bash('codex review --uncommitted -c review_model="gpt-6-astra" -c model_reasoning_effort="high" -c service_tier="default"'));
  allowed(ps("Start-Process codex -ArgumentList 'exec','-m','gpt-6.1-terra','-c','model_reasoning_effort=high','-c','service_tier=default','-'"));
  // Verilmezse config varsayılanı (repo .codex/config.toml ile değişebilir) kullanılır.
  denied(bash('codex exec -m gpt-6.1-terra -c model_reasoning_effort="medium" -s read-only -'), /without a service tier/);
  denied(bash('codex review --uncommitted -c review_model="gpt-6-astra" -c model_reasoning_effort="high"'), /without a service tier/);
  // Kayıttakinden farklı katman, her yazımıyla.
  denied(bash('codex exec -m gpt-6.1-terra -c model_reasoning_effort="medium" -c service_tier="fast" -'), /service tier "fast" is not the registry tier for model "gpt-6.1-terra"/);
  denied(bash('codex exec -m gpt-6.1-sol -c model_reasoning_effort=xhigh -cservice_tier=priority -'), /service tier "priority"/);
  denied(bash('codex exec -m gpt-6.1-sol -c model_reasoning_effort=xhigh --config=service_tier=fast -'), /service tier "fast"/);
  denied(bash('codex -c service_tier=fast exec -m gpt-6-astra -c model_reasoning_effort=high -'), /service tier "fast"/);
  denied(ps("codex exec -m gpt-6-astra -c model_reasoning_effort=high -c 'service_tier=\"fast\"' -"), /service tier "fast"/);
  // Birden çok değer: Codex sonuncuyu kullanır, hepsi denetlenir.
  denied(bash('codex exec -m gpt-6.1-terra -c model_reasoning_effort=medium -c service_tier=default -c service_tier=fast -'), /service tier "fast"/);
  denied(bash('codex exec -m gpt-6.1-terra -c model_reasoning_effort=medium -c service_tier=fast -c service_tier=default -'), /service tier "fast"/);
  // Çalışırken belirlenen değer denetlenemez.
  denied(bash('codex exec -m gpt-6.1-terra -c model_reasoning_effort=medium -c service_tier=$T -'), /service tier "\$T" is not a literal|can be expanded by the shell/);
  // Onaylı olmayan model zaten engellenir; katman iletisi ona eklenmez.
  denied(bash('codex exec -m gpt-0-unapproved -c service_tier=default -'), /gpt-0-unapproved/);
});

test('katman denetimi: kayıtta serviceTier yoksa ya da geçersizse katman zorunlu değil', () => {
  const reg = { codex: { 'gpt-x': { status: 'approved', role: 'fast', efforts: ['high'] }, 'gpt-y': { status: 'approved', role: 'fast', efforts: ['high'], serviceTier: 'Fast Tier' } }, claude: {} };
  assert.deepStrictEqual(check(bash('codex exec -m gpt-x -c model_reasoning_effort=high -'), reg), []);
  assert.deepStrictEqual(check(bash('codex exec -m gpt-y -c model_reasoning_effort=high -'), reg), []);
});

test('yönlendirme hedefi model, efor ya da katman sayılmaz', () => {
  // Hedef dosya Codex'e gitmez: model, efor ve katman config varsayılanından gelirdi.
  denied(bash('codex exec > -mgpt-6-astra -c model_reasoning_effort=high -c service_tier=default -'), /without a model/);
  denied(bash('codex exec -m gpt-6-astra -c model_reasoning_effort=high > -cservice_tier=default -'), /without a service tier/);
  denied(bash('codex exec -m gpt-6-astra 2> -cmodel_reasoning_effort=high -c service_tier=default -'), /without an effort/);
  denied(bash('codex exec -m gpt-6-astra -c model_reasoning_effort=high >> -c service_tier=default -'), /without a service tier/);
  denied(ps('codex exec -m gpt-6-astra -c model_reasoning_effort=high > -cservice_tier=default -'), /without a service tier/);
  // Gerçek argümanlar yönlendirmeden önce ya da sonra olsa da okunur.
  allowed(bash('codex exec -m gpt-6-astra > log -c model_reasoning_effort=high -c service_tier=default -'));
  allowed(bash('codex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier=default - 2>&1 > out.md'));
});

test('yönlendirme bayrakla değeri arasına ya da alt komuttan önce girse de değer okunur', () => {
  // Kabuk yönlendirmeyi çıkarır: Codex -c service_tier=fast alır.
  denied(bash('codex exec -m gpt-6-astra -c model_reasoning_effort=high -c > -cservice_tier=default service_tier=fast -'), /service tier "fast"/);
  denied(bash('codex exec -cmodel=gpt-6-astra -c model_reasoning_effort=high -c service_tier=default -c >out model=gpt-0-unapproved -'), /gpt-0-unapproved/);
  denied(bash('codex exec -m >log gpt-0-unapproved -c model_reasoning_effort=high -c service_tier=default -'), /gpt-0-unapproved/);
  denied(ps('codex exec -m gpt-6-astra -c model_reasoning_effort=high -c > x service_tier=fast -'), /service tier "fast"/);
  // Alt komut aramasında da: codex -m >log gpt-x exec … Codex'e codex -m gpt-x exec … olarak gider.
  denied(bash('codex -m >log gpt-0-unapproved exec -'), /gpt-0-unapproved/);
  denied(bash('codex -c >log service_tier=fast exec -m gpt-6-astra -c model_reasoning_effort=high -'), /service tier "fast"/);
  // Yönlendirme araya girse de doğru değer geçer.
  allowed(bash('codex exec -m gpt-6-astra -c model_reasoning_effort=high -c >out service_tier=default -'));
  allowed(bash('codex exec -m 2>err gpt-6-astra -c model_reasoning_effort=high -c service_tier=default -'));
});

test('çok değerli seçenekten sonraki exec de denetlenir', () => {
  // --disable birden çok değer alır: plugins alt komut değildir, Codex exec çalıştırır.
  denied(bash('codex --disable apps plugins exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier=fast -'), /service tier "fast"/);
  denied(bash('codex --enable a b c exec -m gpt-0-unapproved -'), /gpt-0-unapproved/);
  allowed(bash('codex --disable apps plugins exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier=default -'));
  // exec/review geçmeyen codex komutları çağrı sayılmaz.
  allowed(bash('codex login'));
  allowed(bash('codex sandbox -P :workspace -C w node x.js'));
  // Hangi sözcüğün alt komut olduğu metinden çıkarılamaz (--image a.png login … exec): exec/review geçen her codex
  // komutu çağrı sayılır. Bilinen yanlış alarmlar, güvenli taraf:
  denied(bash('codex help exec'), /without a model/);
  denied(bash('codex resume --last review'), /without a model/);
  denied(bash('codex --image a.png login -m gpt-0-unapproved exec -'), /gpt-0-unapproved/);
  denied(bash('codex --disable help exec -m gpt-0-unapproved -'), /gpt-0-unapproved/);
  denied(bash('codex --disable apps --image a.png resume --no-alt-screen exec -m gpt-0-unapproved -'), /gpt-0-unapproved/);
  denied(bash('codex --enable=x y exec -m gpt-0-unapproved -'), /gpt-0-unapproved/);
  // -i/--image da birden çok değer alır; konumsal bir sözcük de exec'ten önce gelebilir.
  denied(bash('codex --image a.png b.png -m gpt-6-astra -c model_reasoning_effort=high -c service_tier=fast exec -'), /service tier "fast"/);
  denied(bash('codex -i a.png b.png e -m gpt-0-unapproved -'), /gpt-0-unapproved/);
  denied(bash('codex hello exec -m gpt-0-unapproved -'), /gpt-0-unapproved/);
  denied(bash('codex hello review -c review_model=gpt-0-unapproved'), /gpt-0-unapproved/);
});

test('heredoc/here-string önündeki sayı ve {ad} öneki ayırt edilemediği için engellenir', () => {
  denied(bash('codex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier=default -c 0<<<hello service_tier=fast -'), /cannot be told apart/);
  denied(bash('codex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier=default -c {fd}>x service_tier=fast -'), /cannot be told apart/);
  denied(bash("codex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier=default -c 0<<'Q' service_tier=fast -\nbody\nQ"), /cannot be told apart/);
  // Sayısız yönlendirmeler ve bitişik sayılı > yönlendirmesi sorun değil.
  allowed(bash('codex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier=default - <<<hello'));
  allowed(bash('codex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier=default - 2>err'));
});

test('denemedeki onay trialUntil gününün sonunda biter; bozuk tarih onayı kaldırır', () => {
  const { trialActive } = require('./model-guard.cjs');
  const reg = JSON.parse(JSON.stringify(registry));
  const base = { status: 'approved', role: 'frontier', efforts: ['high'], serviceTier: 'default' };
  reg.codex['gpt-0-trial'] = { ...base, trialUntil: '2999-12-31' };
  reg.codex['gpt-0-expired'] = { ...base, trialUntil: '2000-01-01' };
  reg.codex['gpt-0-badtrial'] = { ...base, trialUntil: 'soon' };
  reg.codex['gpt-0-feb31'] = { ...base, trialUntil: '2026-02-31' };
  reg.codex['gpt-0-numtrial'] = { ...base, trialUntil: 20261219 };
  const cmd = s => bash(`codex exec -m ${s} -c model_reasoning_effort="high" -c service_tier="default" -s read-only -`);
  assert.deepStrictEqual(check(cmd('gpt-0-trial'), reg), []);
  for (const s of ['gpt-0-expired', 'gpt-0-badtrial', 'gpt-0-feb31', 'gpt-0-numtrial']) {
    assert.match(check(cmd(s), reg).join(' '), /not approved/, s);
  }
  const e = { status: 'approved', trialUntil: '2026-12-19' };
  assert.strictEqual(trialActive(e, Date.parse('2026-12-19T23:59:59.999Z')), true);
  assert.strictEqual(trialActive(e, Date.parse('2026-12-20T00:00:00.000Z')), false);
  assert.strictEqual(trialActive({ status: 'approved' }), true);
});

test('Claude modelinin denemesi bitince Agent çağrısı engellenir', () => {
  const reg = JSON.parse(JSON.stringify(registry));
  reg.claude['claude-zz-9-9'] = { status: 'approved', role: 'reviewer', trialUntil: '2000-01-01' };
  reg.claude['claude-zz-9-8'] = { status: 'approved', role: 'reviewer', trialUntil: '2999-12-31' };
  const call = model => agent({ description: 'x', prompt: 'x', subagent_type: 'general-purpose', model });
  assert.ok(check(call('claude-zz-9-9'), reg).length > 0, 'süresi dolan deneme engellenmeliydi');
  assert.deepStrictEqual(check(call('claude-zz-9-8'), reg), []);
});

// Gölge deneme: claude bloğunda role: security taşıyan model yalnızca salt okunur claude -p incelemesiyle çalışır.
// Agent/Task çağrısı alt ajan tipinin araçlarını (kabuk, yazma) verirdi; deneme sürerken de engellenir.
test('claude bloğunda security rolündeki model alt ajan olarak çağrılamaz, claude -p incelemesi geçer', () => {
  const reg = JSON.parse(JSON.stringify(registry));
  reg.claude['claude-zz-9-7'] = { status: 'approved', role: 'security', trialUntil: '2999-12-31' };
  reg.claude['claude-zz-9-6'] = { status: 'approved', role: 'security' };
  const D = /security role in the claude block/;
  for (const tool_name of ['Agent', 'Task']) {
    for (const model of ['claude-zz-9-7', 'claude-zz-9-6', 'claude-zz-9-7[1m]']) {
      for (const subagent_type of ['general-purpose', 'reviewer-high', 'Explore']) {
        const issues = check({ tool_name, tool_input: { description: 'x', prompt: 'Edit files and run commands.', subagent_type, model } }, reg);
        assert.match(issues.join(' '), D, `${tool_name} ${model} ${subagent_type} engellenmeliydi`);
      }
    }
  }
  // Şartlardaki salt okunur inceleme çağrısı geçmeye devam eder.
  allowedWith(reg, bash('claude -p --model claude-zz-9-7 --effort high --output-format json --no-session-persistence --tools Read,Glob,Grep --permission-mode manual --permission-prompts none --strict-mcp-config --mcp-config \'{"mcpServers":{}}\' --setting-sources "" --settings \'{"advisorModel":""}\' --add-dir /tmp/claude/s/golge --add-dir /home/u/.agents/skills < /tmp/claude/s/golge/istek.txt > /tmp/claude/s/golge/cikti.json 2>&1'));
  // Öteki Claude modellerinin ve takma adların Agent çağrısı değişmez.
  allowedWith(reg, agent({ description: 'x', prompt: 'x', subagent_type: 'reviewer-high', model: 'opus' }));
  allowedWith(reg, agent({ description: 'x', prompt: 'x', subagent_type: 'advisor-high', model: 'fable' }));
  allowedWith(reg, agent({ description: 'x', prompt: 'x', subagent_type: 'general-purpose', model: 'claude-opus-5-6' }));
});

test('gerçek kayıt: claude bloğunda security rolündeki her model denemededir ve alt ajan olarak engellenir', () => {
  const sec = Object.entries(registry.claude).filter(([, e]) => e && e.status === 'approved' && e.role === 'security');
  for (const [id, e] of sec) {
    assert.ok(Object.prototype.hasOwnProperty.call(e, 'trialUntil'), `${id}: claude bloğunda security yalnızca gölge deneme olarak durur`);
    assert.ok(check(agent({ description: 'x', prompt: 'x', subagent_type: 'general-purpose', model: id }), registry).length > 0, `${id} alt ajan olarak engellenmeliydi`);
  }
});

test('güvenlik rolündeki modelin kısıtları deneme sürerken de bittikten sonra da kalır', () => {
  const reg = JSON.parse(JSON.stringify(registry));
  const sec = { status: 'approved', role: 'security', efforts: ['high'], serviceTier: 'default', cyberAccessProgram: 'daybreak_blue' };
  reg.codex['gpt-0-sectrial'] = { ...sec, trialUntil: '2999-12-31' };
  reg.codex['gpt-0-secdone'] = { ...sec, trialUntil: '2000-01-01' };
  for (const s of ['gpt-0-sectrial', 'gpt-0-secdone']) {
    const issues = check(bash(`codex exec -m ${s} -c model_reasoning_effort="high" -c service_tier="default" -s workspace-write -C ../wt -`), reg);
    assert.ok(issues.length > 0, s + ' engellenmeliydi');
  }
  assert.match(check(bash('codex exec -m gpt-0-sectrial -c model_reasoning_effort="high" -c service_tier="default" -s workspace-write -C ../wt -'), reg).join(' '), /security role/);
});

test('Claude takma adı ve default, ailede süresi dolmuş deneme varken engellenir', () => {
  const reg = JSON.parse(JSON.stringify(registry));
  const call = model => agent({ description: 'x', prompt: 'x', subagent_type: 'general-purpose', model });
  for (const fam of ['fable', 'opus', 'sonnet', 'haiku']) {
    const r = JSON.parse(JSON.stringify(reg));
    r.claude[`claude-${fam}-9-9`] = { status: 'approved', role: 'reviewer', trialUntil: '2000-01-01' };
    assert.ok(check(call(fam), r).length > 0, fam + ' takma adı engellenmeliydi');
    assert.ok(check(call('default'), r).length > 0, 'default engellenmeliydi (' + fam + ')');
    if (fam === 'opus' || fam === 'sonnet') assert.ok(check(call('opusplan'), r).length > 0, 'opusplan engellenmeliydi (' + fam + ')');
    r.claude[`claude-${fam}-9-9`].trialUntil = '2999-12-31';
    assert.deepStrictEqual(check(call(fam), r), [], fam + ' süren denemeyle geçmeli');
  }
  const bad = JSON.parse(JSON.stringify(reg));
  bad.claude['claude-fable-9-9'] = { status: 'approved', role: 'reviewer', trialUntil: 'later' };
  assert.ok(check(call('fable'), bad).length > 0, 'bozuk tarih takma adı da engellemeli');
});

test('advisor rolündeki model yalnızca salt okunur danışmada kullanılır', () => {
  const reg = JSON.parse(JSON.stringify(registry));
  reg.codex['gpt-0-adv'] = { status: 'approved', role: 'advisor', efforts: ['high'], serviceTier: 'default', trialUntil: '2999-12-31' };
  const pre = 'codex exec -m gpt-0-adv --ignore-user-config --ignore-rules --disable apps --disable plugins -c windows.sandbox="unelevated" -c model_reasoning_effort="high" -c service_tier="default" -s read-only --skip-git-repo-check';
  const call = pre + ' -C C:/Users/u/AppData/Local/Temp/claude/s -';
  const req = 'C:/Users/u/AppData/Local/Temp/claude/s/q.txt', out = 'C:/Users/u/AppData/Local/Temp/claude/s/a.md';
  assert.deepStrictEqual(check(bash(`${call} < ${req} > ${out} 2>&1`), reg), []);
  assert.deepStrictEqual(check(ps(`Get-Content -Raw ${req} | ${call} > ${out} 2>&1`), reg), []);
  // MCP'siz zarf olmadan (kullanıcı ayarındaki MCP sunucuları ve execpolicy kuralları yüklenir) engellenir.
  assert.match(check(bash(`codex exec -m gpt-0-adv -c model_reasoning_effort="high" -c service_tier="default" -s read-only --skip-git-repo-check - < ${req} > ${out} 2>&1`), reg).join(' '), /advisor role/);
  // Çalışma klasörü Claude'un geçici klasörü olmalı: proje klasörü (.codex/config.toml), ağ paylaşımı, ../ ya da -C'siz çağrı engellenir.
  for (const dir of [' -C C:/All_Project/repo', ' -C //attacker/share', ' -C ../../other', ' -C C:/Users/u/AppData/Local/Temp/claude/../x', '']) {
    assert.match(check(bash(`${pre}${dir} - < ${req} > ${out} 2>&1`), reg).join(' '), /advisor role/, dir || 'no -C');
  }
  // Kullanıcı adı yerine '..' (C:/Users/../AppData/…) geçici klasör kökü sayılmaz.
  const dotdot = 'C:/Users/../AppData/Local/Temp/claude/s';
  assert.match(check(bash(`${pre} -C ${dotdot} - < ${dotdot}/q.txt > ${dotdot}/a.md 2>&1`), reg).join(' '), /advisor role/);
  const secReg = JSON.parse(JSON.stringify(registry));
  const secCall = 'codex exec -m gpt-5.6-sol --cyber-access-program daybreak_blue --ignore-user-config --ignore-rules --disable apps --disable plugins -c windows.sandbox="unelevated" -c model_reasoning_effort="high" -c service_tier="default" -s read-only -C C:/All_Project/wt -';
  assert.deepStrictEqual(check(bash(`${secCall} < ${req} > ${out} 2>&1`), secReg), []);
  assert.match(check(bash(`${secCall} < ${dotdot}/q.txt > ${dotdot}/a.md 2>&1`), secReg).join(' '), /security role/);
  // Model adı çalışırken eklenirse (xargs) ham komut taraması yakalar.
  assert.match(check(bash('printf "%s\\n" "-m gpt-0-adv" | xargs codex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier=default -s workspace-write -C ../wt "edit files"'), reg).join(' '), /advisor role/);
  const bad = [
    bash('codex exec -m gpt-0-adv -c model_reasoning_effort="high" -c service_tier="default" -s workspace-write -C ../wt -'),
    bash('codex exec -m gpt-0-adv -c model_reasoning_effort="high" -c service_tier="default" -'),
    bash('codex exec -m gpt-0-adv --cyber-access-program standard -c model_reasoning_effort="high" -c service_tier="default" -s read-only -'),
    bash('codex review --uncommitted -c review_model="gpt-0-adv" -c model_reasoning_effort="high" -c service_tier="default" -c sandbox_mode="read-only"'),
    bash('codex exec -m gpt-0-adv -c model_reasoning_effort="high" -c service_tier="default" -s read-only "explain this"'),
    bash('codex exec -m gpt-0-adv -c model_reasoning_effort="high" -c service_tier="default" -s read-only --full-auto -'),
    agent({ subagent_type: 'codex:codex-rescue', prompt: '--model gpt-0-adv --effort high\nFix it.' }),
  ];
  for (const input of bad) assert.match(check(input, reg).join(' '), /advisor role/, JSON.stringify(input).slice(0, 120));
});

// scene-author: advisor kalıbının eşi (-C Claude'un geçici klasörü, --no-subagents); yalnızca proje klasörü
// kullanıcı düzeyindeki project-roles.json'da listelenen (ya da '…/Ad-*' ile aynı üst klasördeki worktree)
// Claude oturumlarında.
test('scene-author rolündeki model yalnızca listelenen projenin oturumunda salt okunur çağrılır', () => {
  const fs = require('fs');
  const os = require('os');
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'mg-scene-'))).replace(/\\/g, '/');
  const cleanup = [root];
  for (const d of ['Studio', 'Studio-wt', 'Studiox', 'Other']) fs.mkdirSync(`${root}/${d}`);
  let link = true;
  try { fs.symlinkSync(`${root}/Other`, `${root}/Studio-link`, 'junction'); } catch { link = false; }
  try {
    const reg = JSON.parse(JSON.stringify(registry));
    reg.codex['gpt-0-scene'] = { status: 'approved', role: 'scene-author', efforts: ['high'], serviceTier: 'default', trialUntil: '2999-12-31' };
    const local = { 'scene-author': [`${root}/Studio`, `${root}/Studio-*`] };
    const T = 'C:/Users/u/AppData/Local/Temp/claude/s';
    const req = `${T}/q.txt`, out = `${T}/a.md`;
    const call = `codex exec -m gpt-0-scene --ignore-user-config --ignore-rules --disable apps --disable plugins -c windows.sandbox="unelevated" --no-subagents --disable multi_agent_v2 -c model_reasoning_effort="high" -c service_tier="default" -s read-only --skip-git-repo-check -C ${T} -`;
    const ok = `${call} < ${req} > ${out} 2>&1`;
    const D = /scene-author role/;
    for (const dir of [`${root}/Studio`, `${root}/Studio/`, `${root}/Studio-wt`, ...(process.platform === 'win32' ? [`${root}/Studio`.replace(/\//g, '\\')] : [])])
      assert.deepStrictEqual(check(bash(ok), reg, local, dir), [], dir);
    assert.deepStrictEqual(check(bash(ok.replace(' --skip-git-repo-check', '')), reg, local, `${root}/Studio`), []);
    assert.deepStrictEqual(check(ps(`Get-Content -Raw ${req} | ${call} > ${out} 2>&1`), reg, local, `${root}/Studio`), []);
    // Varsayılan proje klasörü girdinin cwd'sidir.
    assert.deepStrictEqual(check({ ...bash(ok), cwd: `${root}/Studio` }, reg, local), []);
    // Listede olmayan, düz ön ekle eşleşen, '..' içeren, göreli, var olmayan ya da bağlantıyla dışarı giden proje; liste ya da proje yoksa hiçbiri.
    for (const dir of [`${root}/Studiox`, `${root}/Other`, `${root}/Studio/../Other`, 'Studio', `${root}/Studio-nope`, undefined, ...(link ? [`${root}/Studio-link`] : [])])
      assert.match(check(bash(ok), reg, local, dir).join(' '), D, String(dir));
    assert.match(check(bash(ok), reg, {}, `${root}/Studio`).join(' '), D);
    assert.match(check(bash(ok), reg, undefined, `${root}/Studio`).join(' '), D);
    assert.match(check(bash(ok), reg, { 'scene-author': `${root}/Studio` }, `${root}/Studio`).join(' '), D);
    const bad = [
      bash(ok.replace('read-only', 'workspace-write')),
      bash(ok.replace('"high"', '"xhigh"')),
      bash(ok.replace(' --no-subagents', '')),
      bash(ok.replace(' --disable multi_agent_v2', '')),
      bash(ok.replace(` -C ${T}`, ` -C ${root}/Studio`)),
      bash(ok.replace(' -s ', ' --add-dir /etc -s ')),
      bash(ok.replace(' -C ', ' --cyber-access-program standard -C ')),
      bash(ok.replace(/ - </, ' "write a scene" <')),
      bash(`cd ${root}/Studio && ${ok}`),
      bash(`${ok}; echo done`),
      bash(`codex exec -m gpt-0-scene -c model_reasoning_effort="high" -c service_tier="default" -s read-only -C ${T} -`),
      bash('codex review --uncommitted -c review_model="gpt-0-scene" -c model_reasoning_effort="high" -c service_tier="default"'),
      agent({ subagent_type: 'codex:codex-rescue', prompt: '--model gpt-0-scene --effort high\nWrite the scene.' }),
    ];
    for (const input of bad) assert.match(check(input, reg, local, `${root}/Studio`).join(' '), D, JSON.stringify(input).slice(0, 160));
    // Dosya sisteminin kökündeki '*' girdisi (/* ya da C:/*) kökün hemen altındaki klasörü kapsar, daha derindekini değil.
    const top = root.match(/^(?:[A-Za-z]:)?\/[^/]+/)[0];
    const rootStar = `${top.slice(0, top.lastIndexOf('/') + 1)}*`;
    assert.deepStrictEqual(check(bash(ok), reg, { 'scene-author': [rootStar] }, top), [], rootStar);
    assert.match(check(bash(ok), reg, { 'scene-author': [rootStar] }, `${root}/Studio`).join(' '), D);
    // Hook süreci listeyi kaydın yanındaki project-roles.json'dan, proje klasörünü CLAUDE_PROJECT_DIR'den okur.
    const regFile = `${root}/registry.json`;
    fs.writeFileSync(regFile, JSON.stringify(reg));
    const env = { CLAUDE_PROJECT_DIR: `${root}/Studio` };
    assert.match(runHook(bash(ok), env, undefined, regFile).stdout, D);
    fs.writeFileSync(`${root}/project-roles.json`, JSON.stringify(local));
    assert.strictEqual(runHook(bash(ok), env, undefined, regFile).stdout, '');
    assert.match(runHook(bash(ok), { ...env, CLAUDE_PROJECT_DIR: `${root}/Other` }, undefined, regFile).stdout, D);
  } finally {
    for (const d of cleanup) fs.rmSync(d, { recursive: true, force: true });
  }
});

// README "Bilinen açık boşluklar", 2026-12-19'da kapatıldı: iç içe kabukta betik bayrağından (ve değer alan
// seçenekten) sonraki yönlendirme betik sanılıyordu.
test('iç içe kabukta betik bayrağından sonraki yönlendirme betik sayılmaz', () => {
  const S = "'codex exec -m gpt-0-unapproved -'";
  for (const c of [
    `bash -c > /dev/null ${S}`, `sh -c 2>&1 ${S}`, `bash -c >log -- 2>&1 ${S}`, `bash -c <<< input ${S}`,
    `bash -c <<'EOF' ${S}\ndata\nEOF`, `bash -o > /dev/null pipefail -c ${S}`, `bash --rcfile > x f -c ${S}`,
    `bash -c 2>x ${S}`,
    // Önündeki sayı ya da {ad} yönlendirmenin parçası mı (0<<<x) ayrı argüman mı (0 <<<x) ayırt edilemez:
    // ikisi de taranır.
    `bash -c 0<<<x ${S}`, `bash -c 0 <<<x ${S}`, `bash -c {fd}>x ${S}`,
  ]) denied(bash(c), /unapproved/);
  // Here-string işleneni betiğin standart girdisidir, betik değil.
  allowed(bash(`bash -c <<< ${S} 'echo ok'`));
  allowed(bash("bash -c > /dev/null 'echo ok'"));
  allowed(bash("bash -c > /dev/null 'codex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier=default -'"));
});

// README "Bilinen açık boşluklar", 2026-12-19'da kapatıldı: düz yazılmış betik çalıştırıcıları.
test('bash eval betiği denetlenir', () => {
  const U = 'codex exec -m gpt-0-unapproved -';
  for (const c of [
    `eval "${U}"`, `builtin eval "${U}"`, `command eval "${U}"`, `\\eval '${U}'`, `eval -- "${U}"`,
    `eval 2>/dev/null "${U}"`, 'command eval "codex exec" "-m gpt-0-unapproved -"', `if true; then eval "${U}"; fi`,
    `! eval "${U}"`, `time eval "${U}"`, `eval "eval '${U}'"`, "eval 'claude -p --model gpt-0-unapproved hi'",
  ]) denied(bash(c), /unapproved/);
  allowed(bash('eval "printf marker"'));
  allowed(bash("eval 'codex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier=default -'"));
  // Yalnızca tam "eval" sözcüğü: bu depodaki eval klasörü ve metin araçlarının argümanı çalıştırıcı değildir.
  allowed(bash(`git add claude/models/eval && git commit -m "${U}"`));
  allowed(bash(`echo eval "${U}"`));
  allowed(bash(`grep -rn eval "${U}" claude/`));
});

test('PowerShell ifade çalıştırıcılarındaki dizgiler denetlenir', () => {
  const U = 'codex exec -m gpt-0-unapproved -';
  for (const c of [
    `iex "${U}"`, `iEx '${U}'`, `Invoke-Expression "${U}"`, `Invoke-Expression -Command "${U}"`,
    `Invoke-Expression -Command:"${U}"`, `"${U}" | iex`, `Write-Output "${U}" | Invoke-Expression`,
    `iex ("${U}")`, `$s = "${U}"; iex $s`, `[scriptblock]::Create("${U}").Invoke()`,
    `iex "claude -p --model gpt-0-unapproved hi"`,
  ]) denied(ps(c), /unapproved/);
  allowed(ps('Invoke-Expression -Command:"Write-Output marker"'));
  allowed(ps("iex 'codex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier=default -'"));
  // Çalıştırıcı yoksa ya da yalnızca bir metin aracının argümanıysa dizgi komut sayılmaz.
  allowed(ps(`Write-Output "${U}"`));
  allowed(ps(`Write-Output iex '${U}'`));
});

// 2026-12-19 inceleme bulguları (Codex genel ve güvenlik, Claude güvenlik, otomatik inceleme).
test('eval betiği ek olarak taranır; listenin kalanı yine taranır (gerileme yok)', () => {
  denied(bash(`find . -name eval -o -name "'" -exec codex exec -m gpt-0-unapproved - \\;`), /unapproved/);
  denied(bash(`eval "echo \\$'a\\\\'b' ;" codex exec -m gpt-0-unapproved -`), /unapproved/);
  // Lexer'ın ayırt edemediği önek (0<<<x) eval'den sonra da opaque kalır.
  denied(bash('eval codex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier=default - 0<<<x'), /cannot be told apart/);
});

test('ardışık belirsiz önekler, önekten sonraki -- ve seçenek değerindeki önek', () => {
  const S = "'codex exec -m gpt-0-unapproved -'";
  for (const c of [
    `bash -c 0<<<x 1<<<y ${S}`, `bash -c {a}<<<x {b}<<<y ${S}`, `bash -c 0<<<x 1<<<y 2<<<z ${S}`, `bash -c 0<<<x -- ${S}`,
    `bash -c {a}<<<x -- ${S}`, `bash -c 0<<A 3<<B ${S}\na\nA\nb\nB`, `bash -o 0<<<x pipefail -c ${S}`,
    `bash --rcfile {a}<<<x f -c ${S}`, `bash -o 0 <<<x -c ${S}`, `bash -o 0<<<x 1<<<y pipefail -c ${S}`,
  ]) denied(bash(c), /unapproved/);
});

test('ifade çalıştırıcılarının nitelikli ve bitişik yazımları, here-string gövdeleri', () => {
  const U = 'codex exec -m gpt-0-unapproved -';
  for (const c of [
    `iex("${U}")`, `Invoke-Expression("${U}")`, `Microsoft.PowerShell.Utility\\Invoke-Expression "${U}"`,
    `[System.Management.Automation.ScriptBlock]::Create("${U}").Invoke()`, `[ScriptBlock]::Create('${U}').Invoke()`,
    `$ExecutionContext.InvokeCommand.InvokeScript("${U}")`, `$ExecutionContext.InvokeCommand.NewScriptBlock("${U}").Invoke()`,
    `'${U}' | %{iex $_}`, `if ($true) {iex '${U}'}`,
    `iex @'\n${U}\n'@`, `@"\n${U}\n"@ | iex`, `$s = @"\n${U}\n"@\nInvoke-Expression $s`,
  ]) denied(ps(c), /unapproved/);
  // Çalıştırıcı yoksa here-string gövdesi düz metindir.
  allowed(ps(`Write-Output @'\n${U}\n'@`));
  allowed(ps(`$body = @"\n${U}\n"@\nSet-Content x.txt $body`));
});

test('bash süreç ikamesi argümandır: içi taranır, çağrıyı bölmez', () => {
  const U = 'codex exec -m gpt-0-unapproved -';
  denied(bash(`bash -c > >(cat) "${U}"`), /unapproved/);
  denied(bash(`eval > >(cat) "${U}"`), /unapproved/);
  denied(bash(`cat <(${U})`), /unapproved/);
  // README örneği: ) sonrasındaki seçenekler de aynı çağrının argümanıdır (katman fast).
  denied(bash('codex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier=default -o >(cat) -c service_tier=fast -'));
  allowed(bash('diff <(sort a) <(sort b)'));
});

// 2026-12-19 düzeltme turu 2 bulguları.
test('seçenek değerindeki önek bir sonraki seçeneği yutmaz; bayrak aranırken gelen önek de taranır', () => {
  const S = "'codex exec -m gpt-0-unapproved -'";
  for (const c of [
    `bash --rcfile 0 <<<x -o pipefail -c ${S}`, `bash --rcfile 0 >x -o pipefail -c ${S}`, `bash --init-file {a} <<<x -o pipefail -c ${S}`,
    `bash --rcfile 0 <<<x --init-file f -c ${S}`, `sh --init-file 3 <<EOF -o errexit -c ${S}\nbody\nEOF`, `bash -O 0 <<<x -o pipefail -c ${S}`,
    // Önek betik bayrağı aranırken gelirse (bash 0<<<x -c …) yönlendirme okuması da denenir.
    `bash 0<<<x -c ${S}`, `sh 0<<<x -c ${S}`, `bash -e 0<<<x -c ${S}`, `bash {a}>x -c ${S}`,
  ]) denied(bash(c), /unapproved/);
});

test('önekli ya da sözcük içindeki süreç ikamesi çağrıyı bölmez', () => {
  const ok = 'codex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier=default';
  for (const c of [
    `${ok} -o 2>(cat) -c model=gpt-0-unapproved -`, `${ok} >/>(cat) -c model=gpt-0-unapproved -`, `${ok} 2>/>(cat) -c model=gpt-0-unapproved -`,
  ]) denied(bash(c), /unapproved/);
  // bash'te ölçüldü: 2>(…) bir argümandır (2/dev/fd/N), >/>(…) hedefi //dev/fd/N olan bir yönlendirmedir;
  // >>( ve &>( sözdizimi hatasıdır. Önceki biçimler bozulmaz.
  allowed(bash('diff <(sort a) 2>(cat) <(sort b)'));
  denied(bash('cat 2>(codex exec -m gpt-0-unapproved -)'), /unapproved/);
});

test('PowerShell üye erişiminde boşluk, satır sonu ve yorum çalıştırıcıyı gizlemez', () => {
  const U = 'codex exec -m gpt-0-unapproved -';
  for (const c of [
    `[System.Management.Automation.ScriptBlock]::\nCreate("${U}").Invoke()`, `[ScriptBlock]:: Create("${U}").Invoke()`,
    `[ScriptBlock] ::Create("${U}").Invoke()`, `$ExecutionContext.InvokeCommand.\nInvokeScript("${U}")`,
    `$ExecutionContext.InvokeCommand. InvokeScript("${U}")`, `$ExecutionContext.InvokeCommand. NewScriptBlock("${U}").Invoke()`,
    `[ScriptBlock]::<#c#>Create("${U}").Invoke()`,
  ]) denied(ps(c), /unapproved/);
});

// 2026-12-19 tur sınırı sonrası birlikte düzeltilen bulgular (bash'te ölçüldü).
test('bash betik bayrağından sonra seçenekleri ayrıştırır; betik ilk seçenek olmayan sözcüktür', () => {
  const S = "'codex exec -m gpt-0-unapproved -'";
  for (const c of [
    `bash -c -e ${S}`, `bash -c -o pipefail ${S}`, `sh -c +e ${S}`, `bash -c -O extglob ${S}`, `bash -c -c ${S}`,
    `bash -c -ec -- ${S}`, `bash -c -e -- ${S}`, `bash -c >x -c ${S}`, `bash -c -o 0<<<x pipefail ${S}`,
    // Kümedeki her o/O bir değer alır (bash'te ölçüldü).
    `bash -co pipefail ${S}`, `bash -oc pipefail ${S}`, `bash -cO extglob ${S}`, `bash -c -oo pipefail errexit ${S}`,
    `bash -c -oO pipefail extglob ${S}`, `bash -oo pipefail errexit -c ${S}`, `bash -oe pipefail -c ${S}`,
    // Tek tireli uzun seçenekler değer almaz; içlerindeki o harfi -c'yi yutmamalı.
    `bash -login -c ${S}`, `bash -noprofile -c ${S}`, `bash -posix -c ${S}`, `bash -norc -login -c ${S}`, `bash -norc --rcfile f -c ${S}`, `bash -restricted --rcfile f -c ${S}`, `bash -restricted --rcfile -- -c ${S}`,
    // Tek başına - seçenekleri bitirir, + boş kümedir (bash, sh, zsh'te ölçüldü).
    `bash -c - ${S}`, `bash -c + ${S}`, `bash -ce - ${S}`, `bash -c -e - ${S}`, `bash -c -o pipefail - ${S}`, `bash -c + -- ${S}`, `sh -c - ${S}`,
    // + kümesindeki c ve tek tireli -init-file / -rcfile (bash'te ölçüldü).
    `bash +c ${S}`, `bash +ec ${S}`, `bash -e +c ${S}`, `sh +c ${S}`, `bash -init-file /dev/null -c ${S}`,
    `bash -norc -init-file f -c ${S}`, `bash -rcfile f -c ${S}`,
  ]) denied(bash(c), /unapproved/);
  allowed(bash("bash -c -e 'echo ok'"));
});

test('harfli sözcüğe bitişik süreç ikamesi sözcüğü bölmez', () => {
  const S = "'codex exec -m gpt-0-unapproved -'";
  for (const c of [`bash --rcfile x<(true) -c ${S}`, `bash --init-file a<(:) -c ${S}`, `bash --rcfile {a}<(:) -c ${S}`]) denied(bash(c), /unapproved/);
  denied(bash('codex exec -m gpt-6-astra -c model_reasoning_effort=high -c service_tier=default -o2>(cat) -c model=gpt-0-unapproved -'), /unapproved/);
});

test('PowerShell üye operatöründen sonraki satır yorumu çalıştırıcıyı gizlemez', () => {
  const U = 'codex exec -m gpt-0-unapproved -';
  for (const c of [
    `[ScriptBlock]::#c\nCreate("${U}").Invoke()`, `$ExecutionContext.InvokeCommand.#c\nInvokeScript("${U}")`,
    `$ExecutionContext.InvokeCommand.#c\r\nNewScriptBlock("${U}").Invoke()`, `[ScriptBlock]::<#a#>#b\nCreate("${U}").Invoke()`,
    // PowerShell tek başına CR'yi de satır sonu sayar.
    `[ScriptBlock]::#c\rCreate("${U}").Invoke()`, `$ExecutionContext.InvokeCommand.#c\rInvokeScript("${U}")`,
    `$ExecutionContext.InvokeCommand.#c\rNewScriptBlock("${U}").Invoke()`,
  ]) denied(ps(c), /unapproved/);
});

test('baştaki yönlendirmenin hedefi komut adı sayılmaz; tırnaklı üye adı çalıştırıcıyı gizlemez', () => {
  const U = 'codex exec -m gpt-0-unapproved -';
  for (const c of [`>/tmp/cat eval "${U}"`, `>/tmp/x/cat sh -c "${U}"`, `2>/dev/null >/tmp/cat bash -c "${U}"`]) denied(bash(c), /unapproved/);
  allowed(bash(`>/tmp/x echo "${U}"`));
  for (const c of [
    `[ScriptBlock]:: 'Create'("${U}").Invoke()`, `$ExecutionContext.InvokeCommand. 'InvokeScript'("${U}")`,
    `[ScriptBlock]::#c\n'Create'(@'\n${U}\n'@).Invoke()`, `$ExecutionContext.InvokeCommand. "NewScriptBlock"("${U}").Invoke()`,
    `[ScriptBlock]:: \u2018Create\u2019("${U}").Invoke()`, `$ExecutionContext.InvokeCommand. \u201CNewScriptBlock\u201D("${U}").Invoke()`,
    `[ScriptBlock]::\u201ECreate\u201D("${U}").Invoke()`, `$ExecutionContext.InvokeCommand.\u201BInvokeScript\u2019("${U}")`,
  ]) denied(ps(c), /unapproved/);
});

test('PowerShell akıllı tırnakları ASCII tırnak gibi okunur', () => {
  const U = 'codex exec -m gpt-0-unapproved -';
  for (const c of [
    `iex \u201C${U}\u201D`, `iex \u2018${U}\u2019`, `powershell -Command \u201C${U}\u201D`, `& \u2018codex\u2019 exec -m gpt-0-unapproved -`,
    `iex @\u201C\n${U}\n\u201D@`, `\u201E${U}\u201D | iex`,
  ]) denied(ps(c), /unapproved/);
  allowed(ps(`Write-Output \u201C${U}\u201D`));
});

test('heredoc ayırıcısı bash gibi tam sözcüktür; baştaki heredoc ve atama komut adı sayılmaz', () => {
  const U = 'codex exec -m gpt-0-unapproved -';
  for (const c of [
    // bash'te ölçüldü: gövde x/cat (EOFx, xcat) satırında biter, sonraki satır çalışır.
    `cat <<x/cat\nx/cat\n${U}`, `cat <<EOF"x"\nEOFx\n${U}`, `cat <<x\\cat\nxcat\n${U}`, `cat <<x.y/z\nx.y/z\n${U}`,
    `<<x/cat eval "${U}"`, `<<x"cat" eval "${U}"`, `<< x/cat bash -c "${U}"`, `<<-x'/cat' sh -c "${U}"`,
    // bash'te ölçüldü: çift tırnak içindeki \" kaçıştır; ters bölü + satır sonu silinir; iç içe alt simge atamadır.
    `cat <<"x\\"/cat"\nx"/cat\n${U}`, `cat <<EO\\\nF\nEOF\n${U}`, `cat <<"EO\\\nF"\nEOF\n${U}`, `a[b[0]]=/cat eval "${U}"`,
    `>x a[b[0]]=/cat sh -c "${U}"`,
    `a=/cat eval "${U}"`, `a=/cat sh -c "${U}"`, `>/dev/null a=/cat eval "${U}"`, `2>&1 a=/cat sh -c "${U}"`, `<<<x a=/cat eval "${U}"`,
  ]) denied(bash(c), /unapproved/);
  allowed(bash(`cat <<'EOF'\n${U}\nEOF`));
  // Atamaya benzeyen baştaki sözcük tırnaklı bir komut adı da olabilir; komut metin aracı sayılmaz (eval taranır).
  allowed(bash(`a=1 cat "${U}"`));
  denied(bash(`"a=/x/sh" cat eval "${U}"`), /unapproved/);
});

test('okunamayan heredoc sonrası onaysız çağrı engellenir; akıllı tırnak iç içe kabukta harftir', () => {
  const U = 'codex exec -m gpt-0-unapproved -';
  const D = /unapproved|cannot be read/;
  for (const c of [
    // bash'te ölçüldü: son satır çalışır (<< burada heredoc değildir ya da ayırıcı farklı okunur).
    `x=a; echo \${x/<</y}\n${U}`, `x=a; echo \${x:-<<}\n${U}`, `echo $[2<<1]\n${U}`,
    `cat <<$'a'\na\n${U}`, `cat <<$"a"\na\n${U}`, `cat <<a$'x'\nax\n${U}\na$x`, `x=\`cat <<a\`\n${U}`,
    `cat <<x\rfoo\nx\rfoo\n${U}`, `cat <<"a\\"b"\na"b\n${U}`, `cat << a\\\nb\nab\n${U}`,
    // ${ … }, $[ … ], $(( … )), (( … )) içinde << kaydırmadır; \r bash'te ayırıcının ve satırın parçasıdır.
    `x=a; echo \${x/<<y z}\n${U}\ny`, `x=a; echo \${x/a; <<y}\n${U}\ny`, `echo $((1<<x))\n${U}\nx`, `((y=1<<x))\n${U}\nx`,
    `echo "$((1<<x))"\n${U}\nx`, `echo $[1<<x]\n${U}\nx`, `cat <<x\r\nx\r\n${U}\nx\r\r`, `cat <<x\na\\\r\nx\n${U}`,
    // Gövdeyi komut gibi okumak güvenli değildir: gövdedeki kesme işareti tırnak açar.
    `cat <<1\nit's\n1\n${U}`, `cat <<-1\nit's\n1\n${U}`, `cat <</x\nit's\n/x\n${U}`, `cat <<a <<1\na\nit's\n1\n${U}`,
    `cat <<x\nx\r\nit's\nx\n${U}`, `echo \\\${ ; cat <<E\nit's\nE\n${U}`, `cat <<$'\\x61'\nit's\na\n${U}`,
    `cat <<a$(x)\nit's\na$(x)\n${U}`, `cat <<"a$(echo ")")"\nit's\na$(echo ")")\n${U}`,
    // bash'te ölçüldü: ${ } içinde kaçışlı } ve ] kapatmaz, << heredoc değildir; extglob ayırıcısı @(x) bütündür.
    `x=a; echo \${x/\\}/<<#}\n${U}\n#}`, `x=a; echo \${x/]/<<#}\n${U}\n#}`, `x=a; echo \${x/\\]/<<#}\n${U}\n#}`,
    `shopt -s extglob\ncat <<@(x)\nhi\n@(x)\n${U}\n@`, `shopt -s extglob\ncat <<*(x)\nhi\n*(x)\n${U}\n*`,
    `shopt -s extglob\ncat <<!(x)\nhi\n!(x)\n${U}\n!`, `shopt -s extglob\ncat <<a@(x)\nhi\na@(x)\n${U}\na`,
    // bash'te ölçüldü: ${ } içindeki ( alt kabuk açmaz; iç içe liste açık genişletmeyi bilmeden << okumamalı.
    `x=a; echo \${x/(/<<#}\n${U}\n#}`, `x=a; echo \${x/a@(/<<#}\n${U}\n#}`, `x=a; echo \${x/((/<<#}\n${U}\n#}`,
    // bash'te ölçüldü: $[ … ] içinde dizi alt simgesinin ] karakteri genişletmeyi kapatmaz.
    `a=(1); echo $[a[0] << 1]\n${U}\n1]`, `a=(1); echo $[a[a[0]] << 1]\n${U}\n1]`,
    // bash'te ölçüldü: aynı satırda kapanan listedeki heredoc'un gövdesi sonraki satırdadır.
    `(cat <<EOF)\nit's\nEOF\n${U}`, `(cat <<'EOF')\nit's\nEOF\n${U}`, `cat <(cat <<EOF)\nit's\nEOF\n${U}`, `echo $(cat <<EOF)\nit's\nEOF\n${U}`,
    // bash'te ölçüldü: $( … ) içindeki ${ … }'de ) listeyi kapatmaz.
    `echo $(echo \${x/)/<<EOF}\n${U}\nEOF}\n)`, `cat <(echo \${x/)/<<EOF}\n${U}\nEOF}\n)`, `(echo \${x/)/<<EOF}\n${U}\nEOF}\n)`,
    `echo "$(echo \${x/)/<<EOF}\n${U}\nEOF}\n)"`,
  ]) denied(bash(c), D);
  // bash'te ölçüldü: ayrı sözcüklerdeki $ ve { genişletme açmaz; ) alt kabuğu kapatır, heredoc gerçektir.
  allowed(bash(`x=$(true $ {) <<'EOF'\n${U}\nEOF`));
  // bash'te ölçüldü: boşa çıkan tırnaksız genişletme kaybolur, betik sonraki sözcüktür.
  for (const c of [`bash -c $x '${U}'`, `bash -c \${x/<<x} '${U}'`, `sh -c $(true) '${U}'`, `bash -c -e \${x} '${U}'`, `bash $x -c '${U}'`, `bash $x \${x/<<x} +c '${U}'`, `sh $(true) -c '${U}'`]) denied(bash(c), D);
  // Gövde düz metindir: ayırıcı güvenle okunur ve bitiş satırı bash'inkiyle aynıdır.
  for (const c of [`cat <<'EOF'\n${U}\nEOF`, `echo '\${' <<'EOF'\n${U}\nEOF`, `echo $((1+2)) <<'EOF'\n${U}\nEOF`, `cat <<1\n${U}\n1`, `cat <<$x\n${U}\n$x`, `cat <<'EOF'\r\n${U}\r\nEOF\r`,
    `echo \\\${x <<'EOF'\n${U}\nEOF`, `x=a; echo \${x/\\}/y} <<'EOF'\n${U}\nEOF`,
    `x=a; echo \${x}; (cat <<'E'\n${U}\nE\n)`]) allowed(bash(c));
  // Kapanmayan heredoc her satırda yeniden aranınca karesel olmaz: bütçe denetim başınadır (iç içe gövdeler dahil).
  for (const many of [('cat <<a\n' + 'y\n'.repeat(50)).repeat(20000) + U, U + '\n' + ('cat <<E\n$(\n' + '<<a\n'.repeat(1950) + ')\nE\n').repeat(70)]) {
    const t0 = Date.now();
    denied(bash(many), /unapproved|too large|cannot be read/);
    assert.ok(Date.now() - t0 < 1500, `${Date.now() - t0} ms`);
  }
  for (const c of [`bash -c 'echo \u201Ca; ${U}; echo \u201D'`, `cmd /c 'echo \u201C & ${U} & echo \u201D'`]) denied(ps(c), /unapproved/);
});

test('heredoc ve ters tırnak sınırları bash gibi bulunur', () => {
  const U = 'codex exec -m gpt-0-unapproved -';
  const D = /unapproved|cannot be read/;
  for (const c of [
    // bash'te ölçüldü: ters tırnak ikamesi ham metindeki ilk kaçışsız ` ile biter; içindeki tırnak ya da heredoc taşmaz.
    `echo \`'\`; ${U}`, `echo "\`'\`"; ${U}`, `echo \`cat <<'EOF'\nhi\n\`; ${U}\nEOF`, `echo "\`cat <<EOF\nhi\n\`"; ${U}\nEOF`,
    // bash 5.3: $( … ) ve <( … ) içinde sınırlayıcıyla başlayıp sonra ) içeren satır heredoc'u bitirir.
    `echo "$(cat <<'EOF'\nmsg\nEOF)"\n${U}\nEOF`, `x=$(cat <<EOF\nhi\nEOF)\n${U}\nEOF`, `x=$(cat <<EOF\nhi\nEOF ${U} )\nEOF`,
    `cat <(cat <<'EOF'\nhi\nEOF)\n${U}\nEOF`, `x=$(cat <<-EOF\nhi\n\tEOF)\n${U}\nEOF`, `echo "$(cat <<EOF\nhi\nEOFx)"\n${U}\nEOF`,
    // Araya düz ( … ) ya da { … } girse de kural çevredeki $( … ) / <( … ) için geçerlidir.
    `echo $( ( cat <<EOF\nEOF)\n${U}\nEOF\n) )`, `echo $( { cat <<EOF\nEOF)\n${U}\nEOF\n} )`, `cat <( ( cat <<EOF\nEOF)\n${U}\nEOF\n) )`,
    // Dıştaki heredoc'un gövdesi düz ( … ) alt kabuğun ilk satırından ya da satırlara yayılan ${ }/$[ ] kapandıktan sonra okunur.
    `cat <<EOF; (\n'\nEOF\n${U}\n)`, `cat <<EOF && (\n'\nEOF\n${U}\n)`, `cat <<EOF; if (\n'\nEOF\n${U}\n) then :; fi`, `cat <<EOF; ( (\n'\nEOF\n${U}\n) )`,
    // Yalnızca komut konumundaki ( … ) alt kabuk gövdeyi erken okur; ((, ${x/( , $[( , [[ =~ ( ve a[( içinde gövde
    // kapanış satırından sonra gelir (bash 5.3'te ölçüldü). Lexer komut konumunu güvenle bilemez: belirsizdir.
    `cat <<EOF; [[ x =~ a|(\nEOF\n) ]]\n'\nEOF\n${U} #'`, `cat <<EOF; a[1|(\nEOF\n)]=x\n'\nEOF\n${U} #'`,
    `cat <<EOF; [[ x =~ (a|(\nEOF\n)) ]]\n'\nEOF\n${U} #'`, `cat <<EOF; a=([1|(\nEOF\n)]=x)\n'\nEOF\n${U} #'`,
    `cat <<EOF; a[( (\n1\n) )]=x; ${U}\nEOF`, `cat <<EOF; [[ x =~ ( ( (\n) ) ) ]]; ${U}\nEOF`,
    // extglob kapalıyken !( ayrılmış sözcük ! ve alt kabuktur; extglob grubu da iç içe ( … ) gibi belirsizdir.
    // Çift tırnak içindeki ${x:-…}, ${x+…}, ${x[…]} genişletmesinde bash ters tırnaktaki \" kaçışını çözmez.
    `echo "\${x:-\`echo \\"; ${U}; echo \\"\`}"`, `x=1; echo "\${x+\`echo \\"; ${U}; echo \\"\`}"`, `echo "\${x[\`echo \\"; ${U}; echo \\"\`]}"`,
    `cat <<EOF; !(\n'\nEOF\n${U}\n)`, `cat <<EOF && !(\n'\nEOF\n${U}\n)`, `cat <<EOF; { !(\n'\nEOF\n${U}\n) }`, `echo $(cat <<EOF; !(\n'\nEOF\n${U}\n))`,
    `cat <<EOF; ((\n1\n)); ${U}\nEOF`, `cat <<'EOF'; for ((\ni=0;i<1;i++\n)); do ${U}; done\nEOF`, `cat <<EOF; ( ((\n1\n)); ${U}\nEOF\n)`,
    `cat <<EOF \${x/(\n)/}; ${U}\nEOF`, `cat <<EOF; x=\${y:-(\n)}; ${U}\nEOF`, `cat <<EOF; echo $[(\n1)]; ${U}\nEOF`,
    `cat <<EOF; [[ x =~ (\n) ]]; ${U}\nEOF`, `cat <<EOF; a[(\n1)]=x; ${U}\nEOF`,
    `cat <<EOF \${x/\nEOF\n}\n'\nEOF\n${U}`, `cat <<EOF $[1+\nEOF\n1]\n'\nEOF\n${U}`, `cat <<EOF \${x/(/}\n'\nEOF\n${U}`,
    // extglob grubu bir desendir: içindeki << heredoc değildir.
    `shopt -s extglob\n: @(<<x\n)\n${U}\nx`,
  ]) denied(bash(c), D);
  // Belirsiz sayılan yerde heredoc atılmaz: gövde bash gibi kapanış satırından sonra okunur, böylece adı gizli
  // çağrılar (pwsh -enc, cmd /c co^dex) da görünür kalır. Çift tırnaklı genişletmedeki ters tırnak iki okumayla taranır.
  for (const c of [
    `cat <<E; (( 1 +\n 2 ))\nbody '\nE\npwsh -enc ZQBjAGgAbwA=\n'`, `cat <<E; echo \${x:-a\nb}\nbody '\nE\npwsh -enc ZQBjAGgAbwA=\n'`,
    `cat <<E; [[ x =~ (a|\nb) ]]\nbody '\nE\ncmd /c co^dex exec -m gpt-0-unapproved\n'`,
    `echo "\${x:-\`echo \\"; pwsh -enc ZQBjAGgAbwA=; echo \\"\`}"`, `echo "\${x[\`echo \\"; cmd /c co^dex exec -m gpt-0-unapproved; echo \\"\`]}"`,
    // $( … ) içinde EOF) satırı heredoc'u bitirir: sonrası komuttur, gövde sayılmaz.
    `x=$(cat <<'E'\nbody\nE)\ncmd /c co^dex exec -m gpt-0-unapproved -\nE\n)`, `x=$(cat <<E\nbody\nE\\\n)\ncmd /c co^dex exec -m gpt-0-unapproved -\nE\n)`,
    `x=$(cat <<-E\nbody\n\tE)\npwsh -enc ZQBjAGgAbwA=\nE\n)`, `echo "$(cat <<'E'\nmsg\nE)"\ncmd /c co^dex exec -m gpt-0-unapproved -\nE`,
    // İki okuma birlikte: alt kabukta erken okunan dış heredoc (ham okuma) ve !( içindeki ya da $${ sonrasındaki
    // heredoc (ana okuma).
    `cat <<EOF; (\n'\nEOF\npwsh -enc ZQBjAGgAbwA=\n)\n'\nEOF`, `cat <<EOF; !(\n'\nEOF\npwsh -enc ZQBjAGgAbwA=\n)`,
    // EOF) satırı bir heredoc'u bitirirken aynı satırda başka heredoc bekliyorsa engellenir.
    `x=$(cat <<A <<'B'\nA)\n'\nB\ncmd /c co^dex exec -m gpt-0-unapproved -`, `cat <(cat <<A <<'B'\nA)\n'\nB\npwsh -enc ZQBjAGgAbwA=`,
    `echo start\n!(cat <<EOF\nit's\nEOF\npwsh -enc ZQBjAGgAbwA=\n)`, `cat <<EOF $\$\{\n'\nEOF\npwsh -enc ZQBjAGgAbwA=\n: "'"`,
  ]) denied(bash(c), /EncodedCommand|unapproved|cannot be read/);
  for (const c of [
    `git commit -m "$(cat <<'EOF'\n${U}\nEOF\n)"`, `gh pr create --body "$(cat <<'EOF'\nnotes ${U}\nit's\nEOF\n)"`, `x=$(cat <<'EOF'\n${U}\nEOF\n); echo "$x"`,
    `echo \`date\` <<'EOF'\n${U}\nEOF`, `cat <<'EOF'; (true)\n${U}\nEOF`,
    `echo \`echo \\\`echo hi\\\`\`; cat <<'EOF'\n${U}\nEOF`, `x=\`cat <<'EOF'\n${U}\nEOF\n\``,
    // En dıştaki düz ( … ) alt kabukta ve ters tırnak içinde EOF) satırı gövdedir (bash 5.3'te ölçüldü).
    `(git commit -F - <<'EOF'\nEOF) ${U}\nEOF\n)`,
    // Markdown ters tırnağında \" geçen commit mesajı (Claude imzalı) yanlış alarm vermez.
    `git commit -m "guard: handle \`\\"\` in backtick bodies\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"`, `echo \`cat <<EOF\nEOF)\n${U}\nEOF\n\``,
  ]) allowed(bash(c));
  // Ters tırnak dilimleri iç içe olsa da doğrusal taranır; \" içeren gövdenin iki okuması iç içe katlanmaz.
  const esc = t => t.replace(/[\\`$]/g, x => '\\' + x);
  let dqNest = ': ' + 'a '.repeat(6000);
  for (let k = 0; k < 12; k++) dqNest = ': "`' + esc(dqNest) + ' \\"\\"`"';
  // Çok sayıda komut listesi de engellenir (ek taramanın listeleri push(...x) ile eklenince RangeError atıyordu).
  for (const many of ['echo ' + '`a`'.repeat(200000) + '; ' + U, 'echo `' + 'x\\`'.repeat(30) + '`; ' + U, dqNest + '\n' + U, ':;'.repeat(200000) + U]) {
    const t0 = Date.now();
    denied(bash(many), /unapproved|too large|too deep|cannot be read/);
    assert.ok(Date.now() - t0 < 1500, `${Date.now() - t0} ms`);
  }
});

test('süreç ikamesi zinciri doğrusal taranır', () => {
  const c = 'cat x' + '>(y)'.repeat(40000) + '; codex exec -m gpt-0-unapproved -';
  const t0 = Date.now();
  denied(bash(c), /unapproved/);
  // Her kesimde sözcüğü kopyalayan sürümde ~1,6 s; doğrusalda onlarca ms.
  assert.ok(Date.now() - t0 < 800, `${Date.now() - t0} ms`);
});

test('belirsiz önekli listede betik bayrağı taraması doğrusaldır', () => {
  const big = 'codex exec -m gpt-0-unapproved - ; bash 0<<<x -c :' + (' ' + '9'.repeat(300) + ' > -c').repeat(4400);
  const t0 = Date.now();
  denied(bash(big));
  // Karesel sürümde bu girdi ~2,3 s sürüyordu (her bayrakta önek zinciri yeniden yürünüyordu); doğrusalda ~0,1 s.
  assert.ok(Date.now() - t0 < 1500, `${Date.now() - t0} ms`);
});

test('çok sayıda eval ya da iex taramayı zaman aşımına sokmaz', () => {
  let t0 = Date.now();
  check(bash('eval '.repeat(50000) + 'true'), registry);
  assert.ok(Date.now() - t0 < 3000, `eval x50000 ${Date.now() - t0} ms sürdü`);
  t0 = Date.now();
  check(bash('eval ' + Array.from({ length: 20000 }, (_, i) => `"a b${i}"`).join(' ')), registry);
  assert.ok(Date.now() - t0 < 3000, `eval 20000 argüman ${Date.now() - t0} ms sürdü`);
  t0 = Date.now();
  check(ps('iex ' + Array.from({ length: 20000 }, (_, i) => `"a b${i}"`).join(' ')), registry);
  assert.ok(Date.now() - t0 < 3000, `iex 20000 dizgi ${Date.now() - t0} ms sürdü`);
  t0 = Date.now();
  check(ps(Array.from({ length: 5000 }, (_, i) => `"a b${i}" | iex`).join('; ')), registry);
  assert.ok(Date.now() - t0 < 3000, `5000 boru ${Date.now() - t0} ms sürdü`);
});

// Bir projenin .claude/settings.json'daki env'i hook sürecine ulaşır (ölçüldü). Kayıt yolu ortamdan alınmaz:
// MODEL_GUARD_REGISTRY, HOME ya da USERPROFILE gevşek bir kayda (ve yanındaki project-roles.json'a) işaret etse de
// hook onları yok sayar.
test('süreç: kayıt yolu ortam değişkeninden alınmaz (MODEL_GUARD_REGISTRY, HOME, USERPROFILE)', () => {
  const fs = require('fs');
  const os = require('os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mg-envreg-'));
  try {
    const loose = JSON.parse(JSON.stringify(registry));
    loose.codex['gpt-0-unapproved'] = { status: 'approved', role: 'workhorse', efforts: ['high'], serviceTier: 'default' };
    fs.mkdirSync(path.join(dir, '.claude', 'models'), { recursive: true });
    for (const f of [path.join(dir, 'fake.json'), path.join(dir, '.claude', 'models', 'registry.json')]) fs.writeFileSync(f, JSON.stringify(loose));
    const call = bash('codex exec -m gpt-0-unapproved -c model_reasoning_effort="high" -c service_tier="default" -');
    // Ön koşul: aynı gevşek kayıt --registry ile verilirse çağrı geçer (kayıt gerçekten gevşek).
    assert.strictEqual(runHook(call, {}, undefined, path.join(dir, 'fake.json')).stdout, '');
    const r = spawnSync(process.execPath, [path.join(__dirname, 'model-guard.cjs')], {
      input: JSON.stringify(call), encoding: 'utf8',
      env: { ...process.env, MODEL_GUARD_REGISTRY: path.join(dir, 'fake.json'), HOME: dir, USERPROFILE: dir },
    });
    assert.match(r.stdout, /gpt-0-unapproved/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// os.userInfo() hesap kaydı olmayan bir kullanıcıda hata fırlatır (Node belgesi). O durumda kayıt okunamamış
// sayılmalı ve model geçen çağrı reddedilmelidir: hata hook'u engellemeden çıkarmamalıdır.
test('süreç: hesabın ev klasörü bulunamazsa model çağrısı reddedilir (fail-closed)', () => {
  const dir = require('fs').mkdtempSync(path.join(require('os').tmpdir(), 'mg-nouser-'));
  const pre = path.join(dir, 'preload.cjs');
  require('fs').writeFileSync(pre, "require('os').userInfo = () => { const e = new Error('uv_os_get_passwd ENOENT'); e.code = 'ERR_SYSTEM_ERROR'; throw e; };\n");
  try {
    const r = spawnSync(process.execPath, ['--require', pre, path.join(__dirname, 'model-guard.cjs')], {
      input: JSON.stringify(bash('codex exec -m gpt-5.5 -c model_reasoning_effort="high" -c service_tier="default" -')), encoding: 'utf8',
    });
    assert.strictEqual(r.status, 0, r.stderr);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.hookSpecificOutput.permissionDecision, 'deny');
    assert.match(j.hookSpecificOutput.permissionDecisionReason, /could not be read/);
  } finally {
    require('fs').rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------------
// Özellik tabanlı testler. Tek tek örnek yerine tohumlu bir üreteçle çok sayıda komut üretilir ve her
// birinde bir kuralın tuttuğu sınanır. Bağımlılık yoktur. Tohum sabittir (aynı tohum aynı komutları
// üretir); bir özellik düşerse tohumu, tur numarasını ve küçültülmüş girdiyi yazdırır. Başka tohumla
// denemek için: MODEL_GUARD_SEED=<sayı> MODEL_GUARD_RUNS=<tur> node --test claude/hooks/model-guard.test.cjs
// Bu testlerde tur başına süre sınırı yoktur (CI koşucuları arasında on kat hız farkı var).
// ---------------------------------------------------------------------------------------------------
// Ortam değişkeni verilmişse sınırlı bir pozitif tam sayı olmalıdır: -1 döngüleri hiç çalıştırmadan testi yeşil
// gösterir, Infinity koşucuyu kilitlerdi. Geçersiz değer dosya yüklenirken hata verir.
function envInt(name, fallback, max) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  if (!/^[0-9]{1,9}$/.test(raw) || Number(raw) < 1 || Number(raw) > max) throw new Error(`${name} 1 ile ${max} arasında bir tam sayı olmalı: ${JSON.stringify(raw)}`);
  return Number(raw);
}
const PROP_SEED = envInt('MODEL_GUARD_SEED', 20261220, 999999999);
const PROP_RUNS = envInt('MODEL_GUARD_RUNS', 400, 100000);
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (r, xs) => xs[Math.floor(r() * xs.length)];
const int = (r, lo, hi) => lo + Math.floor(r() * (hi - lo + 1));
const sq = s => `'${s.replace(/'/g, `'\\''`)}'`;
const show = s => JSON.stringify(s.length > 600 ? `${s.slice(0, 600)}… (${s.length} karakter)` : s);

// Kayıttaki onaylı olmayan Codex modelleri ve kayıtta hiç olmayan bir ad.
const UNAPPROVED = ['gpt-0-unapproved', ...Object.entries(registry.codex).filter(([, e]) => e.status !== 'approved').map(([k]) => k)];

// Mevcut testlerin engellediği çağrı biçimleri (bash). Hepsi tek, yalın bir komuttur.
const deniedBase = r => {
  const m = pick(r, UNAPPROVED);
  return pick(r, [
    `codex exec -m ${m} -s read-only -`,
    `codex exec --model=${m} -`,
    `codex exec --model ${m} -c model_reasoning_effort="high" -c service_tier="default" -`,
    `codex exec -m '${m}' -`,
    `codex exec -m "${m}" -`,
    `codex exec -m ${m.slice(0, 5)}"${m.slice(5)}" -`,
    `codex exec -c 'model="${m}"' -`,
    `codex review --uncommitted -c review_model="${m}"`,
    'codex exec -s read-only -',
    'claude -p --model claude-opus-6-0 hi',
    'claude -p --model gpt-0-unapproved hi',
  ]);
};

// Kabuğun aynı komutu yine çalıştırdığı sarmalamalar. Her birleşim geçerli bash olmalıdır, yoksa "yine engellenir"
// beklentisi bir şey kanıtlamaz; bu yüzden zincirin durumu izlenir:
//   head: komutun başı 'ext' (çalıştırılabilir program), 'builtin' (kabuk yerleşiği) ya da 'none' (bileşik komut,
//         atama öneki, zincir). timeout, nohup, env gibi programlar yalnızca 'ext' başlatabilir; `env eval …` ya da
//         `timeout 60 command …` içteki komutu çalıştırmaz.
//   bg:   komut `&` ile bitiyor mu. Bitiyorsa hemen ardına `;`, `&&`, `|` ya da başka bir `&` gelemez.
//   kw:   metin `!` ya da `time` anahtar sözcüğüyle başlıyor mu. Bunlar yalnızca bir boru hattının başında
//         geçerlidir; `echo x | ! komut` sözdizimi hatasıdır.
//   bashOnly: metinde yalnızca bash'in anladığı bir yapı var mı. `time` bash'te anahtar sözcüktür; sh (Ubuntu'da
//         dash) onu bir program olarak arar, o program da yerleşikleri başlatamaz. Böyle bir metin `sh -c` ile
//         sarmalanmaz; `bash -c` içine girince yeniden bash yorumlar.
// need: 'ext' | 'cmd' (ext ya da builtin) | 'any'. tail: komutun hemen ardına metin ekler. encl: komutu kapatır
// (`&` artık sonda değildir). Bu kurallar aşağıdaki "sarmalamalar komutu gerçekten çalıştırır" testiyle ölçülür.
const BASH_WRAPS = [
  { name: 'atama', need: 'cmd', head: 'none', f: c => `FOO=1 ${c}` },
  { name: 'timeout', need: 'ext', head: 'ext', f: c => `timeout 60 ${c}` },
  { name: 'nohup', need: 'ext', head: 'ext', f: c => `nohup ${c}` },
  { name: 'env', need: 'ext', head: 'ext', f: c => `env ${c}` },
  { name: 'nice', need: 'ext', head: 'ext', f: c => `nice ${c}` },
  { name: 'stdbuf', need: 'ext', head: 'ext', f: c => `stdbuf -o0 ${c}` },
  { name: 'command', need: 'cmd', head: 'builtin', f: c => `command ${c}` },
  { name: 'exec', need: 'ext', head: 'builtin', f: c => `exec ${c}` },
  { name: 'time', need: 'cmd', head: 'none', kw: true, bashOnly: true, f: c => `time ${c}` },
  { name: 'değil', need: 'cmd', head: 'none', kw: true, f: c => `! ${c}` },
  { name: 'önce-ve', need: 'any', head: 'none', f: c => `echo ok && ${c}` },
  { name: 'önce-veya', need: 'any', head: 'none', f: c => `false || ${c}` },
  { name: 'noktalı', need: 'any', head: 'none', f: c => `true; ${c}` },
  { name: 'satır', need: 'any', head: 'none', f: c => `echo a\n${c}` },
  { name: 'cd', need: 'any', head: 'none', f: c => `cd /tmp && ${c}` },
  { name: 'boru-önce', need: 'any', head: 'none', afterPipe: true, f: c => `echo x | ${c}` },
  { name: 'sonra-ve', need: 'any', head: 'none', tail: true, f: c => `${c} && echo ok` },
  { name: 'boru-sonra', need: 'any', head: 'none', tail: true, f: c => `${c} | cat` },
  { name: 'arka-plan', need: 'any', head: 'none', tail: true, bg: true, f: c => `${c} &` },
  { name: 'yönlendirme', need: 'cmd', head: 'same', tail: true, f: c => `${c} > /dev/null 2>&1` },
  { name: 'grup', need: 'any', head: 'none', tail: true, f: c => `{ ${c}; }` },
  { name: 'if', need: 'any', head: 'none', tail: true, f: c => `if true; then ${c}; fi` },
  { name: 'for', need: 'any', head: 'none', tail: true, f: c => `for i in 1; do ${c}; done` },
  { name: 'while', need: 'any', head: 'none', tail: true, f: c => `while true; do ${c}; break; done` },
  { name: 'altkabuk', need: 'any', head: 'none', encl: true, f: c => `( ${c} )` },
  { name: 'ikame', need: 'any', head: 'ext', encl: true, f: c => `echo "$( ${c} )"` },
  // Ters tırnak içinde \ ve ` kaçırılır; iç kabuk özgün metni görür.
  { name: 'ters-tırnak', need: 'any', head: 'ext', encl: true, f: c => 'echo `' + c.replace(/[\\`]/g, '\\$&') + '`' },
  { name: 'ters-tırnak-çift', need: 'any', head: 'ext', encl: true, f: c => 'echo "`' + c.replace(/[\\`]/g, '\\$&') + '`"' },
  { name: 'bash-c', need: 'any', head: 'ext', encl: true, bash: true, f: c => `bash -c ${sq(c)}` },
  { name: 'sh-c', need: 'any', head: 'ext', encl: true, posix: true, f: c => `sh -c ${sq(c)}` },
  { name: 'eval', need: 'any', head: 'builtin', encl: true, f: c => `eval ${sq(c)}` },
];
const PS_WRAPS = [
  { name: 'önce', need: 'any', head: 'none', f: c => `Write-Output ok; ${c}` },
  { name: 'sonra', need: 'any', head: 'none', f: c => `${c}; Write-Output ok` },
  { name: 'blok', need: 'any', head: 'none', f: c => `& { ${c} }` },
  { name: 'if', need: 'any', head: 'none', f: c => `if ($true) { ${c} }` },
  { name: 'boru', need: 'any', head: 'none', f: c => `${c} | Out-Null` },
  { name: 'satır', need: 'any', head: 'none', f: c => `Write-Output a\n${c}` },
];
// Zincirin her adımı bir önceki durumda uygulanabilir mi; uygulanabiliyorsa yeni durumu döndürür.
function stepWrap(state, w) {
  if (w.need === 'ext' && state.head !== 'ext') return null;
  if (w.need === 'cmd' && state.head === 'none') return null;
  if (w.tail && state.bg) return null;
  if (w.afterPipe && state.kw) return null;
  if (w.posix && state.bashOnly) return null;
  // Öne metin ekleyen sarmalamadan sonra komut artık anahtar sözcükle başlamaz.
  const prepends = !w.f('X').startsWith('X');
  return { head: w.head === 'same' ? state.head : w.head, bg: w.bg ? true : w.encl ? false : state.bg, kw: w.kw ? true : prepends ? false : state.kw, bashOnly: w.bash ? false : w.bashOnly ? true : state.bashOnly };
}
function validChain(chosen) {
  let state = { head: 'ext', bg: false, kw: false, bashOnly: false };
  for (const w of chosen) { state = stepWrap(state, w); if (!state) return false; }
  return true;
}
// Rastgele 0-4 sarmalama seçer; o durumda uygulanamayan atlanır.
function chooseWraps(r, wraps) {
  const chosen = [];
  let state = { head: 'ext', bg: false, kw: false, bashOnly: false };
  for (let n = int(r, 0, 4); n > 0; n--) {
    const w = pick(r, wraps);
    const next = stepWrap(state, w);
    if (!next) continue;
    chosen.push(w);
    state = next;
  }
  return chosen;
}
const applyWraps = (base, chosen) => chosen.reduce((c, w) => w.f(c), base);
// Düşen bir örneği küçültür: sarmalamaları tek tek çıkarır; zincir geçerli kalıyor ve özellik hâlâ düşüyorsa
// çıkarılmış hali tutar.
function shrinkWraps(base, chosen, fails) {
  let cur = chosen;
  for (let again = true; again;) {
    again = false;
    for (let i = 0; i < cur.length; i++) {
      const next = cur.filter((_, j) => j !== i);
      if (validChain(next) && fails(applyWraps(base, next))) { cur = next; again = true; break; }
    }
  }
  return cur;
}
// Metni küçültür: parçaları çıkarır, özellik hâlâ düşüyorsa çıkarılmış hali tutar.
function shrinkText(s, fails) {
  let cur = s;
  for (let size = Math.ceil(cur.length / 2); size >= 1; size = Math.floor(size / 2)) {
    for (let i = 0; i + size <= cur.length;) {
      const next = cur.slice(0, i) + cur.slice(i + size);
      if (fails(next)) cur = next; else i += size;
    }
    if (size === 1) break;
  }
  return cur;
}

// İçinde codex, claude ya da agy geçmeyen sıradan komutlar.
const BENIGN = [
  'ls -la', 'git status', 'git log --oneline -5', 'git diff HEAD', 'npm test', 'node script.js --flag=1',
  'cat file.txt', 'grep -rn "foo bar" src', 'echo "hello world"', "echo 'tek tırnak'", 'mkdir -p a/b',
  "python3 -c 'print(1)'", 'find . -name "*.js" -type f', 'sed -n 1,5p f.txt', 'git commit -m "fix: thing"',
  'curl -s https://example.com/x?a=1', 'jq .a f.json', 'test -f x', 'wc -l a.txt', 'git push origin main',
  'tar -czf out.tgz dir', 'rg -n "model" .', 'docker ps -a', 'make -j4 build', 'printf "%s\\n" a b',
];

// Çökme araması için kabuk sözdizimi parçaları ve denetlenen adlar.
const FRAGS = [
  'codex', 'codex exec', 'codex review', 'claude', 'claude -p', '-m', '--model', '--model=', '-c', '-p', '--profile',
  'model_reasoning_effort=', 'service_tier=', 'review_model=', 'model=', 'gpt-0-unapproved', 'gpt-6-astra',
  'gpt-6.1-terra', 'gpt-5.6-sol', 'fable', 'opus', 'high', 'default', '--cyber-access-program', 'daybreak_blue',
  "'", '"', '`', '\\', '$', '$(', ')', '(', '((', '))', '$((', '${', '}', '{', '[', ']', '$[', ';', '&&', '||', '|', '|&',
  '&', '>', '<', '>>', '2>&1', '<<', '<<-', '<<<', "<<'EOF'", '<<EOF', 'EOF', '\n', '\r\n', '\t', ' ', '  ', '#', '=',
  'bash -c', 'sh -c', 'eval', 'exec', 'env', 'xargs', 'timeout 5', 'nohup', 'command', 'time', '!', 'if', 'then', 'fi',
  'for', 'do', 'done', 'while', 'case', 'esac', 'function', 'pwsh -Command', 'powershell -EncodedCommand', 'iex',
  'Invoke-Expression', '&', '@\'', '\'@', '@"', '"@', '$env:X', '%X%', '^', '*', '?', '~', '-', '--', 'é', 'ş', '𝓍', '\u00a0',
  '\u200b', '\\\n', "$'", '\\x41', '$X', '${X:-', 'A=1', '[0]', '[1m]', '-s read-only', '-C /tmp/x', '-', 'hi',
];
const CORPUS = [
  'codex exec -m gpt-6-astra -c model_reasoning_effort="high" -c service_tier="default" -s read-only --skip-git-repo-check -',
  'codex review --uncommitted -c review_model="gpt-6-astra" -c model_reasoning_effort="high" -c service_tier="default"',
  'codex exec -m gpt-0-unapproved -s read-only -',
  "codex exec -c 'model=\"gpt-0-unapproved\"' -",
  'claude -p --model fable --effort high --permission-mode plan',
  "bash -c 'cd /tmp && codex exec -m gpt-0-unapproved -'",
  'echo "$(codex exec -m gpt-0-unapproved -)"',
  "cat <<'EOF' | codex exec -m gpt-6-astra -c model_reasoning_effort=\"high\" -c service_tier=\"default\" -\nhello\nEOF",
  'F=-m; codex exec $F gpt-0-unapproved -',
  'git commit -m "mention codex and gpt-6-astra"',
  '& codex exec --model gpt-6-astra -c model_reasoning_effort=high -c service_tier="default" -s read-only -',
];
function fuzzText(r) {
  if (r() < 0.5) {
    let s = '';
    for (let n = int(r, 1, 40); n > 0; n--) s += pick(r, FRAGS) + (r() < 0.6 ? ' ' : '');
    return s;
  }
  let s = pick(r, CORPUS);
  for (let n = int(r, 1, 6); n > 0; n--) {
    const i = int(r, 0, s.length);
    const j = Math.min(s.length, i + int(r, 0, 12));
    const op = r();
    if (op < 0.4) s = s.slice(0, i) + pick(r, FRAGS) + s.slice(i);
    else if (op < 0.7) s = s.slice(0, i) + s.slice(j);
    else if (op < 0.9) s = s.slice(0, j) + s.slice(i, j) + s.slice(j);
    else s = s.slice(0, i) + s.slice(i).split('').reverse().join('');
  }
  return s;
}
// check() bir karar döndürür: fırlatmaz ve sonuç bir dizgi dizisidir. Bozulursa nedenini döndürür.
function crashReason(input) {
  let out;
  try { out = check(input, registry); } catch (e) { return `fırlattı: ${String(e && e.stack || e).split('\n').slice(0, 3).join(' | ')}`; }
  if (!Array.isArray(out) || !out.every(x => typeof x === 'string')) return `dizgi dizisi değil: ${JSON.stringify(out)}`;
  return null;
}

test('özellik: denetim hiçbir girdide çökmez (çöken hook çağrıyı geçirir)', () => {
  const r = rng(PROP_SEED);
  for (let i = 0; i < PROP_RUNS * 5; i++) {
    const text = fuzzText(r);
    const mk = pick(r, [
      t => bash(t), t => ps(t),
      t => agent({ subagent_type: 'codex:codex-rescue', prompt: t }),
      t => agent({ subagent_type: 'general-purpose', model: t.slice(0, 40), prompt: 'x' }),
    ]);
    const why = crashReason(mk(text));
    if (why) {
      const small = shrinkText(text, t => crashReason(mk(t)) !== null);
      assert.fail(`tohum ${PROP_SEED}, tur ${i}: ${why}\n  araç: ${mk(small).tool_name}\n  küçültülmüş girdi: ${show(small)}\n  özgün girdi: ${show(text)}`);
    }
  }
});

test('özellik: engellenen bir çağrı sarmalansa da engellenir', () => {
  const r = rng(PROP_SEED + 1);
  for (let i = 0; i < PROP_RUNS; i++) {
    const base = deniedBase(r);
    assert.ok(check(bash(base), registry).length > 0, `ön koşul: yalın hali engellenmeli: ${base}`);
    const chosen = chooseWraps(r, BASH_WRAPS);
    const passes = c => check(bash(c), registry).length === 0;
    if (passes(applyWraps(base, chosen))) {
      const small = shrinkWraps(base, chosen, passes);
      assert.fail(`tohum ${PROP_SEED + 1}, tur ${i}: sarmalanmış çağrı geçti\n  sarmalamalar: ${small.map(w => w.name).join(' > ')}\n  komut: ${show(applyWraps(base, small))}`);
    }
  }
  // PowerShell: aynı özellik, PowerShell'in kendi sarmalamalarıyla.
  for (let i = 0; i < PROP_RUNS; i++) {
    const m = pick(r, UNAPPROVED);
    const base = pick(r, [`codex exec -m ${m} -s read-only -`, `codex exec --model ${m} -`, `& codex exec --model=${m} -`, 'claude -p --model claude-opus-6-0 hi']);
    assert.ok(check(ps(base), registry).length > 0, `ön koşul: yalın hali engellenmeli: ${base}`);
    const chosen = chooseWraps(r, PS_WRAPS);
    const passes = c => check(ps(c), registry).length === 0;
    if (passes(applyWraps(base, chosen))) {
      const small = shrinkWraps(base, chosen, passes);
      assert.fail(`tohum ${PROP_SEED + 1}, tur ${i} (PowerShell): sarmalanmış çağrı geçti\n  sarmalamalar: ${small.map(w => w.name).join(' > ')}\n  komut: ${show(applyWraps(base, small))}`);
    }
  }
});

test('özellik: codex, claude ya da agy geçmeyen sıradan komutlar engellenmez', () => {
  const r = rng(PROP_SEED + 2);
  for (let i = 0; i < PROP_RUNS; i++) {
    const base = pick(r, BENIGN);
    const chosen = chooseWraps(r, BASH_WRAPS);
    const blocked = c => check(bash(c), registry).length > 0;
    const cmd = applyWraps(base, chosen);
    if (blocked(cmd)) {
      const small = shrinkWraps(base, chosen, blocked);
      const c = applyWraps(base, small);
      assert.fail(`tohum ${PROP_SEED + 2}, tur ${i}: sıradan komut engellendi\n  sarmalamalar: ${small.map(w => w.name).join(' > ')}\n  komut: ${show(c)}\n  neden: ${check(bash(c), registry).join('; ')}`);
    }
  }
});

test('özellik: sonuç önceki çağrılara bağlı değildir (hook her çağrıda yeni süreçtir)', () => {
  const r = rng(PROP_SEED + 3);
  const inputs = [];
  for (let i = 0; i < 24; i++) {
    const kind = r();
    if (kind < 0.35) inputs.push(bash(applyWraps(deniedBase(r), chooseWraps(r, BASH_WRAPS))));
    else if (kind < 0.6) inputs.push(bash(applyWraps(pick(r, BENIGN), chooseWraps(r, BASH_WRAPS))));
    else if (kind < 0.8) inputs.push(bash(pick(r, CORPUS)));
    else inputs.push(pick(r, [bash, ps])(fuzzText(r)));
  }
  // Çağrılar arasında tutulan ayrıştırıcı durumu ters tırnak ve heredoc gövdelerinde kullanılır: bu biçimler
  // her koşuda bulunur ve aynı gövde birden çok girdide geçer.
  const TICK = BASH_WRAPS.filter(w => w.name.startsWith('ters-tırnak'));
  for (let i = 0; i < 8; i++) {
    const base = i % 2 ? deniedBase(r) : 'codex exec -m gpt-0-unapproved -s read-only -';
    inputs.push(bash(applyWraps(base, [pick(r, TICK), ...chooseWraps(r, BASH_WRAPS)])));
  }
  for (const m of ['gpt-0-unapproved', 'gpt-6-astra']) {
    inputs.push(bash(`cat <<EOF | bash\ncodex exec -m ${m} -\nEOF`));
    inputs.push(bash(`bash <<'EOF'\ncodex exec -m ${m} -\nEOF\necho done`));
  }
  // Temel: her girdi kendi yeni Node sürecinde, tek başına denetlenir (gerçek hook böyle çalışır).
  const script = 'const { check } = require(process.argv[1]); const registry = require(process.argv[2]);'
    + 'let out; try { out = check(JSON.parse(process.argv[3]), registry); } catch (e) { out = { threw: String(e && e.message) }; }'
    + 'process.stdout.write(JSON.stringify(out));';
  const fresh = inputs.map(input => {
    const p = spawnSync(process.execPath, ['-e', script, path.join(__dirname, 'model-guard.cjs'), REGISTRY_FILE, JSON.stringify(input)], { encoding: 'utf8' });
    assert.strictEqual(p.status, 0, p.stderr);
    return p.stdout;
  });
  const inProcess = input => { try { return JSON.stringify(check(input, registry)); } catch (e) { return JSON.stringify({ threw: String(e && e.message) }); } };
  // Aynı süreçte, üç farklı sırada: her sonuç temel ile aynı olmalı.
  for (let round = 0; round < 3; round++) {
    const order = inputs.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i--) { const j = int(r, 0, i); [order[i], order[j]] = [order[j], order[i]]; }
    let prev = null;
    for (const i of order) {
      assert.strictEqual(inProcess(inputs[i]), fresh[i],
        `tohum ${PROP_SEED + 3}, sıra ${round}: sonuç önceki çağrıya göre değişti\n  girdi: ${show(inputs[i].tool_input.command)}\n  önceki: ${prev === null ? '(yok)' : show(inputs[prev].tool_input.command)}`);
      prev = i;
    }
  }
});

// "Sarmalansa da engellenir" özelliği, sarmalamaların komutu gerçekten çalıştırdığı varsayımına dayanır. Bu test o
// varsayımı ölçer: zararsız bir komut (boş bir işaret dosyası oluşturan touch) aynı üreteçle sarmalanır ve bash'te
// çalıştırılır; her zincirden sonra işaret dosyası oluşmuş olmalıdır. İşaret dosyadır, çıktı değil: çıktıyı
// /dev/null'a yönlendiren zincirler de aynı ölçüyle sınanır. Yalnızca Linux'ta çalışır (macOS'ta timeout ve stdbuf
// yok, Windows'ta bash yok). Çalışan komutlar bu dosyadaki sabit parçalardan ve geçici klasörün yolundan oluşur.
// Kabuk kalıtılan ortamla değil sabit bir ortamla başlatılır: BASH_ENV, ENV, dışa aktarılmış fonksiyonlar ya da öne
// alınmış bir PATH testin çalıştırdığı programı ya da sonucunu değiştiremesin.
const WRAP_BASH = '/bin/bash';
const WRAP_SKIP = process.platform !== 'linux' ? 'yalnızca Linux' : !require('fs').existsSync(WRAP_BASH) ? `${WRAP_BASH} yok` : false;
test('özellik: bash sarmalamaları komutu gerçekten çalıştırır', { skip: WRAP_SKIP }, () => {
  const fs = require('fs');
  const os = require('os');
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mg-wrap-')));
  try {
    // Yol komut metnine tırnaksız girer: yalnızca kabukta özel anlamı olmayan karakterler taşımalıdır.
    assert.match(dir, /^\/[A-Za-z0-9_.\/-]+$/, `geçici klasör yolu komut metnine güvenle yazılamaz: ${dir}`);
    const mark = path.join(dir, 'ran');
    const base = `touch ${mark}`;
    const env = { PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', LC_ALL: 'C', LANG: 'C', HOME: dir, TMPDIR: dir };
    const r = rng(PROP_SEED + 4);
    // Her sarmalama tek başına ve rastgele zincirler içinde denenir.
    const chains = [[], ...BASH_WRAPS.map(w => [w])];
    for (let i = 0; i < 150; i++) chains.push(chooseWraps(r, BASH_WRAPS));
    for (const chosen of chains) {
      const names = chosen.map(w => w.name).join(' > ') || '(yalın)';
      assert.ok(validChain(chosen), names);
      const cmd = applyWraps(base, chosen);
      fs.rmSync(mark, { force: true });
      const p = spawnSync(WRAP_BASH, ['-c', cmd], { cwd: dir, encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'], env });
      assert.ok(!p.error, `${names}: ${p.error}\n  ${show(cmd)}`);
      // Arka plana atılan (&) komut kabuk çıktıktan sonra bitebilir: işaret kısa bir süre beklenir.
      for (let waited = 0; waited < 5000 && !fs.existsSync(mark); waited += 20) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
      assert.ok(fs.existsSync(mark), `${names}: komut çalışmadı\n  ${show(cmd)}\n  çıkış: ${p.status}\n  stderr: ${show(String(p.stderr || ''))}`);
    }
    // Ölçünün kendisi: içteki komutu çalıştırmayan bir sarmalama (hatası /dev/null'a gitse bile) işaret bırakmaz.
    fs.rmSync(mark, { force: true });
    spawnSync(WRAP_BASH, ['-c', `nosuch-program-7f3k ${base} > /dev/null 2>&1`], { cwd: dir, encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'], env });
    assert.ok(!fs.existsSync(mark), 'çalışmayan sarmalama işaret bırakmamalı');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
