'use strict';
// Sağlayıcı yanıtından kayda girecek alanları okur. Saf koddur: ağ, dosya ve gRPC yoktur.
//
// Yanıt gövdesi adaya değiştirilmeden iletilir; burası yalnızca okur. Okunan alanlar gözleme dayanır (Claude Code
// 2.1.356 ve Codex 0.172.0 ile 2026-12-27'de görülen olay adları); sağlayıcı biçimi değiştirirse alanlar boş kalır ve
// kayıt bunu "alan yok" olarak gösterir. Yanıt içeriği (model çıktısı) kayda girmez.
const { StringDecoder } = require('node:string_decoder');
const { safeText } = require('./rules.cjs');

const MAX_EVENT_BYTES = 4 * 1024 * 1024;
const MAX_JSON_BYTES = 256 * 1024;
const USAGE_KEYS = ['input_tokens', 'output_tokens', 'total_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'];

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const count = v => (Number.isSafeInteger(v) && v >= 0 ? v : undefined);
const label = v => (typeof v === 'string' && v ? safeText(v, 80) : undefined);

// text/event-stream ayrıştırıcısı: parça sınırları anlam taşımaz. Sınırı aşan bir olay atlanır ve sayılır.
class SseReader {
  constructor(onEvent) {
    this.onEvent = onEvent; this.decoder = new StringDecoder('utf8'); this.event = ''; this.data = [];
    this.bytes = 0; this.skipping = false; this.oversized = 0;
    // Henüz bitmemiş satırın parçaları. longLine: satır sınırı aştı, sonuna kadar atılıyor (kalanı yeni bir satır
    // gibi okunmasın: model çıktısı o noktaya "data:" ile başlayan bir metin yerleştirebilir).
    this.parts = []; this.partLen = 0; this.longLine = false; this.pendingCr = false;
  }
  push(buf) { this.feed(this.decoder.write(buf)); }
  end() {
    this.feed(this.decoder.end());
    if (!this.longLine && this.partLen) this.takeLine(this.parts.join(''));
    this.parts = []; this.partLen = 0; this.longLine = false;
    this.dispatch();
  }
  feed(text) {
    // Satır sonu CR, LF ya da CRLF'dir. Parçanın sonundaki CR satırı bitirir; ardından gelen LF yutulur.
    if (this.pendingCr) { this.pendingCr = false; if (text.charCodeAt(0) === 10) text = text.slice(1); }
    let from = 0;
    for (let i = 0; i < text.length; i++) {
      const ch = text.charCodeAt(i);
      if (ch !== 10 && ch !== 13) continue;
      this.endLine(text.slice(from, i));
      if (ch === 13) { if (i + 1 === text.length) this.pendingCr = true; else if (text.charCodeAt(i + 1) === 10) i++; }
      from = i + 1;
    }
    this.addPart(text.slice(from));
  }
  addPart(s) {
    if (this.longLine || !s) return;
    this.parts.push(s); this.partLen += s.length;
    if (this.partLen > MAX_EVENT_BYTES) { this.parts = []; this.partLen = 0; this.longLine = true; this.dropEvent(); }
  }
  endLine(tail) {
    const long = this.longLine;
    if (!long) this.parts.push(tail);
    const line = long ? '' : this.parts.join('');
    this.parts = []; this.partLen = 0; this.longLine = false;
    if (!long) this.takeLine(line);
  }
  dropEvent() { if (!this.skipping) { this.skipping = true; this.oversized++; } this.data = []; this.bytes = 0; }
  takeLine(line) {
    if (line === '') { this.dispatch(); return; }
    if (line[0] === ':') return;
    const c = line.indexOf(':');
    const field = c < 0 ? line : line.slice(0, c);
    let value = c < 0 ? '' : line.slice(c + 1);
    if (value[0] === ' ') value = value.slice(1);
    if (field === 'event') this.event = value;
    else if (field === 'data' && !this.skipping) {
      this.bytes += value.length + 1;
      if (this.bytes > MAX_EVENT_BYTES) this.dropEvent(); else this.data.push(value);
    }
  }
  dispatch() {
    const skipped = this.skipping;
    const data = this.data.join('\n');
    const event = this.event;
    this.event = ''; this.data = []; this.bytes = 0; this.skipping = false;
    if (skipped || !data) return;
    let json;
    try { json = JSON.parse(data); } catch { return; }
    this.onEvent(event, json);
  }
}

function addModel(f, m) { const s = label(m); if (s && !f.models.includes(s) && f.models.length < 8) f.models.push(s); }
function takeUsage(f, u) {
  if (!isObj(u)) return;
  f.usage = f.usage || {};
  for (const k of USAGE_KEYS) { const n = count(u[k]); if (n !== undefined) f.usage[k] = n; }
  const cached = isObj(u.input_tokens_details) ? count(u.input_tokens_details.cached_tokens) : undefined;
  if (cached !== undefined) f.usage.cached_tokens = cached;
  const reasoning = isObj(u.output_tokens_details) ? count(u.output_tokens_details.reasoning_tokens) : undefined;
  if (reasoning !== undefined) f.usage.reasoning_tokens = reasoning;
  const tier = label(u.service_tier);
  if (tier) f.service_tier = tier;
}
function takeError(f, e) {
  if (!isObj(e)) return;
  f.error_type = label(e.type) || label(e.code) || f.error_type || 'error';
}

// Anthropic Messages akışı: message_start (model, kullanım, katman), message_delta (kullanım, bitiş nedeni),
// message_stop (tamamlandı), error.
function anthropicEvent(f, event, d) {
  if (!isObj(d)) return;
  const type = d.type || event;
  if (type === 'message_start' && isObj(d.message)) { addModel(f, d.message.model); takeUsage(f, d.message.usage); }
  else if (type === 'message_delta') { takeUsage(f, d.usage); if (isObj(d.delta)) f.stop_reason = label(d.delta.stop_reason) || f.stop_reason; }
  else if (type === 'message_stop') f.complete = true;
  else if (type === 'error') takeError(f, d.error);
  // Akışsız yanıt (stream: false): ileti nesnesinin kendisi.
  else if (type === 'message') { addModel(f, d.model); takeUsage(f, d.usage); f.stop_reason = label(d.stop_reason) || f.stop_reason; f.complete = true; }
}

// OpenAI Responses akışı: response.created / response.completed / response.failed / response.incomplete olaylarındaki
// response nesnesi modeli, düşünme ayarını, katmanı, erişim programını, kullanım ve araç sayılarını taşır.
function openaiEvent(f, event, d) {
  if (!isObj(d)) return;
  const type = d.type || event;
  if (type === 'error') { takeError(f, isObj(d.error) ? d.error : d); return; }
  // Akışsız yanıt (stream: false): response nesnesinin kendisi.
  if (!event && d.object === 'response') { takeResponse(f, d); if (d.status === 'completed') f.complete = true; else if (d.status === 'failed' || d.status === 'incomplete') takeError(f, d.error || d.incomplete_details || {}); return; }
  if (!/^response\.(created|in_progress|completed|failed|incomplete)$/.test(type) || !isObj(d.response)) return;
  takeResponse(f, d.response);
  if (type === 'response.completed') f.complete = true;
  if (type === 'response.failed' || type === 'response.incomplete') takeError(f, d.response.error || d.response.incomplete_details || {});
}

function takeResponse(f, r) {
  addModel(f, r.model);
  if (isObj(r.reasoning)) f.effort = label(r.reasoning.effort) || f.effort;
  f.service_tier = label(r.service_tier) || f.service_tier;
  if (isObj(r.access_programs)) {
    f.access_programs = {};
    for (const [k, v] of Object.entries(r.access_programs).slice(0, 8)) if (label(v)) f.access_programs[safeText(k, 40)] = label(v);
  }
  takeUsage(f, r.usage);
  if (isObj(r.tool_usage)) {
    f.tool_usage = {};
    for (const [k, v] of Object.entries(r.tool_usage).slice(0, 16)) {
      const n = isObj(v) ? count(v.num_requests) : undefined;
      if (n !== undefined) f.tool_usage[safeText(k, 40)] = n;
    }
  }
  if (Array.isArray(r.tools)) f.tool_types = [...new Set(r.tools.slice(0, 64).map(t => (isObj(t) ? label(t.type) : undefined)).filter(Boolean))].sort();
  f.status = label(r.status) || f.status;
}

const EVENT = { anthropic: anthropicEvent, 'openai-responses': openaiEvent };

// Bir model yanıtının alan okuyucusu. kind: kuraldaki response değeri. contentType: yanıt başlığı.
// push(parça) / end() çağrılır; fields() kayda girecek nesneyi verir.
// İçerik türü başlığı hiç yoksa biçim gövdenin ilk SNIFF_BYTES baytından anlaşılır (fields().format_from: 'body'):
// canlıda görüldü (2026-12-27), Codex'in model uç noktası olay akışını bu başlık olmadan gönderiyor. Başlık varsa o
// geçerlidir; başka bir tür bildiren yanıt, gövdesi neye benzerse benzesin okunmaz.
const SNIFF_BYTES = 512;
const SSE_START = /^(?:event|data|id|retry):|^:/;
function reader(kind, contentType) {
  const f = { models: [], complete: false };
  const ct = String(contentType || '').trim().toLowerCase();
  const onEvent = EVENT[kind];
  let sse = null;
  let json = null;
  let jsonBytes = 0;
  let failed = false;
  let oversized = false;
  let fromBody = false;
  // Başlıksız yanıtın henüz karar verilmemiş ilk baytları (SNIFF_BYTES'tan az); null: karar verildi ya da gerekmiyor.
  let head = onEvent && !ct ? Buffer.alloc(0) : null;
  const startSse = () => { sse = new SseReader((event, data) => { f.events = (f.events || 0) + 1; onEvent(f, event, data); }); };
  const takeJson = buf => { jsonBytes += buf.length; if (jsonBytes <= MAX_JSON_BYTES) json.push(buf); else { json = null; oversized = true; } };
  const take = buf => { if (sse) sse.push(buf); else if (json) takeJson(buf); };
  if (onEvent && ct.startsWith('text/event-stream')) startSse();
  else if (onEvent && ct.startsWith('application/json')) json = [];
  // Gövdenin ilk baytlarından (pre: en çok SNIFF_BYTES) biçimi söyler: 'sse', 'json', 'unread' ya da henüz
  // söylenemiyorsa null. Baştaki BOM atlanır. Olay akışı: boş satırlardan (CR, LF) sonra bir alan ("event:", "data:",
  // "id:", "retry:") ya da yorum satırı (":"); alan adından önce boşluk ya da sekme olan satır alan değildir. JSON: her
  // boşluktan sonra "{". Sonuç yalnızca gövdenin ilk SNIFF_BYTES baytına bağlıdır, parçalara nasıl bölündüğüne değil:
  // erken verilen karar, daha çok bayt gelince değişmeyecek olandır.
  const sniff = (pre, bom, last) => {
    let line = bom;
    while (line < pre.length && (pre[line] === 0x0a || pre[line] === 0x0d)) line++;
    let any = line;
    while (any < pre.length && (pre[any] === 0x20 || pre[any] === 0x09 || pre[any] === 0x0a || pre[any] === 0x0d)) any++;
    if (any < pre.length && pre[any] === 0x7b) return 'json';
    if (any === pre.length) return last ? 'unread' : null;
    if (any !== line) return 'unread';
    if (SSE_START.test(pre.subarray(line, line + 7).toString('latin1'))) return 'sse';
    return last || pre.length - line >= 7 ? 'unread' : null;
  };
  // buf: yeni gelen parça (final ise boş). Karar verilince tutulan baş BOM'suz olarak, ardından parçanın kalanı
  // okuyucuya verilir; karar verilemezse baş (SNIFF_BYTES'tan az bayt) tutulur.
  const decide = (buf, final) => {
    const room = SNIFF_BYTES - head.length;
    const pre = buf.length ? Buffer.concat([head, buf.subarray(0, room)]) : head;
    // Yarım gelmiş bir BOM (EF ya da EF BB) henüz karar verdirmez.
    const partBom = !final && pre.length < 3 && pre.length > 0 && pre[0] === 0xef && (pre.length < 2 || pre[1] === 0xbb);
    const bom = pre.length >= 3 && pre[0] === 0xef && pre[1] === 0xbb && pre[2] === 0xbf ? 3 : 0;
    const format = partBom ? null : sniff(pre, bom, final || pre.length >= SNIFF_BYTES);
    if (!format) { head = pre; return; }
    head = null;
    if (format === 'unread') return;
    fromBody = true;
    if (format === 'sse') startSse(); else json = [];
    take(pre.subarray(bom));
    if (buf.length > room) take(buf.subarray(room));
  };
  const guard = fn => { if (failed) return; try { fn(); } catch { failed = true; } };
  return {
    push(buf) {
      // Boş parça hiçbir şey taşımaz; tutulmaz ve ayrıştırıcıya verilmez.
      if (!buf || !buf.length) return;
      guard(() => { if (head) decide(buf, false); else take(buf); });
    },
    end() {
      guard(() => {
        if (head) decide(Buffer.alloc(0), true);
        if (sse) sse.end();
        else if (json) {
          let d = null;
          try { d = JSON.parse(Buffer.concat(json).toString('utf8')); } catch { d = null; }
          // Akışsız bir yanıt genellikle bir hata gövdesidir: { error: { type, code } } ya da { type: 'error', error }.
          // Tanınan bir yanıt nesnesi (başarısız olsa da model, efor, katman ve kullanım taşır) kendi okuyucusuna gider.
          if (isObj(d)) {
            if (d.object === 'response' || d.type === 'message') onEvent(f, '', d);
            else if (isObj(d.error)) takeError(f, d.error);
            else if (d.detail !== undefined) f.error_type = 'detail';
            else onEvent(f, '', d);
          }
        }
      });
    },
    fields() {
      // Sınırı aşan akışsız gövde okunmaz; kayıt bunu söyler.
      const out = { ...f, format: sse ? 'sse' : oversized ? 'unread' : jsonBytes ? 'json' : 'unread' };
      if (fromBody) out.format_from = 'body';
      if (oversized) out.json_oversized = true;
      if (sse && sse.oversized) out.oversized_events = sse.oversized;
      if (failed) out.reader_failed = true;
      return out;
    },
  };
}

module.exports = { SseReader, reader, MAX_EVENT_BYTES };
