/**
 * HUM 3000 World Literature · My Scores
 * Lets each student see only their own scores, feedback and running grades,
 * using their student number and a private access code.
 *
 * Deploy: Deploy → New deployment → Web app → Execute as: Me · Who has access: Anyone.
 * The gradebook itself stays private; this script reads it with your access.
 */

var TERMS = ['Prelim', 'Midterm', 'Final'];
var COMPONENTS = {
  PB: 'Performance-based',
  RS: 'Recitation/Participation/Seatwork',
  AA: 'Attendance/Assignment',
  EX: 'Major Exam'
};
var MAX_FAILS = 5;          // wrong attempts allowed per student number...
var LOCK_SECONDS = 900;     // ...before a 15-minute lockout
var GRADEBOOK_ID = '1wTMdMZI9Th8MHv_roIchyArrDJjz00PrYc7BC3O79m4';

// A web app has no "active" spreadsheet, so open the gradebook by its ID.
function book_() { return SpreadsheetApp.getActive() || SpreadsheetApp.openById(GRADEBOOK_ID); }

/* ---------------- Web app ---------------- */

function doGet(e) {
  var p = (e && e.parameter) || {};
  var out;
  try {
    out = lookup_(String(p.sn || ''), String(p.code || ''));
  } catch (err) {
    console.error(err && err.stack || err);
    out = { ok: false, error: 'The score page is having trouble right now. Please try again later.' };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function lookup_(snRaw, codeRaw) {
  var sn = norm_(snRaw), code = norm_(codeRaw).replace(/[^A-Z0-9]/g, '');
  if (!sn || !code) return { ok: false, error: 'Enter your student number and access code.' };

  var cache = CacheService.getScriptCache();
  var failKey = 'fail:' + sn;
  var fails = Number(cache.get(failKey) || 0);
  if (fails >= MAX_FAILS) {
    return { ok: false, error: 'Too many wrong attempts. Wait 15 minutes and try again, or message your professor on MS Teams.' };
  }

  var ss = SpreadsheetApp.openById(GRADEBOOK_ID);
  var settings = readSettings_(ss);
  if (!settings.release) {
    return { ok: false, error: 'Scores are not open for viewing right now. Please check again later.' };
  }

  var student = findStudent_(ss, sn);
  if (!student || !student.code || norm_(student.code) !== code) {
    cache.put(failKey, String(fails + 1), LOCK_SECONDS);
    return { ok: false, error: 'That student number and access code do not match. Check both and try again.' };
  }
  cache.remove(failKey);

  var items = readItems_(ss);
  var scores = readRow_(ss, 'Scores', sn);
  var feedback = readRow_(ss, 'Feedback', sn);
  var result = computeStudent(items, scores, feedback, settings);
  result.ok = true;
  result.name = student.first + ' ' + student.last;
  result.firstName = student.first;
  result.message = settings.message || '';
  result.asOf = Utilities.formatDate(new Date(), 'Asia/Manila', 'd MMMM yyyy, h:mm a');
  return result;
}

/* ---------------- Grade engine (pure; no spreadsheet calls) ---------------- */

/**
 * items:    [{id, term, component, name, max, module}]
 * scores:   {itemId: number|''}
 * feedback: {itemId: text}
 * settings: {lastTerm, w:{PB,RS,AA}, cs, ex, pass, showEq, eq:[[from, label]...]}
 */
function computeStudent(items, scores, feedback, settings) {
  var lastIdx = TERMS.indexOf(settings.lastTerm);
  if (lastIdx < 0) lastIdx = 0;
  var terms = [];
  for (var t = 0; t <= lastIdx; t++) {
    var termName = TERMS[t];
    var list = items.filter(function (it) { return it.term === termName; });
    var comp = {};
    ['PB', 'RS', 'AA', 'EX'].forEach(function (k) { comp[k] = { earned: 0, possible: 0, graded: 0, total: 0 }; });
    var shown = list.map(function (it) {
      var key = compKey_(it.component);
      var raw = scores[it.id];
      var has = raw !== '' && raw !== null && raw !== undefined && !isNaN(Number(raw));
      if (key) {
        comp[key].total++;
        if (has && it.max > 0) {
          comp[key].earned += Number(raw);
          comp[key].possible += it.max;
          comp[key].graded++;
        }
      }
      return {
        id: it.id, name: it.name, component: COMPONENTS[key] || it.component, module: it.module,
        score: has ? Number(raw) : null, max: it.max,
        feedback: String(feedback[it.id] || '').trim()
      };
    });

    var comps = [], wSum = 0, wPct = 0;
    ['PB', 'RS', 'AA'].forEach(function (k) {
      var c = comp[k];
      var pct = c.possible > 0 ? 100 * c.earned / c.possible : null;
      if (pct !== null) { wSum += settings.w[k]; wPct += settings.w[k] * pct; }
      comps.push({ key: k, name: COMPONENTS[k], weight: settings.w[k], pct: round2_(pct), graded: c.graded, total: c.total });
    });
    var cs = wSum > 0 ? wPct / wSum : null;
    var ex = comp.EX.possible > 0 ? 100 * comp.EX.earned / comp.EX.possible : null;
    var grade = null, status = 'none';
    if (cs !== null && ex !== null) { grade = settings.cs * cs + settings.ex * ex; status = 'complete'; }
    else if (cs !== null) { grade = cs; status = 'running'; }       // projected: assumes the exam at the same level
    else if (ex !== null) { grade = ex; status = 'running'; }
    var allCs = comps.every(function (c) { return c.total === 0 || c.graded === c.total; });

    terms.push({
      name: termName, status: status, classStanding: round2_(cs), exam: round2_(ex),
      grade: round2_(grade), csComplete: allCs && cs !== null,
      equivalent: settings.showEq ? equiv_(grade, settings.eq) : null,
      components: comps, items: shown
    });
  }

  var withGrades = terms.filter(function (x) { return x.grade !== null; });
  var sem = null;
  if (withGrades.length) {
    var sum = withGrades.reduce(function (a, x) { return a + x.grade; }, 0);
    var g = sum / withGrades.length;
    var final = withGrades.length === 3 && withGrades.every(function (x) { return x.status === 'complete'; });
    sem = {
      grade: round2_(g), status: final ? 'final' : 'projected', basedOn: withGrades.map(function (x) { return x.name; }),
      passed: g >= settings.pass, equivalent: settings.showEq ? equiv_(g, settings.eq) : null
    };
  }
  return { terms: terms, semester: sem, passing: settings.pass, weights: { w: settings.w, cs: settings.cs, ex: settings.ex } };
}

function compKey_(label) {
  var s = String(label || '').toLowerCase();
  if (s.indexOf('performance') === 0) return 'PB';
  if (s.indexOf('recitation') === 0 || s.indexOf('seatwork') >= 0) return 'RS';
  if (s.indexOf('attendance') === 0 || s.indexOf('assignment') >= 0) return 'AA';
  if (s.indexOf('exam') >= 0) return 'EX';
  return null;
}
function equiv_(g, table) {
  if (g === null) return null;
  for (var i = 0; i < table.length; i++) if (g >= table[i][0]) return table[i][1];
  return null;
}
function round2_(x) { return x === null || x === undefined ? null : Math.round(x * 100) / 100; }
function norm_(s) { return String(s || '').trim().toUpperCase(); }
function truthy_(v) { return v === true || String(v).trim().toUpperCase() === 'TRUE'; }

/* ---------------- Sheet readers ---------------- */

function readSettings_(ss) {
  var v = ss.getSheetByName('Settings').getDataRange().getValues();
  var map = {}, eq = [], inEq = false;
  v.forEach(function (r) {
    var k = String(r[0]).trim();
    if (k === 'From %') { inEq = true; return; }
    if (inEq) { if (r[0] !== '' && r[1] !== '') eq.push([Number(r[0]), String(r[1])]); return; }
    if (k) map[k] = r[1];
  });
  eq.sort(function (a, b) { return b[0] - a[0]; });
  return {
    release: truthy_(map['Release scores']),
    lastTerm: String(map['Last term to show'] || 'Prelim').trim(),
    w: { PB: Number(map['Performance-based weight'] || 0.5), RS: Number(map['Recitation/Participation/Seatwork weight'] || 0.3), AA: Number(map['Attendance/Assignment weight'] || 0.2) },
    cs: Number(map['Class standing weight'] || 0.7),
    ex: Number(map['Major exam weight'] || 0.3),
    pass: Number(map['Passing grade (%)'] || 75),
    showEq: truthy_(map['Show grade equivalent']),
    message: String(map['Message to students'] || '').trim(),
    eq: eq
  };
}

function readItems_(ss) {
  var v = ss.getSheetByName('Items').getDataRange().getValues();
  return v.slice(1).filter(function (r) { return String(r[0]).trim(); }).map(function (r) {
    return { id: String(r[0]).trim(), term: String(r[1]).trim(), component: String(r[2]).trim(), name: String(r[3]).trim(), max: Number(r[4]) || 0, module: String(r[5] || '').trim() };
  });
}

function findStudent_(ss, sn) {
  var v = ss.getSheetByName('Roster').getDataRange().getValues();
  for (var i = 1; i < v.length; i++) {
    if (norm_(v[i][0]) === sn) return { sn: sn, last: String(v[i][1]).trim(), first: String(v[i][2]).trim(), email: v[i][3], code: String(v[i][4]).trim() };
  }
  return null;
}

function readRow_(ss, sheetName, sn) {
  var v = ss.getSheetByName(sheetName).getDataRange().getValues();
  var head = v[0].map(function (h) { return String(h).trim(); });
  for (var i = 1; i < v.length; i++) {
    if (norm_(v[i][0]) === sn) {
      var o = {};
      for (var c = 2; c < head.length; c++) if (head[c]) o[head[c]] = v[i][c];
      return o;
    }
  }
  return {};
}

/* ---------------- Professor's menu ---------------- */

function onOpen() {
  SpreadsheetApp.getUi().createMenu('HUM 3000')
    .addItem('Generate missing access codes', 'generateCodes')
    .addItem('Add Roster students to Scores and Feedback', 'syncRows')
    .addItem('Update Summary tab', 'updateSummary')
    .addToUi();
}

function generateCodes() {
  var sh = SpreadsheetApp.getActive().getSheetByName('Roster');
  var v = sh.getDataRange().getValues();
  var used = {}, made = 0;
  v.slice(1).forEach(function (r) { if (r[4]) used[norm_(r[4])] = true; });
  var abc = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  for (var i = 1; i < v.length; i++) {
    if (!String(v[i][0]).trim() || String(v[i][4]).trim()) continue;
    var c;
    do { c = ''; for (var k = 0; k < 6; k++) c += abc.charAt(Math.floor(Math.random() * abc.length)); } while (used[c]);
    used[c] = true;
    sh.getRange(i + 1, 5).setValue(c);
    made++;
  }
  SpreadsheetApp.getUi().alert(made + ' new access code(s) created. Send each student their own code privately, for example in an MS Teams chat.');
}

function syncRows() {
  var ss = SpreadsheetApp.getActive();
  var ro = ss.getSheetByName('Roster').getDataRange().getValues().slice(1).filter(function (r) { return String(r[0]).trim(); });
  var added = 0;
  ['Scores', 'Feedback'].forEach(function (name) {
    var sh = ss.getSheetByName(name);
    var have = {};
    sh.getDataRange().getValues().slice(1).forEach(function (r) { have[norm_(r[0])] = true; });
    ro.forEach(function (r) {
      if (!have[norm_(r[0])]) { sh.appendRow([r[0], String(r[1]).trim() + ', ' + String(r[2]).trim()]); if (name === 'Scores') added++; }
    });
  });
  SpreadsheetApp.getUi().alert(added + ' student(s) added to Scores and Feedback.');
}

function updateSummary() {
  var ss = SpreadsheetApp.getActive();
  var settings = readSettings_(ss);
  settings.lastTerm = 'Final';   // the summary is for you: always compute every term
  var items = readItems_(ss);
  var ro = ss.getSheetByName('Roster').getDataRange().getValues().slice(1).filter(function (r) { return String(r[0]).trim(); });
  var out = [['Student No.', 'Name', 'Prelim', 'Prelim status', 'Midterm', 'Midterm status', 'Final', 'Final status', 'Semester', 'Semester status', 'Passing?']];
  ro.forEach(function (r) {
    var sn = norm_(r[0]);
    var res = computeStudent(items, readRow_(ss, 'Scores', sn), readRow_(ss, 'Feedback', sn), settings);
    var row = [r[0], String(r[1]).trim() + ', ' + String(r[2]).trim()];
    res.terms.forEach(function (t) { row.push(t.grade === null ? '' : t.grade, t.status === 'none' ? '' : t.status); });
    var s = res.semester;
    row.push(s ? s.grade : '', s ? s.status : '', s ? (s.passed ? 'Yes' : 'No') : '');
    out.push(row);
  });
  var sh = ss.getSheetByName('Summary') || ss.insertSheet('Summary');
  sh.clear();
  sh.getRange(1, 1, out.length, out[0].length).setValues(out);
  sh.getRange(1, 1, 1, out[0].length).setFontWeight('bold').setBackground('#5c0f1c').setFontColor('#ffffff');
  sh.setFrozenRows(1);
  sh.getRange(out.length + 2, 1).setValue('Updated ' + Utilities.formatDate(new Date(), 'Asia/Manila', 'd MMM yyyy h:mm a') + '. "running" = exam not yet recorded; the grade shown is class standing so far.');
}
