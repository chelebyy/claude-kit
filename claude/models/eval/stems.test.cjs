'use strict';
// stems.cjs testleri: deneme dosya kökleri ve tek anlamlılık denetimi (ölçüm sözleşmesi, 11. bölüm, 3. alt bölüm,
// 10. madde, "Dosyadan"). Çalıştırıcıya bağlanışı run.test.cjs içindedir.
const test = require('node:test');
const assert = require('node:assert');
const { SLUG_RE, REPEATS_MAX, answerStem, ATTEMPT_FILE_EXTS, SET_ASIDE_TAGS, SET_ASIDE_RE, stemProblem } = require('./stems.cjs');

test('dosya kökü: 1. deneme görev kimliği, sonrakiler <görev>.run<n>', () => {
  assert.strictEqual(answerStem({ id: 'foo' }), 'foo');
  assert.strictEqual(answerStem({ id: 'foo', run: 1 }), 'foo');
  assert.strictEqual(answerStem({ id: 'foo', run: 2 }), 'foo.run2');
  assert.strictEqual(answerStem({ id: 'a.b', run: 10 }), 'a.b.run10');
});

test('kök denetimi: çakışmayan set her tekrar sayısında geçer', () => {
  const ids = ['fix-pagination', 'review-readonly', 'sec-fix-traversal', 'a.b', 'a_b', 'a-b', 'x1', '1x'];
  for (let r = 1; r <= REPEATS_MAX; r++) assert.strictEqual(stemProblem(ids, r), null, `tekrar ${r}`);
  assert.strictEqual(stemProblem(ids), null);
  assert.strictEqual(stemProblem([]), null);
});

test('kök denetimi (a): bir görevin sonraki denemesi ile ".run<n>" adlı bir görev aynı kökü üretir', () => {
  assert.match(stemProblem(['foo', 'foo.run2'], 2), /foo#2 ile foo\.run2#1 aynı dosya kökünü üretiyor \(foo\.run2\)/);
  // Sıra sonucu değiştirmez: çakışma iki yönde de yakalanır.
  assert.match(stemProblem(['foo.run2', 'foo'], 2), /aynı dosya kökünü üretiyor \(foo\.run2\)/);
  assert.match(stemProblem(['foo', 'foo.run10']), /foo#10 ile foo\.run10#1/);
  // İkinci düzey: "foo.run2" görevinin 3. denemesi ile "foo.run2.run3" görevinin 1. denemesi.
  assert.match(stemProblem(['foo.run2', 'foo.run2.run3'], 3), /aynı dosya kökünü üretiyor \(foo\.run2\.run3\)/);
  // Planlanan denemelere bakılır: tek tekrarda "foo" hiç ".run2" kökü üretmez.
  assert.strictEqual(stemProblem(['foo', 'foo.run2'], 1), null);
  // Tekrar sayısı çakışan numaraya ulaşmıyorsa çakışma yoktur; ulaşınca vardır.
  assert.strictEqual(stemProblem(['foo', 'foo.run7'], 6), null);
  assert.match(stemProblem(['foo', 'foo.run7'], 7), /foo#7 ile foo\.run7#1/);
  // Yalnız duran ".run<n>" adlı görev kimseyle çakışmaz.
  assert.strictEqual(stemProblem(['foo.run2', 'bar']), null);
  // Aynı kimlik iki kez verilirse kökleri aynıdır.
  assert.match(stemProblem(['foo', 'foo'], 1), /foo#1 ile foo#1 aynı dosya kökünü üretiyor/);
});

test('kök denetimi (b): bir kök, başka bir kökün kenara alınmış adına eşit olamaz', () => {
  assert.match(stemProblem(['foo', 'foo.interrupted1'], 1), /foo\.interrupted1#1 denemesinin dosya kökü \(foo\.interrupted1\), foo#1 denemesinin kenara alınmış/);
  assert.match(stemProblem(['foo.timeout12', 'foo'], 1), /foo\.timeout12#1 denemesinin dosya kökü/);
  // Sayı kısmı her rakam dizisidir (çalıştırıcının üretmeyeceği "01" dahil): denetim geniş kümeyi reddeder.
  assert.match(stemProblem(['foo', 'foo.interrupted01'], 1), /kenara alınmış/);
  // Sonraki denemenin kökü de kenara alınır: "foo" 2. denemesinin kenara alınmış adı "foo.run2.interrupted3".
  assert.match(stemProblem(['foo', 'foo.run2.interrupted3'], 2), /foo\.run2\.interrupted3#1 denemesinin dosya kökü .*foo#2 denemesinin kenara alınmış/);
  assert.strictEqual(stemProblem(['foo', 'foo.run2.interrupted3'], 1), null);
  // Kenara alma adına benzeyen görevin kendi sonraki denemesi: "foo.interrupted1" 2. denemesi "foo.interrupted1.run2"dir,
  // "foo"nun hiçbir kenara alınmış adına eşit değildir; sorun yine 1. denemesinin köküdür.
  assert.match(stemProblem(['foo', 'foo.interrupted1'], 2), /foo\.interrupted1#1/);
  // Başka bir kökün adı değilse sorun yoktur: tek başına duran, rakamsız ya da başka etiketli adlar.
  assert.strictEqual(stemProblem(['foo.interrupted1', 'bar']), null);
  assert.strictEqual(stemProblem(['foo', 'foo.interrupted']), null);
  assert.strictEqual(stemProblem(['foo', 'foo.interruptedx1']), null);
  assert.strictEqual(stemProblem(['foo', 'foo.paused1']), null);
  assert.strictEqual(stemProblem(['foo', 'foo-interrupted1']), null);
  assert.strictEqual(stemProblem(['foo', 'foox.interrupted1']), null);
});

test('kök denetimi: her kimlik kısa kimlik biçiminde olmalı (büyük harf, boşluk, ayırıcı, uzun ad, metin olmayan değer)', () => {
  for (const bad of ['Foo', 'foo bar', '', '.foo', '-foo', 'foo/bar', 'foo\\bar', 'fo\u00f6', 'a'.repeat(65), 'foo\n', 7, null, undefined, ['foo']]) {
    assert.match(stemProblem(['ok', bad], 1), /kısa kimlik biçiminde değil/, JSON.stringify(bad));
  }
  assert.strictEqual(stemProblem(['a'.repeat(64)], 1), null);
  // İleti kimliği kaçışlı ve kısaltılmış taşır: satır sonu ya da denetim karakteri iletiye ham girmez.
  const p = stemProblem(['bad\u001b[31m\n' + 'x'.repeat(500)], 1);
  assert.ok(!/[\u0000-\u001f]/.test(p), 'denetim karakteri yok');
  assert.ok(p.length < 300, 'kısaltılmış');
  // Yazdırılabilir ASCII dışındaki her karakter kaçışlıdır: yön değiştiren karakter, satır ayırıcı, DEL, harf, emoji.
  const u = stemProblem(['a\u202eb\u2028c\u007fd\u00f6e\ud83d\ude00'], 1);
  assert.ok(/^[\x20-\x7e]+$/.test(u.slice(u.indexOf('"'))), u);
  assert.ok(u.endsWith('"a\\u202eb\\u2028c\\u007fd\\u00f6e\\ud83d\\ude00"'), u);
});

test('kök denetimi: geçersiz girdi hata verir (sessizce geçmez)', () => {
  assert.throws(() => stemProblem('foo'), /liste/);
  for (const r of [0, 11, 1.5, '3', NaN, null]) assert.throws(() => stemProblem(['foo'], r), /repeats/, String(r));
});

test('tanımlar: kenara alma kalıbı etiket listesinden kurulur ve uzantılar çalıştırıcının yazdıklarıdır', () => {
  assert.deepStrictEqual([...SET_ASIDE_TAGS].sort(), ['interrupted', 'timeout']);
  assert.deepStrictEqual(ATTEMPT_FILE_EXTS, ['.md', '.stderr.txt', '.patch']);
  for (const tag of SET_ASIDE_TAGS) {
    const m = SET_ASIDE_RE.exec(`a.b.run2.${tag}3`);
    assert.ok(m, tag);
    assert.strictEqual(m[1], 'a.b.run2');
  }
  // Ayrışma tektir: sondaki etiket alınır, ortadaki değil.
  assert.strictEqual(SET_ASIDE_RE.exec('foo.timeout1.interrupted2')[1], 'foo.timeout1');
  assert.strictEqual(SET_ASIDE_RE.exec('foo.interrupted1.run2'), null);
  assert.ok(SLUG_RE.test('fix-pagination') && !SLUG_RE.test('Fix'));
});
