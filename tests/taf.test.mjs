// Run with: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTaf, evaluateTaf, ceilingOf } from '../taf.js';

const MINIMUMS = { ceiling: 1500, visibility: 5000, wind: 25 };
const H = 3_600_000;
// 10 December 2026, 06:30 UTC.
const NOW = Date.UTC(2026, 11, 10, 6, 30);

function evaluate(raw, hours = 3, now = NOW, minimums = MINIMUMS) {
  return evaluateTaf(parseTaf(raw, now), minimums, now, now + hours * H);
}

test('CAVOK is green', () => {
  const r = evaluate('TAF ESSA 100500Z 1006/1112 24008KT CAVOK');
  assert.equal(r.status, 'green');
  assert.deepEqual(r.findings, []);
});

test('reads header and validity', () => {
  const taf = parseTaf('TAF AMD ESGG 100512Z 1006/1112 24008KT CAVOK=', NOW);
  assert.equal(taf.station, 'ESGG');
  assert.equal(taf.issued, Date.UTC(2026, 11, 10, 5, 12));
  assert.equal(taf.validFrom, Date.UTC(2026, 11, 10, 6));
  assert.equal(taf.validTo, Date.UTC(2026, 11, 11, 12));
});

test('low prevailing ceiling is red', () => {
  const r = evaluate('TAF ESSA 100500Z 1006/1112 22010KT 9999 BKN012');
  assert.equal(r.status, 'red');
  assert.deepEqual(r.findings[0].problems, [{ type: 'ceiling', value: 1200, limit: 1500 }]);
});

test('FEW and SCT layers are not a ceiling', () => {
  assert.equal(ceilingOf(parseTaf('TAF ESSA 100500Z 1006/1112 22010KT 9999 FEW005 SCT008 BKN030', NOW).slices[0].conditions), 3000);
  assert.equal(evaluate('TAF ESSA 100500Z 1006/1112 22010KT 9999 FEW005 SCT008').status, 'green');
});

test('vertical visibility counts as ceiling', () => {
  const r = evaluate('TAF ESSA 100500Z 1006/1112 VRB02KT 0300 FG VV001');
  assert.equal(r.status, 'red');
  assert.deepEqual(r.findings[0].problems.map((p) => p.type), ['ceiling', 'visibility']);
});

test('only TEMPO below minimums is yellow', () => {
  const r = evaluate('TAF ESSA 100500Z 1006/1112 22010KT 9999 BKN035 TEMPO 1007/1010 4000 -RA BKN010');
  assert.equal(r.status, 'yellow');
  assert.equal(r.findings.length, 1);
  assert.equal(r.findings[0].kind, 'tempo');
  assert.deepEqual(r.findings[0].problems.map((p) => p.type), ['ceiling', 'visibility']);
});

test('PROB30 TEMPO with thunderstorm is yellow', () => {
  const r = evaluate('TAF ESSA 100500Z 1006/1112 22010KT 9999 SCT040 PROB30 TEMPO 1008/1010 TSRA SCT030CB');
  assert.equal(r.status, 'yellow');
  assert.equal(r.findings[0].kind, 'prob');
  assert.equal(r.findings[0].text, 'PROB30 TEMPO 1008/1010 TSRA SCT030CB');
  assert.deepEqual(r.findings[0].problems.map((p) => p.value), ['TSRA', 'SCT030CB']);
});

test('freezing rain in the base forecast is red', () => {
  assert.equal(evaluate('TAF ESSA 100500Z 1006/1112 09008KT 9999 -FZRA BKN040').status, 'red');
});

test('gusts over the limit are red, wind in m/s is converted', () => {
  assert.equal(evaluate('TAF ESSA 100500Z 1006/1112 24018G30KT 9999 SCT040').status, 'red');
  // 13 m/s is about 25 kt: exactly at the limit is fine.
  assert.equal(evaluate('TAF UUEE 100500Z 1006/1112 24013MPS 9999 SCT040').status, 'green');
  assert.equal(evaluate('TAF UUEE 100500Z 1006/1112 24015MPS 9999 SCT040').status, 'red');
});

test('FM group after the window does not count, inside it does', () => {
  const raw = 'TAF ESSA 100500Z 1006/1112 22010KT 9999 SCT040 FM101200 27015KT 3000 BR OVC006';
  assert.equal(evaluate(raw, 3).status, 'green');
  const later = evaluate(raw, 6);
  assert.equal(later.status, 'red');
  assert.equal(later.findings[0].kind, 'fm');
});

test('FM keeps elements it does not repeat', () => {
  const taf = parseTaf('TAF ESSA 100500Z 1006/1112 22010KT 9999 BKN040 FM101200 27015KT', NOW);
  assert.equal(taf.slices[1].conditions.visibility, 10000);
  assert.equal(ceilingOf(taf.slices[1].conditions), 4000);
});

test('BECMG: both old and new count during the change, only new after it', () => {
  const raw = 'TAF ESSA 100500Z 1006/1112 22010KT 4000 BR BKN008 BECMG 1008/1010 9999 NSW SCT030';
  assert.equal(evaluate(raw, 1, Date.UTC(2026, 11, 10, 8, 30)).status, 'red');
  const during = evaluate(raw, 1, Date.UTC(2026, 11, 10, 8, 30));
  assert.ok(during.findings.some((f) => f.beforeChange));
  assert.equal(evaluate(raw, 2, Date.UTC(2026, 11, 10, 10)).status, 'green');
});

test('US style visibility in statute miles', () => {
  assert.equal(parseTaf('TAF KJFK 100520Z 1006/1112 18010KT P6SM SCT250', NOW).slices[0].conditions.visibility, 10000);
  assert.equal(parseTaf('TAF KJFK 100520Z 1006/1112 18010KT 1 1/2SM BR OVC005', NOW).slices[0].conditions.visibility, 2414);
  assert.equal(parseTaf('TAF KJFK 100520Z 1006/1112 18010KT 3SM BR OVC005', NOW).slices[0].conditions.visibility, 4828);
});

test('window outside the validity is none', () => {
  assert.equal(evaluate('TAF ESSA 080500Z 0806/0912 24008KT CAVOK').status, 'none');
});

test('month rollover: issued 31 December, valid into January', () => {
  const now = Date.UTC(2027, 0, 1, 0, 30);
  const taf = parseTaf('TAF ESSA 312300Z 0100/0206 24008KT CAVOK', now);
  assert.equal(taf.issued, Date.UTC(2026, 11, 31, 23));
  assert.equal(taf.validFrom, Date.UTC(2027, 0, 1, 0));
  assert.equal(taf.validTo, Date.UTC(2027, 0, 2, 6));
  assert.equal(evaluateTaf(taf, MINIMUMS, now, now + 3 * H).status, 'green');
});

test('hour 24 means midnight of the next day', () => {
  const taf = parseTaf('TAF ESSA 101100Z 1012/1024 24008KT CAVOK', NOW);
  assert.equal(taf.validTo, Date.UTC(2026, 11, 11, 0));
});

test('remarks and temperature groups are ignored', () => {
  const taf = parseTaf('TAF ESSA 100500Z 1006/1112 24008KT 9999 SCT040 TX05/1013Z TNM02/1105Z RMK NXT FCST BY 11Z', NOW);
  assert.deepEqual(taf.slices[0].conditions.weather, undefined);
  assert.equal(taf.slices.length, 1);
});

test('multi-line raw TAF from the API is accepted', () => {
  const raw = `TAF ESSA 100500Z 1006/1112 22010KT 9999 BKN035
      TEMPO 1007/1010 4000 -RA BKN010
      BECMG 1012/1014 27015KT`;
  assert.equal(evaluate(raw).status, 'yellow');
});

test('garbage is rejected with an error', () => {
  assert.throws(() => parseTaf('hello world', NOW));
  assert.throws(() => parseTaf('TAF ESSA 100500Z 24008KT', NOW));
});
