// TAF parsing and evaluation against personal minimums.
//
// parseTaf() turns a raw TAF into a list of time slices, each with the
// forecast conditions in force during it. evaluateTaf() checks the slices
// that overlap a time window against the minimums and returns
// 'green', 'yellow', 'red' or 'none' (the TAF does not cover the window).
//
// The evaluation is deliberately conservative:
// - During a BECMG transition both the old and the new conditions count.
// - TEMPO and PROB groups below minimums give 'yellow'; prevailing
//   conditions (base, FM, BECMG) below minimums give 'red'.
// - Thunderstorms, freezing precipitation, hail, funnel clouds and squalls
//   give 'red' (or 'yellow' when they only appear in TEMPO/PROB).
//
// This is a hobby tool, not a substitute for an official weather briefing.

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

const CLOUD_RE = /^(FEW|SCT|BKN|OVC)(\d{3}|\/\/\/)(CB|TCU|\/\/\/)?$/;
const VERTICAL_VISIBILITY_RE = /^VV(\d{3}|\/\/\/)$/;
const WIND_RE = /^(\d{3}|VRB)(\d{2,3})(?:G(\d{2,3}))?(KT|MPS|KMH)$/;
const VISIBILITY_M_RE = /^(\d{4})(NDV)?$/;
const VISIBILITY_SM_RE = /^(P)?(?:(\d+)|(\d)\/(\d))SM$/;
const WEATHER_RE = /^(?:\+|-|VC)?(?:MI|BC|PR|DR|BL|SH|TS|FZ)*(?:DZ|RA|SN|SG|PL|GR|GS|UP|BR|FG|FU|VA|DU|SA|HZ|PO|SQ|FC|SS|DS)*$/;
const HAZARD_RE = /TS|FZ|GR|FC|SQ/;

const METERS_PER_SM = 1609.344;
const KT_PER_MPS = 1.943844;
const KT_PER_KMH = 0.539957;

// ---------- Time ----------

// A TAF gives only day-of-month and hour. Pick the month (previous, same
// or next relative to `anchor`) that puts the time closest to the anchor.
function resolveTime(anchor, day, hour, minute = 0) {
  const base = new Date(anchor);
  let best = null;
  for (const monthOffset of [-1, 0, 1]) {
    const t = Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + monthOffset, day, hour, minute);
    if (best === null || Math.abs(t - anchor) < Math.abs(best - anchor)) best = t;
  }
  return best;
}

// "1012/1112" -> [from, to] in milliseconds since the epoch.
function parsePeriod(token, anchor) {
  const m = /^(\d{2})(\d{2})\/(\d{2})(\d{2})$/.exec(token);
  if (!m) return null;
  const from = resolveTime(anchor, +m[1], +m[2]);
  let to = resolveTime(from, +m[3], +m[4]);
  if (to <= from) to += 30 * DAY_MS; // Should not happen; keeps the order sane.
  return [from, to];
}

// ---------- Conditions ----------

// Reads weather elements from tokens. Only elements that appear are set,
// so the result can be merged on top of the previous conditions.
function parseConditions(tokens) {
  const c = {};
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    let m;
    if (token === 'CAVOK') {
      c.visibility = 10000;
      c.clouds = [];
      c.weather = [];
    } else if ((m = WIND_RE.exec(token))) {
      const factor = m[4] === 'MPS' ? KT_PER_MPS : m[4] === 'KMH' ? KT_PER_KMH : 1;
      c.wind = {
        direction: m[1] === 'VRB' ? null : +m[1],
        speed: Math.round(+m[2] * factor),
        gust: m[3] ? Math.round(+m[3] * factor) : null,
      };
    } else if ((m = VISIBILITY_M_RE.exec(token))) {
      c.visibility = +m[1] === 9999 ? 10000 : +m[1];
    } else if ((m = VISIBILITY_SM_RE.exec(token))) {
      let miles = m[2] !== undefined ? +m[2] : +m[3] / +m[4];
      // "1 1/2SM": a whole number in the previous token.
      if (m[3] !== undefined && /^\d$/.test(tokens[i - 1] ?? '')) miles += +tokens[i - 1];
      c.visibility = m[1] ? 10000 : Math.round(miles * METERS_PER_SM);
    } else if ((m = CLOUD_RE.exec(token))) {
      c.clouds = (c.clouds ?? []).concat({
        cover: m[1],
        base: m[2] === '///' ? null : +m[2] * 100,
        type: m[3] && m[3] !== '///' ? m[3] : null,
      });
    } else if ((m = VERTICAL_VISIBILITY_RE.exec(token))) {
      c.clouds = (c.clouds ?? []).concat({ cover: 'VV', base: m[1] === '///' ? null : +m[1] * 100, type: null });
    } else if (['NSC', 'SKC', 'NCD', 'CLR'].includes(token)) {
      c.clouds = [];
    } else if (token === 'NSW') {
      c.weather = [];
    } else if (token.length >= 2 && WEATHER_RE.test(token) && !/^[+-]$/.test(token)) {
      c.weather = (c.weather ?? []).concat(token);
    }
    // Anything else (TX/TN temperatures, QNH, wind shear …) is ignored.
  }
  return c;
}

function merge(previous, changes) {
  return { ...previous, ...changes };
}

// Lowest broken/overcast layer or vertical visibility, in feet.
export function ceilingOf(conditions) {
  const bases = (conditions.clouds ?? [])
    .filter((layer) => ['BKN', 'OVC', 'VV'].includes(layer.cover) && layer.base !== null)
    .map((layer) => layer.base);
  return bases.length ? Math.min(...bases) : null;
}

// ---------- Parsing ----------

function isGroupStart(token) {
  return /^FM\d{6}$/.test(token) || token === 'BECMG' || token === 'TEMPO' || /^PROB\d{2}$/.test(token);
}

/**
 * Parses a raw TAF. `now` (ms) is used to work out which month the
 * day-of-month numbers belong to.
 * Returns { station, issued, validFrom, validTo, raw, slices }.
 * Each slice: { from, to, kind: 'base'|'fm'|'becmg'|'tempo'|'prob', text, conditions },
 * plus beforeChange: true for the old conditions during a BECMG transition.
 */
export function parseTaf(raw, now = Date.now()) {
  const text = raw.replace(/\s+/g, ' ').replace(/=\s*$/, '').trim();
  const tokens = text.split(' ');
  let i = 0;
  if (tokens[i] === 'TAF') i++;
  while (['AMD', 'COR', 'RTD'].includes(tokens[i])) i++;

  const station = tokens[i++];
  if (!/^[A-Z][A-Z0-9]{3}$/.test(station ?? '')) throw new Error('Could not find the station in the TAF');

  let issued = now;
  const issueMatch = /^(\d{2})(\d{2})(\d{2})Z$/.exec(tokens[i] ?? '');
  if (issueMatch) {
    issued = resolveTime(now, +issueMatch[1], +issueMatch[2], +issueMatch[3]);
    i++;
  }
  const validity = parsePeriod(tokens[i++] ?? '', issued);
  if (!validity) throw new Error('Could not find the validity period in the TAF');
  const [validFrom, validTo] = validity;

  // Split the rest into groups; stop at remarks.
  const groups = [];
  let current = { head: 'BASE', tokens: [] };
  for (; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === 'RMK') break;
    // "PROB30 TEMPO" is one group.
    if (isGroupStart(token) && !(token === 'TEMPO' && /^PROB\d{2}$/.test(current.head) && current.tokens.length === 0)) {
      groups.push(current);
      current = { head: token, tokens: [] };
    } else if (token === 'TEMPO' && /^PROB\d{2}$/.test(current.head)) {
      current.head += ' TEMPO';
    } else {
      current.tokens.push(token);
    }
  }
  groups.push(current);

  const slices = [];
  let prevailing = {};
  let start = validFrom;
  const close = (end) => {
    if (end > start) slices.push({ from: start, to: end, kind: prevailing.kind, text: prevailing.text, conditions: prevailing.conditions });
  };

  for (const group of groups) {
    const groupText = [group.head === 'BASE' ? '' : group.head, ...group.tokens].join(' ').trim();
    if (group.head === 'BASE') {
      prevailing = { kind: 'base', text: groupText, conditions: parseConditions(group.tokens) };
      continue;
    }
    if (group.head.startsWith('FM')) {
      const m = /^FM(\d{2})(\d{2})(\d{2})$/.exec(group.head);
      const at = resolveTime(issued, +m[1], +m[2], +m[3]);
      close(at);
      prevailing = { kind: 'fm', text: groupText, conditions: merge(prevailing.conditions, parseConditions(group.tokens)) };
      start = Math.max(start, at);
      continue;
    }
    const period = parsePeriod(group.tokens[0] ?? '', issued);
    if (!period) continue; // Malformed group: skip it rather than guess.
    const [from, to] = period;
    const changes = parseConditions(group.tokens.slice(1));

    if (group.head === 'BECMG') {
      close(from);
      const after = merge(prevailing.conditions, changes);
      // During the change either the old or the new conditions may apply.
      slices.push({ from, to, kind: 'becmg', text: groupText, beforeChange: true, conditions: prevailing.conditions });
      slices.push({ from, to, kind: 'becmg', text: groupText, conditions: after });
      prevailing = { kind: 'becmg', text: groupText, conditions: after };
      start = Math.max(start, to);
    } else {
      const kind = group.head.startsWith('PROB') ? 'prob' : 'tempo';
      slices.push({ from, to, kind, text: groupText, conditions: merge(prevailing.conditions, changes) });
    }
  }
  close(validTo);

  slices.sort((a, b) => a.from - b.from);
  return { station, issued, validFrom, validTo, raw: text, slices };
}

// ---------- Evaluation ----------

/**
 * Checks one set of conditions. Returns a list of problems:
 * { type: 'ceiling'|'visibility'|'wind'|'weather', value, limit }.
 * `minimums`: { ceiling (ft), visibility (m), wind (kt, gusts included) }.
 */
export function checkConditions(conditions, minimums) {
  const problems = [];
  const ceiling = ceilingOf(conditions);
  if (ceiling !== null && ceiling < minimums.ceiling) {
    problems.push({ type: 'ceiling', value: ceiling, limit: minimums.ceiling });
  }
  if (conditions.visibility !== undefined && conditions.visibility < minimums.visibility) {
    problems.push({ type: 'visibility', value: conditions.visibility, limit: minimums.visibility });
  }
  if (conditions.wind) {
    const strongest = Math.max(conditions.wind.speed, conditions.wind.gust ?? 0);
    if (strongest > minimums.wind) problems.push({ type: 'wind', value: strongest, limit: minimums.wind });
  }
  for (const code of conditions.weather ?? []) {
    if (HAZARD_RE.test(code)) problems.push({ type: 'weather', value: code, limit: null });
  }
  for (const layer of conditions.clouds ?? []) {
    if (layer.type === 'CB' && layer.base !== null) problems.push({ type: 'weather', value: `${layer.cover}${String(layer.base / 100).padStart(3, '0')}CB`, limit: null });
  }
  return problems;
}

/**
 * Evaluates a parsed TAF for the window [from, to] (ms).
 * Returns { status: 'green'|'yellow'|'red'|'none', findings }, where
 * findings lists every slice in the window that breaks a minimum.
 */
export function evaluateTaf(taf, minimums, from, to) {
  const inWindow = taf.slices.filter((s) => s.from < to && s.to > from);
  if (inWindow.length === 0) return { status: 'none', findings: [] };

  const findings = [];
  let status = 'green';
  for (const slice of inWindow) {
    const problems = checkConditions(slice.conditions, minimums);
    if (problems.length === 0) continue;
    findings.push({ ...slice, problems });
    const temporary = slice.kind === 'tempo' || slice.kind === 'prob';
    if (!temporary) status = 'red';
    else if (status === 'green') status = 'yellow';
  }
  return { status, findings };
}
