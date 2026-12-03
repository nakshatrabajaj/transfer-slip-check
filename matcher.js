/* Transfer slip -> CRM tracker matcher.
   Pure logic, no DOM: runs in the page and under Node for tests.
   A slip line is located in the tracker by batch number first, then confirmed by brand. */
(function (root) {
  'use strict';

  var FORM_WORDS = { TAB: 1, TABS: 1, TABLET: 1, TABLETS: 1, CAP: 1, CAPS: 1, CAPSULE: 1, CAPSULES: 1,
    SYP: 1, SYRUP: 1, SUSP: 1, SUSPENSION: 1, DRY: 1, INJ: 1, OINT: 1, OINTMENT: 1, CREAM: 1, GEL: 1,
    SACHET: 1, DROPS: 1, DROP: 1, POWDER: 1, LOTION: 1 };
  var SAMPLE_WORDS = { SAMPLE: 1, SAMPLES: 1, PHYSICIAN: 1, PHYSICIANS: 1 };
  var COMPANY_NOISE = { PVT: 1, LTD: 1, PRIVATE: 1, LIMITED: 1, LLP: 1, INC: 1, OPC: 1, THE: 1 };
  var PACK_RE = /^(\d+X\d+(X\d+)?|\d+(ML|GM|G|KG|MM))$/;

  function text(v) { return v == null ? '' : String(v).replace(/\s+/g, ' ').trim(); }

  /* "T26K432F" -> base "T26K432", suffix "F". The letter after the last digit is the
     sub-batch given to one brand of a shared bulk batch. Letter O inside the number is
     read as zero ("T26KO55" = "T26K055"). No digits (blank, "BNG") = no batch yet. */
  function parseBatch(raw) {
    var k = text(raw).toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!/\d/.test(k) || k.length < 3) return null;
    var m = k.match(/^(.*\d)([A-Z]*)$/);
    var base = m[1].charAt(0) + m[1].slice(1).replace(/O/g, '0');
    return { base: base, suffix: m[2], key: base + m[2] };
  }

  /* A tracker cell can hold more than one batch ("T26J225 / T26J226"). */
  function parseBatches(raw) {
    var out = [], seen = {};
    text(raw).split(/[\/,;&+]|\s{1,}|\bAND\b/i).forEach(function (part) {
      var b = parseBatch(part);
      if (b && b.key.length >= 4 && !seen[b.key]) { seen[b.key] = 1; out.push(b); }
    });
    if (!out.length) { var whole = parseBatch(raw); if (whole) out.push(whole); }
    return out;
  }

  /* Brand key: pack size, dosage-form words and "sample" markers at the end are dropped,
     so "ROSUTRAK-GOLD 10 CAP" = "ROSUTRAK-GOLD 10" and "INTESTOZYME (10X10)" = "INTESTOZYME". */
  function brandKey(raw) {
    var tokens = text(raw).toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
    var sample = false;
    while (tokens.length > 1) {
      var last = tokens[tokens.length - 1];
      if (SAMPLE_WORDS[last]) { sample = true; tokens.pop(); }
      else if (FORM_WORDS[last] || PACK_RE.test(last)) tokens.pop();
      else break;
    }
    return { key: tokens.join(''), sample: sample };
  }

  function companyKey(raw) {
    return text(raw).toUpperCase().replace(/\([^)]*\)?/g, ' ').split(/[^A-Z0-9]+/)
      .filter(function (t) { return t && !COMPANY_NOISE[t]; }).join('');
  }

  function lev(a, b) {
    if (a === b) return 0;
    var prev = [], i, j;
    for (j = 0; j <= b.length; j++) prev[j] = j;
    for (i = 1; i <= a.length; i++) {
      var cur = [i];
      for (j = 1; j <= b.length; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1));
      }
      prev = cur;
    }
    return prev[b.length];
  }
  function sim(a, b) { var n = Math.max(a.length, b.length); return n ? 1 - lev(a, b) / n : 0; }

  /* same | close | diff. Strength digits must agree: "ROZARX 10" is never "ROZARX 20". */
  function brandRel(a, b) {
    if (!a || !b) return 'diff';
    if (a === b) return 'same';
    if (a.replace(/\D/g, '') !== b.replace(/\D/g, '')) return 'diff';
    var short = a.length < b.length ? a : b, long = a.length < b.length ? b : a;
    if (short.length >= 5 && long.indexOf(short) === 0) return 'close';
    if (short.length >= 6 && sim(a, b) >= 0.84) return 'close';
    return 'diff';
  }

  /* same | blank | diff */
  function companyRel(a, b) {
    if (!a || !b) return 'blank';
    if (a === b) return 'same';
    var short = a.length < b.length ? a : b, long = a.length < b.length ? b : a;
    if (short.length >= 5 && long.indexOf(short) === 0) return 'same';
    if (short.length >= 7 && sim(a, b) >= 0.88) return 'same';
    return 'diff';
  }

  function isDone(v) { return /^(done|completed|yes|true)$/i.test(text(v)); }

  /* tabs: [{name, rows: [{row, company, brand, batch, section, completed, delivery, stage}]}] */
  function buildIndex(tabs) {
    var byBase = {}, byBrand = {}, noBatch = [], companies = {}, count = 0, pending = 0;
    tabs.forEach(function (tab, tabOrder) {
      tab.rows.forEach(function (r) {
        var bk = brandKey(r.brand), ck = companyKey(r.company);
        var rec = {
          tab: tab.name, tabOrder: tabOrder, row: r.row,
          company: text(r.company), brand: text(r.brand), batch: text(r.batch), section: text(r.section),
          completed: text(r.completed), done: isDone(r.completed), delivery: text(r.delivery), stage: text(r.stage),
          batches: parseBatches(r.batch), bk: bk.key, sample: bk.sample, ck: ck
        };
        count++; if (!rec.done) pending++;
        if (rec.batches.length) rec.batches.forEach(function (b) { (byBase[b.base] = byBase[b.base] || []).push({ rec: rec, b: b }); });
        else noBatch.push(rec);
        if (rec.bk) (byBrand[rec.bk] = byBrand[rec.bk] || []).push(rec);
        if (ck) { var c = companies[ck] = companies[ck] || {}; c[tab.name] = (c[tab.name] || 0) + 1; }
      });
    });
    return { byBase: byBase, byBrand: byBrand, noBatch: noBatch, companies: companies, count: count, pending: pending,
      tabs: tabs.map(function (t) { return t.name; }) };
  }

  function matchLine(line, index) {
    var S = parseBatch(line.batch), bk = brandKey(line.brand), ck = companyKey(line.party);
    var high = [], check = [], related = [], used = {};
    function add(list, rec, how) {
      var id = rec.tab + '#' + rec.row;
      if (used[id]) return;
      used[id] = 1;
      list.push({ tab: rec.tab, tabOrder: rec.tabOrder, row: rec.row, brand: rec.brand, batch: rec.batch, company: rec.company,
        section: rec.section, completed: rec.completed, done: rec.done, delivery: rec.delivery, stage: rec.stage, how: how });
    }

    if (S) {
      (index.byBase[S.base] || []).forEach(function (hit) {
        var rec = hit.rec, T = hit.b;
        var rel = T.suffix === S.suffix ? 'exact' : (!T.suffix || !S.suffix) ? 'base' : 'sibling';
        var br = brandRel(bk.key, rec.bk), co = companyRel(ck, rec.ck);
        var written = br === 'close' ? ' Brand is written slightly differently.' : '';
        if (rel === 'exact' && br !== 'diff') add(high, rec, written.trim());
        else if (rel === 'exact' && S.suffix && co !== 'diff') add(high, rec, 'Batch matches exactly, but the tracker calls the brand "' + rec.brand + '".');
        /* Tracker batch without the slip's last letter is the everyday case and needs no note. */
        else if (rel === 'base' && br !== 'diff') add(high, rec, ((T.suffix ? 'The slip batch has no suffix letter; the tracker has ' + rec.batch + '.' : '') + written).trim());
        else if (rel === 'sibling' && br !== 'diff') add(check, rec, 'Same brand, but the tracker batch is ' + rec.batch + ' and the slip says ' + text(line.batch) + '.');
        else if (rel !== 'sibling' && co === 'same') add(check, rec, 'Same party and batch, but the tracker brand is "' + rec.brand + '".');
        else add(related, rec, '');
      });
    }

    /* Tracker rows that still have no batch number (blank or BNG): brand + party is all there is. */
    if (!high.length && bk.key) {
      index.noBatch.forEach(function (rec) {
        var br = brandRel(bk.key, rec.bk);
        if (br === 'diff') return;
        var co = companyRel(ck, rec.ck);
        if (co === 'same' || (co === 'blank' && br === 'same')) {
          add(check, rec, 'Tracker row has no batch number yet' + (rec.batch ? ' (' + rec.batch + ')' : '') + '. Brand' +
            (co === 'same' ? ' and party match.' : ' matches; the tracker row has no party name.'));
        }
      });
    }

    var status = high.length ? (high.some(function (m) { return !m.done; }) ? 'tick' : 'done') : check.length ? 'check' : 'missing';
    var hints = [];
    if (status === 'missing') hints = buildHints(line, index, bk, ck, related);
    return { line: line, status: status, matches: high.length ? high : check, hints: hints };
  }

  function buildHints(line, index, bk, ck, related) {
    var hints = [];
    var history = (index.byBrand[bk.key] || []).slice().sort(function (a, b) { return b.row - a.row; });
    if (history.length) {
      var h = history[0];
      hints.push('Earlier batch of this brand: ' + h.tab + ' row ' + h.row + ' (' + (h.batch || 'no batch') + ', ' + (h.done ? 'Done' : 'Pend') + ')');
    }
    var tabsFor = {};
    Object.keys(index.companies).forEach(function (key) {
      if (companyRel(ck, key) === 'same') {
        var per = index.companies[key];
        Object.keys(per).forEach(function (t) { tabsFor[t] = (tabsFor[t] || 0) + per[t]; });
      }
    });
    var ranked = Object.keys(tabsFor).sort(function (a, b) { return tabsFor[b] - tabsFor[a]; });
    if (ranked.length) hints.push("This party's orders are in: " + ranked.slice(0, 2).map(function (t) { return t + ' (' + tabsFor[t] + ')'; }).join(', '));
    if (related.length) {
      hints.push('Same bulk batch under another brand: ' + related.slice(0, 3).map(function (r) {
        return r.brand + ' (' + r.tab + ' row ' + r.row + ')';
      }).join(', '));
    }
    return hints;
  }

  function matchSlip(lines, tabs) {
    var index = buildIndex(tabs);
    var results = lines.map(function (line) { return matchLine(line, index); });
    var counts = { total: results.length, tick: 0, done: 0, check: 0, missing: 0 };
    results.forEach(function (r) { counts[r.status]++; });
    return { results: results, counts: counts, tracker: { rows: index.count, pending: index.pending, tabs: index.tabs } };
  }

  /* One entry per tracker row, grouped by tab, with the slip lines that point at it. */
  function groupByTab(results) {
    var tabs = {}, order = [];
    results.forEach(function (res) {
      if (res.status === 'missing') return;
      res.matches.forEach(function (m) {
        var t = tabs[m.tab];
        if (!t) { t = tabs[m.tab] = { tab: m.tab, tabOrder: m.tabOrder, rows: {}, list: [] }; order.push(t); }
        var e = t.rows[m.row];
        if (!e) { e = t.rows[m.row] = { match: m, lines: [], notes: [], confident: false }; t.list.push(e); }
        e.lines.push(res.line);
        if (m.how && e.notes.indexOf(m.how) < 0) e.notes.push(m.how);
        if (res.status !== 'check') e.confident = true;
      });
    });
    order.sort(function (a, b) { return a.tabOrder - b.tabOrder; });
    var rank = { tick: 0, check: 1, done: 2 };
    order.forEach(function (t) {
      t.list.forEach(function (e) { e.action = !e.confident ? 'check' : e.match.done ? 'done' : 'tick'; });
      t.list.sort(function (a, b) { return (rank[a.action] - rank[b.action]) || (a.match.row - b.match.row); });
      t.counts = { tick: 0, check: 0, done: 0 };
      t.list.forEach(function (e) { t.counts[e.action]++; });
      delete t.rows;
    });
    return order;
  }

  var api = { parseBatch: parseBatch, parseBatches: parseBatches, brandKey: brandKey, companyKey: companyKey,
    brandRel: brandRel, companyRel: companyRel, isDone: isDone, matchSlip: matchSlip, groupByTab: groupByTab, text: text };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.SlipMatcher = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
