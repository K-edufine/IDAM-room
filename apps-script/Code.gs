/**
 * 이담초 특별실 예약 — 데이터 API (구글 시트 + Apps Script)
 * 화면은 GitHub Pages(정적 사이트)에 있고, 이 스크립트는 시트를 읽고 쓰는 일만 합니다.
 *
 * 처음 한 번: 함수 'setup' 을 선택하고 ▶ 실행 → 시트 탭이 자동으로 만들어집니다.
 * 화면: 이 프로젝트에 HTML 파일 'Index'(저장소의 apps-script/Index.html)를 넣으면 웹 앱 주소로 바로 예약 화면이 열려요.
 * 그다음: 배포 → 새 배포 → 웹 앱 (실행: 나, 액세스: 모든 사용자) → 나온 URL을 사이트의 config.js 에 넣기.
 *
 * 교실 이름, 시간 칸, 고정 시간표, 관리자 비밀번호는 모두 시트에서 고칩니다. 코드는 고칠 필요가 없어요.
 * 시트를 고치면 캐시가 저절로 비워집니다(onEdit). 혹시 반영이 안 되면 'clearCache' 를 실행하세요.
 */

var SHEET = {
  SETTINGS: '설정',
  ROOMS: '교실',
  SLOTS: '시간칸',
  FIXED: '고정시간표',
  BOOKINGS: '예약'
};
var DAYS = ['월', '화', '수', '목', '금'];
// 확정 마감일이 휴일이면 그 전 평일로 당깁니다. 설정 탭 '휴일'에서 고쳐요.
var HOLIDAYS_DEFAULT_ = '2026-12-25, 2027-01-01';
var HOLIDAYS_DESC_ = '이 날짜가 확정 마감일이면 마감을 그 전 평일로 당겨요. 쉼표로 구분(예: 2026-12-25, 2027-01-01)';
var TZ = 'Asia/Seoul';
var BOOKING_HEADER = ['ID', '교실', '날짜', '시간칸', '종류', '이름', '학년반', '용도', '비밀번호(암호화)', '등록시각', '반복묶음'];

/* ───────────── API 진입점 ───────────── */

var API_ = {
  apiStart: function () { return apiStart(); },
  apiInit: function () { return apiInit(); },
  apiToday: function () { return apiToday(); },
  apiWeek: function (room, monday) { return apiWeek(room, monday); },
  apiWeeks: function (list) { return apiWeeks(list); },
  apiBook: function (req) { return apiBook(req); },
  apiYield: function (req) { return apiYield(req); },
  apiConfirm: function (req) { return apiConfirm(req); },
  apiWait: function (req) { return apiWait(req); },
  apiMyClass: function (cls, monday) { return apiMyClass(cls, monday); },
  apiBulk: function (req) { return apiBulk(req); },
  apiCancel: function (id, pw, all) { return apiCancel(id, pw, all); }
};
var READ_ONLY_ = ['apiStart', 'apiInit', 'apiToday', 'apiWeek', 'apiWeeks', 'apiMyClass'];

/**
 * 주소만 열면(fn 없음) 예약 화면을 보여 줍니다. 화면 파일은 이 프로젝트의 HTML 파일 'Index' 예요.
 * 읽기: ?fn=apiWeek&args=["AI교실","2026-12-14"]
 */
function doGet(e) {
  var p = (e && e.parameter) || {};
  if (!p.fn) {
    return HtmlService.createHtmlOutputFromFile('Index')
      .setTitle((getSetting_('학교 이름') || '우리 학교') + ' 특별실 예약')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1');
  }
  if (READ_ONLY_.indexOf(p.fn) < 0) return json_({ ok: false, err: '쓰기는 POST로 보내야 해요.' });
  return handle_(p.fn, p.args ? JSON.parse(p.args) : []);
}

/** 쓰기: 본문 {"fn":"apiBook","args":[{...}]} (Content-Type: text/plain) */
function doPost(e) {
  var body = {};
  try { body = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, err: '요청 형식이 이상해요.' }); }
  return handle_(body.fn, body.args || []);
}

/** 웹 앱 화면(google.script.run)에서 부르는 입구. GET/POST와 같은 규칙으로 처리합니다. */
function rpc(fn, args) {
  if (!API_.hasOwnProperty(fn)) return { ok: false, err: '없는 기능이에요: ' + fn };
  try {
    return { ok: true, res: API_[fn].apply(null, args || []) };
  } catch (err) {
    return { ok: false, err: String(err && err.message || err) };
  }
}

function handle_(fn, args) {
  if (!API_.hasOwnProperty(fn)) return json_({ ok: false, err: '없는 기능이에요: ' + fn });
  try {
    return json_({ ok: true, res: API_[fn].apply(null, args) });
  } catch (err) {
    return json_({ ok: false, err: String(err && err.message || err) });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/* ───────────── 화면에서 부르는 함수 ───────────── */

/** 첫 화면: 기본 정보와 지금 현황을 한 번에 (호출 1회) */
function apiStart() {
  var init = apiInit();
  var monday = mondayOf_(init.today);
  var weeks = {};
  init.rooms.forEach(function (r) { weeks[r] = apiWeek(r, monday); });
  return { init: init, today: apiToday(), monday: monday, weeks: weeks };
}

/** 여러 교실·여러 주를 한 번에: [[교실, 월요일], ...] */
function apiWeeks(list) {
  return (list || []).slice(0, 12).map(function (x) { return apiWeek(x[0], x[1]); });
}

function mondayOf_(date) {
  var p = date.split('-').map(Number);
  var wd = new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay();
  return addDays_(date, wd === 0 ? 1 : wd === 6 ? 2 : 1 - wd);
}

/** 첫 화면에 필요한 정보: 학교 이름, 교실 목록, 시간 칸 목록, 오늘 날짜 */
function apiInit() {
  return {
    school: getSetting_('학교 이름') || '우리 학교',
    notice: getSetting_('안내 문구') || '',
    rooms: getRooms_(),
    roomMemo: getRoomMemo_(),
    roomMode: getRoomModes_(),
    classes: getClasses_(),
    holidays: getHolidays_(),
    slots: getSlots_(),
    today: todayStr_()
  };
}

/** 한 교실의 한 주(월요일 날짜 기준) 고정 배정과 예약 */
function apiWeek(room, monday) {
  var dates = weekDates_(monday);
  var fixed = getFixed_(room); // fixed[slot][dayIndex] = '3학년'
  var rows = readBookings_().filter(function (b) {
    return b.room === room && dates.indexOf(b.date) >= 0;
  });
  var cfg = getRoomCfg_(room), now = nowStr_();
  var cells = {}, deadlines = {};
  dates.forEach(function (date, di) {
    deadlines[date] = deadlineOf_(cfg, date);
    getSlots_().forEach(function (s) {
      var recs = rows.filter(function (b) { return b.date === date && b.slot === s.name; });
      var c = resolveCell_(cfg, (fixed[s.name] || [])[di] || '', recs, date, now);
      cells[date + '|' + s.name] = publicCell_(c);
    });
  });
  return {
    dates: dates,
    fixed: fixed,
    bookings: rows.map(publicBooking_),
    cells: cells,
    mode: cfg.mode,
    deadlines: deadlines,
    now: now,
    today: todayStr_()
  };
}

/** 지금 현황판: 오늘 모든 교실의 모든 시간 칸 상태 */
function apiToday() {
  var today = todayStr_();
  var now = Utilities.formatDate(new Date(), TZ, 'HH:mm');
  var p = today.split('-').map(Number);
  var wd = new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay();
  var out = { date: today, now: now, weekend: wd < 1 || wd > 5, rooms: [] };
  if (out.weekend) return out;
  var di = wd - 1;
  var all = readBookings_().filter(function (b) { return b.date === today; });
  var slots = getSlots_();
  var nowFull = nowStr_();
  getRooms_().forEach(function (room) {
    var fixed = getFixed_(room);
    var cfg = getRoomCfg_(room);
    var cells = {};
    slots.forEach(function (s) {
      var recs = all.filter(function (b) { return b.room === room && b.slot === s.name; });
      var c = resolveCell_(cfg, (fixed[s.name] || [])[di] || '', recs, today, nowFull);
      var bk = c.booking;
      if (c.state === 'booked') cells[s.name] = { state: 'booked', who: (bk.cls ? bk.cls + ' ' : '') + bk.name, purpose: bk.purpose };
      else if (c.state === 'fixed' || c.state === 'pending') cells[s.name] = { state: 'fixed', who: c.fixedText };
      else if (c.state === 'yield') cells[s.name] = { state: 'yield', who: c.fixedText, released: c.released };
      else cells[s.name] = { state: 'free' };
    });
    out.rooms.push({ room: room, cells: cells });
  });
  return out;
}

/**
 * 예약 (여러 시간 칸을 한 번에, 반복 가능)
 * req = {room, date, slots:[...], name, cls, purpose, pw, repeatUntil?:'yyyy-MM-dd'}
 * repeatUntil 이 있으면 같은 요일로 매주 반복. 이미 찬 칸은 건너뛰고 알려 줍니다.
 */
function apiBook(req) {
  req = clean_(req);
  if (!req.name) throw new Error('이름을 적어 주세요.');
  if (!/^\d{4}$/.test(req.pw)) throw new Error('비밀번호는 숫자 4자리로 적어 주세요.');
  if (!req.slots || !req.slots.length) throw new Error('시간을 골라 주세요.');
  checkRoomAndDate_(req.room, req.date);

  var dates = [req.date];
  var repeat = /^\d{4}-\d{2}-\d{2}$/.test(req.repeatUntil);
  if (repeat) {
    if (req.repeatUntil < req.date) throw new Error('반복 끝나는 날이 시작일보다 빨라요.');
    var d = req.date;
    while (true) {
      d = addDays_(d, 7);
      if (d > req.repeatUntil) break;
      dates.push(d);
      if (dates.length > 53) throw new Error('반복은 1년까지만 할 수 있어요.');
    }
  }

  return withLock_(function () {
    var all = readBookings_(true);
    var fixed = getFixed_(req.room);
    var cfg = getRoomCfg_(req.room), now = nowStr_();
    var dayIdx = dayIndex_(req.date);
    var validSlots = getSlots_().map(function (s) { return s.name; });
    var ok = [], skipped = [];

    dates.forEach(function (date) {
      req.slots.forEach(function (slot) {
        if (validSlots.indexOf(slot) < 0) throw new Error('없는 시간 칸이에요: ' + slot);
        var same = all.filter(function (b) {
          return b.room === req.room && b.date === date && b.slot === slot;
        });
        var c = resolveCell_(cfg, (fixed[slot] || [])[dayIdx] || '', same, date, now);
        var reason = '';
        var gradeOk = c.grade && req.cls.indexOf(c.grade + '-') === 0;
        if (c.state === 'booked') reason = c.booking.name + ' 예약';
        else if ((c.state === 'pending' || c.state === 'fixed') && gradeOk) reason = '';
        else if (c.state === 'pending') reason = c.grade ? c.fixedText + ' 우선(마감 전에는 ' + c.fixedText + ' 반만)' : c.fixedText + ' 고정(확정 전)';
        else if (c.state === 'fixed') reason = c.grade ? c.fixedText + ' 우선' : c.fixedText + ' 고정';
        if (reason) skipped.push({ date: date, slot: slot, reason: reason });
        else ok.push({ date: date, slot: slot });
      });
    });

    if (!repeat && skipped.length) {
      var k = skipped[0];
      throw new Error(k.slot + '은(는) 이미 ' + k.reason + '이에요. 새로고침해 주세요.');
    }
    if (!ok.length) throw new Error('고른 날짜와 시간이 모두 차 있어요.');

    var sh = sheet_(SHEET.BOOKINGS);
    var now = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm');
    var hash = hash_(req.pw);
    var series = repeat ? 'R' + newId_() : '';
    var rows = ok.map(function (x) {
      return [newId_(), req.room, x.date, x.slot, '예약', req.name, req.cls || '', req.purpose || '', hash, now, series];
    });
    sh.getRange(sh.getLastRow() + 1, 1, rows.length, rows[0].length).setNumberFormat('@').setValues(rows);
    return { ok: true, count: rows.length, skipped: skipped };
  });
}

/**
 * 고정 시간 양보 ("이번 주는 안 써요")
 * req = {room, date, slots:[...], name, pw}
 */
function apiYield(req) {
  req = clean_(req);
  if (!req.name) throw new Error('이름을 적어 주세요.');
  if (!/^\d{4}$/.test(req.pw)) throw new Error('비밀번호는 숫자 4자리로 적어 주세요.');
  checkRoomAndDate_(req.room, req.date);

  return withLock_(function () {
    var all = readBookings_(true);
    var fixed = getFixed_(req.room);
    var cfg = getRoomCfg_(req.room), now = nowStr_();
    var dayIdx = dayIndex_(req.date);
    req.slots.forEach(function (slot) {
      if (!(fixed[slot] && fixed[slot][dayIdx])) throw new Error(slot + '은(는) 고정 시간이 아니에요.');
      var same = all.filter(function (b) { return b.room === req.room && b.date === req.date && b.slot === slot; });
      var c = resolveCell_(cfg, fixed[slot][dayIdx], same, req.date, now);
      if (c.grade) throw new Error(slot + '은(는) ' + c.fixedText + ' 칸이라 양보할 필요 없어요. 아무도 예약하지 않으면 마감 뒤 저절로 풀려요.');
      if (c.yieldRec) throw new Error(slot + '은(는) 이미 양보되어 있어요.');
      if (c.state !== 'fixed' && c.state !== 'pending') throw new Error(slot + '은(는) 이미 풀린 칸이에요. 새로고침해 주세요.');
    });
    var sh = sheet_(SHEET.BOOKINGS);
    var now = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm');
    var hash = hash_(req.pw);
    var rows = req.slots.map(function (slot) {
      return [newId_(), req.room, req.date, slot, '양보', req.name, req.cls || '', '', hash, now, ''];
    });
    sh.getRange(sh.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
    return { ok: true, count: rows.length };
  });
}

/** 예약 취소 / 양보 철회. 본인 비밀번호 또는 관리자 비밀번호 */
function apiCancel(id, pw, wholeSeries) {
  pw = String(pw || '').trim();
  return withLock_(function () {
    var sh = sheet_(SHEET.BOOKINGS);
    var values = sh.getDataRange().getValues();
    for (var i = 1; i < values.length; i++) {
      if (String(values[i][0]) !== String(id)) continue;
      var isAdmin = isAdminPw_(pw);
      if (!isAdmin && values[i][8] !== hash_(pw)) throw new Error('비밀번호가 맞지 않아요.');
      var b = rowToBooking_(values[i]);
      if (b.type === '양보' && !isAdmin) {
        var taken = readBookings_(true).some(function (x) {
          return x.room === b.room && x.date === b.date && x.slot === b.slot && (x.type === '예약' || x.type === '대기');
        });
        if (taken) throw new Error('양보한 시간에 이미 다른 분이 예약(대기)했어요. 그분과 먼저 이야기해 주세요.');
      }
      if (wholeSeries && b.series) {
        // 같은 반복 묶음 중 오늘 이후 것만 지움 (지난 기록은 남김)
        var today = todayStr_(), n = 0;
        for (var j = values.length - 1; j >= 1; j--) {
          if (String(values[j][10] || '') === b.series && dateStr_(values[j][2]) >= today) {
            sh.deleteRow(j + 1); n++;
          }
        }
        return { ok: true, count: n };
      }
      sh.deleteRow(i + 1);
      return { ok: true, count: 1 };
    }
    throw new Error('이미 취소되었거나 찾을 수 없어요. 새로고침해 주세요.');
  });
}


/**
 * 고정 칸 사용 확정 (확정 필요 교실)
 * req = {room, items:[{date, slot}], name, cls, pw}
 * 마감 전의 '확정 전' 칸만 확정할 수 있어요.
 */
function apiConfirm(req) {
  var items = (req && req.items || []).slice(0, 60).map(function (x) {
    return { date: String(x.date || '').trim(), slot: String(x.slot || '').trim() };
  });
  req = clean_(req);
  if (!req.name) throw new Error('이름을 적어 주세요.');
  if (!/^\d{4}$/.test(req.pw)) throw new Error('비밀번호는 숫자 4자리로 적어 주세요.');
  if (!items.length) throw new Error('확정할 칸을 골라 주세요.');
  items.forEach(function (x) { checkRoomAndDate_(req.room, x.date); });

  return withLock_(function () {
    var all = readBookings_(true);
    var fixed = getFixed_(req.room);
    var cfg = getRoomCfg_(req.room), now = nowStr_();
    items.forEach(function (x) {
      var fx = (fixed[x.slot] || [])[dayIndex_(x.date)] || '';
      var same = all.filter(function (b) { return b.room === req.room && b.date === x.date && b.slot === x.slot; });
      var c = resolveCell_(cfg, fx, same, x.date, now);
      if (c.grade) throw new Error(x.slot + '은(는) ' + c.fixedText + ' 칸이라 확정 대신 반 이름으로 예약해 주세요.');
      if (c.state !== 'pending') {
        throw new Error(x.date.slice(5) + ' ' + x.slot + '은(는) 확정할 수 있는 칸이 아니에요' +
          (c.released ? ' (마감이 지나 풀렸어요. 비어 있으면 그냥 예약하세요)' : '') + '.');
      }
    });
    var sh = sheet_(SHEET.BOOKINGS);
    var stamp = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm');
    var hash = hash_(req.pw);
    var rows = items.map(function (x) {
      return [newId_(), req.room, x.date, x.slot, '확정', req.name, req.cls || '', '', hash, stamp, ''];
    });
    sh.getRange(sh.getLastRow() + 1, 1, rows.length, rows[0].length).setNumberFormat('@').setValues(rows);
    return { ok: true, count: rows.length };
  });
}

/**
 * 고정 칸 대기 신청 (확정 필요 교실, 칸마다 1팀만)
 * req = {room, date, slots:[...], name, cls, purpose, pw}
 * 마감까지 고정반이 확정하지 않거나 양보하면 이 대기가 예약이 됩니다.
 */
function apiWait(req) {
  req = clean_(req);
  if (!req.name) throw new Error('이름을 적어 주세요.');
  if (!/^\d{4}$/.test(req.pw)) throw new Error('비밀번호는 숫자 4자리로 적어 주세요.');
  if (!req.slots.length) throw new Error('시간을 골라 주세요.');
  checkRoomAndDate_(req.room, req.date);

  return withLock_(function () {
    var all = readBookings_(true);
    var fixed = getFixed_(req.room);
    var cfg = getRoomCfg_(req.room), now = nowStr_();
    var dayIdx = dayIndex_(req.date);
    req.slots.forEach(function (slot) {
      var same = all.filter(function (b) { return b.room === req.room && b.date === req.date && b.slot === slot; });
      var c = resolveCell_(cfg, (fixed[slot] || [])[dayIdx] || '', same, req.date, now);
      if (c.state !== 'pending') throw new Error(slot + '은(는) 대기를 걸 수 있는 칸이 아니에요. 새로고침해 주세요.');
      if (c.waitRec) throw new Error(slot + '은(는) 이미 ' + (c.waitRec.cls ? c.waitRec.cls + ' ' : '') + c.waitRec.name + ' 선생님이 대기 중이에요.');
    });
    var sh = sheet_(SHEET.BOOKINGS);
    var stamp = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm');
    var hash = hash_(req.pw);
    var rows = req.slots.map(function (slot) {
      return [newId_(), req.room, req.date, slot, '대기', req.name, req.cls || '', req.purpose || '', hash, stamp, ''];
    });
    sh.getRange(sh.getLastRow() + 1, 1, rows.length, rows[0].length).setNumberFormat('@').setValues(rows);
    return { ok: true, count: rows.length };
  });
}


/**
 * 내 반: 한 주 동안 모든 교실에서 이 반(cls)이 가진 고정 칸
 * 반환 items: [{room, date, slot, mode, state, confirmed, released, deadline, waitRec, yieldRec, confirmRec}]
 */
function apiMyClass(cls, monday) {
  cls = String(cls || '').trim();
  var dates = weekDates_(monday);
  var all = readBookings_().filter(function (b) { return dates.indexOf(b.date) >= 0; });
  var now = nowStr_(), slots = getSlots_(), items = [];
  dates.forEach(function (date, di) {
    slots.forEach(function (s) {
      getRooms_().forEach(function (room) {
        var fx = (getFixed_(room)[s.name] || [])[di] || '';
        if (!matchCls_(fx, cls)) return;
        var cfg = getRoomCfg_(room);
        var recs = all.filter(function (b) { return b.room === room && b.date === date && b.slot === s.name; });
        var c = publicCell_(resolveCell_(cfg, fx, recs, date, now));
        c.room = room; c.date = date; c.slot = s.name; c.mode = cfg.mode; c.shared = fx !== cls;
        items.push(c);
      });
    });
  });
  return { cls: cls, dates: dates, items: items, now: now, today: todayStr_() };
}

/**
 * 내 반: 여러 교실의 고정 칸을 한 번에 확정 또는 양보 ('기본 사용' 교실은 빼요)
 * req = {cls, action:'confirm'|'yield', items:[{room, date, slot}], name, pw}
 * 처리할 수 없는 칸은 건너뛰고 skipped 로 알려 줍니다.
 */
function apiBulk(req) {
  var items = (req && req.items || []).slice(0, 120).map(function (x) {
    return { room: String(x.room || '').trim(), date: String(x.date || '').trim(), slot: String(x.slot || '').trim() };
  });
  var action = req && req.action === 'yield' ? 'yield' : 'confirm';
  req = clean_(req);
  if (!req.cls) throw new Error('반을 골라 주세요.');
  if (!req.name) throw new Error('이름을 적어 주세요.');
  if (!/^\d{4}$/.test(req.pw)) throw new Error('비밀번호는 숫자 4자리로 적어 주세요.');
  if (!items.length) throw new Error('칸을 하나 이상 골라 주세요.');
  items.forEach(function (x) { checkRoomAndDate_(x.room, x.date); });

  return withLock_(function () {
    var all = readBookings_(true), now = nowStr_(), ok = [], skipped = [];
    items.forEach(function (x) {
      var cfg = getRoomCfg_(x.room);
      var fx = (getFixed_(x.room)[x.slot] || [])[dayIndex_(x.date)] || '';
      var same = all.filter(function (b) { return b.room === x.room && b.date === x.date && b.slot === x.slot; });
      var c = resolveCell_(cfg, fx, same, x.date, now);
      var why = '';
      if (!matchCls_(fx, req.cls)) why = '우리 반 고정 칸이 아니에요';
      else if (c.grade) why = '학년 칸은 교실 주간표에서 반 이름으로 예약해 주세요';
      else if (cfg.mode !== '확정 필요') why = '기본 사용 교실은 칸을 직접 눌러 주세요';
      else if (action === 'confirm' && c.state !== 'pending') why = c.confirmed ? '이미 확정' : c.released ? '마감이 지나 풀림' : c.yieldRec ? '이미 양보' : '확정할 수 없음';
      else if (action === 'yield' && c.state !== 'pending' && c.state !== 'fixed') why = c.yieldRec ? '이미 양보' : c.released ? '마감이 지나 풀림' : '양보할 수 없음';
      if (why) skipped.push({ room: x.room, date: x.date, slot: x.slot, reason: why });
      else ok.push(x);
    });
    if (!ok.length) {
      throw new Error('처리할 수 있는 칸이 없어요' + (skipped[0] ? ' (' + skipped[0].reason + ')' : '') + '.');
    }
    var sh = sheet_(SHEET.BOOKINGS);
    var stamp = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm');
    var hash = hash_(req.pw), type = action === 'yield' ? '양보' : '확정';
    var rows = ok.map(function (x) {
      return [newId_(), x.room, x.date, x.slot, type, req.name, req.cls, '', hash, stamp, ''];
    });
    sh.getRange(sh.getLastRow() + 1, 1, rows.length, rows[0].length).setNumberFormat('@').setValues(rows);
    return { ok: true, count: rows.length, skipped: skipped };
  });
}

/** 고정 칸 글자가 이 반 것인지: '5-2' 그대로, 또는 '5학년'(학년 공동 칸) */
function matchCls_(fx, cls) {
  if (!fx || !cls) return false;
  if (fx === cls) return true;
  var m = fx.match(/^(\d)학년$/);
  return !!m && cls.indexOf(m[1] + '-') === 0;
}

/** 고정시간표에 나오는 반 이름 목록 (5-2, 1학년 등). 동아리 이름 같은 것도 섞일 수 있어요. */
function getClasses_() {
  var v = table_(SHEET.FIXED), seen = {};
  if (!v) return [];
  v.slice(1).forEach(function (r) {
    for (var i = 2; i <= 6; i++) { var t = String(r[i] || '').trim(); if (t) seen[t] = 1; }
  });
  return Object.keys(seen).sort(function (a, b) {
    var ka = /^\d/.test(a) ? '0' + a : '1' + a, kb = /^\d/.test(b) ? '0' + b : '1' + b;
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
}

/* ───────────── 칸 상태 계산 (한 곳에서만) ───────────── */

/**
 * 한 칸의 상태를 정합니다.
 *  booked  : 예약됨 (또는 대기가 예약으로 바뀐 칸)
 *  fixed   : 고정반이 씀 (기본 사용 교실, 또는 확정된 칸)
 *  pending : 확정 필요 교실에서 마감 전, 아직 확정 안 된 고정 칸 (대기 신청 가능)
 *  yield   : 고정 칸이지만 양보했거나 마감이 지나 풀림 → 누구나 예약 가능
 *  free    : 고정 없는 빈 칸
 */
function resolveCell_(cfg, fixedText, recs, date, now) {
  var pick = function (t) { return recs.filter(function (b) { return b.type === t; })[0] || null; };
  var c = {
    fixedText: fixedText, booking: pick('예약'), yieldRec: null, confirmRec: null, waitRec: null,
    deadline: '', confirmed: false, released: false, state: 'free',
    grade: gradeOf_(fixedText) // '6학년' 칸이면 '6' (학년 우선 칸: 그 학년 반이 직접 예약)
  };
  if (c.booking) { c.state = 'booked'; }
  if (!fixedText) { return c; }
  c.yieldRec = pick('양보');
  var needConfirm = cfg.mode === '확정 필요' && date >= cfg.since;
  if (needConfirm) {
    c.confirmRec = pick('확정');
    c.waitRec = pick('대기');
    c.deadline = deadlineOf_(cfg, date);
    c.confirmed = !!c.confirmRec;
  }
  if (c.booking) return c;
  if (c.yieldRec) {
    if (c.waitRec) { c.state = 'booked'; c.booking = c.waitRec; } else c.state = 'yield';
    return c;
  }
  if (!needConfirm || c.confirmed) { c.state = 'fixed'; return c; }
  if (now < c.deadline) { c.state = 'pending'; return c; }
  c.released = true;
  if (c.waitRec) { c.state = 'booked'; c.booking = c.waitRec; } else c.state = 'yield';
  return c;
}

function gradeOf_(t) {
  var m = String(t || '').match(/^(\d)학년$/);
  return m ? m[1] : '';
}

function publicCell_(c) {
  var pb = function (b) { return b ? publicBooking_(b) : null; };
  return {
    grade: c.grade,
    state: c.state, fixedText: c.fixedText, booking: pb(c.booking), yieldRec: pb(c.yieldRec),
    confirmRec: pb(c.confirmRec), waitRec: pb(c.waitRec), deadline: c.deadline,
    confirmed: c.confirmed, released: c.released
  };
}

/** 확정 마감 시각 'yyyy-MM-dd HH:mm'. 기본: 사용하는 주의 '앞 주' 월요일 16:00 */
function deadlineOf_(cfg, date) {
  if (cfg.mode !== '확정 필요') return '';
  var start = addDays_(mondayOf_(date), -7);
  return shiftHoliday_(addDays_(start, cfg.dlDay), cfg.holidays) + ' ' + cfg.dlTime;
}

/** 마감일이 휴일(설정 탭 '휴일')이거나 주말이면 그 전 평일로 당깁니다 */
function shiftHoliday_(d, holidays) {
  for (var i = 0; i < 10; i++) {
    var p = d.split('-').map(Number), wd = new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay();
    if (wd !== 0 && wd !== 6 && (holidays || []).indexOf(d) < 0) return d;
    d = addDays_(d, -1);
  }
  return d;
}

function getHolidays_() {
  return (getSetting_('휴일').match(/\d{4}-\d{2}-\d{2}/g) || []);
}

function nowStr_() {
  return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm');
}

/** 교실 탭 D열(고정 방식), E열(확정 마감) 읽기 */
function getRoomCfg_(room) {
  var since = getSetting_('확정 방식 시작일');
  since = /^\d{4}-\d{2}-\d{2}$/.test(since) ? since : '0000-00-00';
  var cfg = { mode: '기본 사용', dlDay: 4, dlTime: '16:00', since: since, holidays: getHolidays_() };
  var v = table_(SHEET.ROOMS);
  if (!v) return cfg;
  for (var i = 1; i < v.length; i++) {
    if (String(v[i][0]).trim() !== room) continue;
    var mode = String(v[i][3] || '').replace(/\s/g, '');
    if (mode === '확정필요') cfg.mode = '확정 필요';
    var m = String(v[i][4] || '').trim().match(/^([월화수목금토일])\S*\s*(\d{1,2}):(\d{2})/);
    if (m) { cfg.dlDay = '월화수목금토일'.indexOf(m[1]); cfg.dlTime = ('0' + m[2]).slice(-2) + ':' + m[3]; }
  }
  return cfg;
}

function getRoomModes_() {
  var out = {};
  getRooms_().forEach(function (r) {
    var c = getRoomCfg_(r);
    out[r] = { mode: c.mode, deadline: c.mode === '확정 필요' ? '월화수목금토일'[c.dlDay] + ' ' + c.dlTime : '', since: c.since };
  });
  return out;
}

/* ───────────── 처음 설치 ───────────── */

/** 처음 한 번 실행: 시트 탭과 기본값을 만듭니다. 이미 있는 탭은 건드리지 않아요. */
function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  ss.setSpreadsheetTimeZone(TZ);

  makeSheet_(SHEET.SETTINGS, [
    ['항목', '값', '설명'],
    ['학교 이름', '이담초', '화면 위에 나오는 이름'],
    ['관리자 비밀번호', 'admin1234', '이 비밀번호로 누구의 예약이든 취소할 수 있어요. 꼭 바꿔 주세요.'],
    ['안내 문구', '빈 칸을 누르면 예약돼요. 고정 시간을 안 쓰면 눌러서 양보해 주세요.', '화면 위에 작게 나오는 안내'],
    ['확정 방식 시작일', '', "이 날짜(예: 2027-03-02)부터 '확정 필요' 교실 규칙을 적용. 비우면 바로 적용"],
    ['휴일', HOLIDAYS_DEFAULT_, HOLIDAYS_DESC_]
  ], [140, 220, 420]);
  addSettingRow_('휴일', HOLIDAYS_DEFAULT_, HOLIDAYS_DESC_);
  addSettingRow_('확정 방식 시작일', '', "이 날짜(예: 2027-03-02)부터 '확정 필요' 교실 규칙을 적용. 비우면 바로 적용");

  makeSheet_(SHEET.ROOMS, [
    ['교실', '사용', '메모(위치 등, 현황판에 표시)', '고정 방식', '확정 마감'],
    ['AI교실', 'O', '', '확정 필요', '금 16:00'],
    ['발명공작실', 'O', '', '확정 필요', '금 16:00']
  ], [160, 60, 300, 90, 90]);
  addRoomModeColumns_();

  // 예전 버전으로 만든 시간칸 탭(시작·끝 열 없음)은 새 기본값으로 바꿉니다
  var oldSlots = ss.getSheetByName(SHEET.SLOTS);
  if (oldSlots && String(oldSlots.getRange(1, 4).getValue()).trim() !== '시작') {
    oldSlots.setName(SHEET.SLOTS + '_예전_' + Utilities.formatDate(new Date(), TZ, 'MMdd_HHmm'));
  }
  makeSheet_(SHEET.SLOTS, [
    ['시간칸', '시간(화면 표시)', '구분', '시작', '끝'],
    ['1교시', '09:00~09:40', '수업', '09:00', '09:40'],
    ['2교시', '09:50~10:30', '수업', '09:50', '10:30'],
    ['3교시', '10:40~11:20', '수업', '10:40', '11:20'],
    ['점심', '11:20~12:10', '점심', '11:20', '12:10'],
    ['4교시', '12:10~12:50', '수업', '12:10', '12:50'],
    ['5교시', '13:00~13:40', '수업', '13:00', '13:40'],
    ['6교시', '13:50~14:30', '수업', '13:50', '14:30'],
    ['14:30', '14:30~15:00', '방과후', '14:30', '15:00'],
    ['15:00', '15:00~15:30', '방과후', '15:00', '15:30'],
    ['15:30', '15:30~16:00', '방과후', '15:30', '16:00'],
    ['16:00', '16:00~16:30', '방과후', '16:00', '16:30']
  ], [90, 360, 80, 70, 70]);

  // 고정시간표: 아직 틀이 없는 교실만 줄을 만들어 줍니다 (교실을 추가한 뒤 setup 을 다시 실행하면 됨)
  if (!ss.getSheetByName(SHEET.FIXED)) {
    makeSheet_(SHEET.FIXED, [['교실', '시간칸', '월', '화', '수', '목', '금']], [110, 80, 90, 90, 90, 90, 90]);
  }
  var fsh = ss.getSheetByName(SHEET.FIXED);
  var have = fsh.getDataRange().getValues().slice(1).map(function (r) { return String(r[0]).trim(); });
  var add = [];
  getRooms_().forEach(function (r) {
    if (have.indexOf(r) >= 0) return;
    getSlots_().forEach(function (s) {
      if (s.kind === '수업') add.push([r, s.name, '', '', '', '', '']);
    });
  });
  if (add.length) {
    fsh.getRange(fsh.getLastRow() + 1, 1, add.length, 7).setNumberFormat('@').setValues(add);
  }

  if (!ss.getSheetByName(SHEET.BOOKINGS)) {
    makeSheet_(SHEET.BOOKINGS, [BOOKING_HEADER], [110, 100, 100, 70, 60, 80, 80, 200, 120, 130, 90]);
    var sh = ss.getSheetByName(SHEET.BOOKINGS);
    sh.getRange('A:K').setNumberFormat('@'); // 날짜가 자동 변환되지 않게 글자로 저장
  } else {
    var bsh = ss.getSheetByName(SHEET.BOOKINGS);
    if (String(bsh.getRange(1, 11).getValue()).trim() !== '반복묶음') {
      bsh.getRange(1, 11).setValue('반복묶음').setFontWeight('bold').setBackground('#e8eef7');
      bsh.getRange('K:K').setNumberFormat('@');
    }
  }

  var first = ss.getSheets()[0];
  if (first.getName() === '시트1' || first.getName() === 'Sheet1') {
    if (first.getLastRow() === 0) ss.deleteSheet(first);
  }
  clearCache();
  SpreadsheetApp.getActive().toast('준비 끝! 이제 배포 → 새 배포 → 웹 앱으로 API 주소를 만드세요.', '특별실 예약', 10);
}

/**
 * 2026학년도 특별실 시간표 넣기 (관리자가 한 번 실행)
 * - 교실 탭에 없는 교실만 추가합니다. (AI교실·발명공작실은 그대로)
 * - 고정시간표 탭에서 비어 있는 칸만 채웁니다. 이미 적힌 칸은 덮어쓰지 않아요.
 * - 교실 탭 '고정 방식'이 비어 있으면 체육관은 '기본 사용', 나머지는 '확정 필요(금 16:00)'로 적어요.
 * - 넣은 뒤에도 고정시간표·교실 탭에서 언제든 고치거나 지울 수 있어요.
 */
var TIMETABLE_2026 = {
  // 교실: { 시간칸: [월, 화, 수, 목, 금] }
  '체육관(미소관)': {
    '1교시': ['6-2', '5-4', '5-2', '2-2', '2-3'],
    '2교시': ['3-2', '6-4', '5-1', '5-1', '1-2'],
    '3교시': ['3-1', '6-3', '1-1', '5-2', '4-1'],
    '4교시': ['2-1', '6-2', '5-3', '5-3', '4-2'],
    '5교시': ['3-3', '6-1', '6-1', '5-4', '4-3'],
    '6교시': ['6-3', '배드민턴', '', '농구', '6-4']
  },
  '건강체력교실(4층)': {
    '1교시': ['', '', '3-1', '6-4', '2-1'],
    '2교시': ['4-2', '5-2', '3-2', '6-3', '2-2'],
    '3교시': ['4-3', '5-3', '4-1', '6-2', '2-3'],
    '4교시': ['1-1', '5-1', '3-3', '6-1', '1-2']
  },
  '건강체력교실(5층)': {
    '1교시': ['5-4', '1-1', '6-2', '2-1', '3-1'],
    '2교시': ['5-3', '1-2', '6-1', '2-2', '3-2'],
    '3교시': ['5-1', '4-3', '6-3', '2-3', '3-3'],
    '4교시': ['5-2', '4-2', '6-4', '4-1', ''],
    '6교시': ['', '', '방송댄스', '', '']
  },
  '독서나눔실': {
    '1교시': ['4-1', '4-3', '6-4', '3-3', '5-1'],
    '2교시': ['1-1', '2-1', '6-2', '3-2', '5-2'],
    '3교시': ['1-2', '2-2', '6-1', '3-1', '5-3'],
    '4교시': ['4-2', '2-3', '6-3', '', '5-4']
  },
  '컴퓨터실': {
    '1교시': ['3-2', '4-2', '6-3', '5-4', '1학년'],
    '2교시': ['3-1', '4-3', '6-4', '5-2', '2학년'],
    '3교시': ['3-3', '', '', '5-3', '6-1'],
    '4교시': ['4-1', '', '', '5-1', '6-2'],
    '6교시': ['컴퓨터', '', '컴퓨터', '', '컴퓨터']
  },
  '발명 동아리실': {}, // 고정 시간 없음
  // AI교실: 요일별 학년 배정 (월 6학년, 화 4학년, 수 3학년, 목 없음, 금 5학년). 1~6교시 모두.
  // 학년 칸은 반이 정해져 있지 않아요: 마감 전에는 그 학년 반만 반 이름으로 예약, 마감 뒤 비어 있으면 누구나.
  'AI교실': (function () {
    var day = ['6학년', '4학년', '3학년', '', '5학년'], out = {};
    ['1교시', '2교시', '3교시', '4교시', '5교시', '6교시'].forEach(function (s) { out[s] = day.slice(); });
    return out;
  })()
};

var ROOM_MODE_2026 = {
  '체육관(미소관)': ['기본 사용', ''],
  'AI교실': ['확정 필요', '금 16:00'],
  '발명공작실': ['확정 필요', '금 16:00'],
  '건강체력교실(4층)': ['확정 필요', '금 16:00'],
  '건강체력교실(5층)': ['확정 필요', '금 16:00'],
  '독서나눔실': ['확정 필요', '금 16:00'],
  '컴퓨터실': ['확정 필요', '금 16:00']
};

function addRooms2026() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var rsh = sheet_(SHEET.ROOMS);
  var fsh = sheet_(SHEET.FIXED);

  // 1) 교실 탭: 없는 교실만 아래에 추가
  addRoomModeColumns_();
  addSettingRow_('확정 방식 시작일', '', "이 날짜(예: 2027-03-02)부터 '확정 필요' 교실 규칙을 적용. 비우면 바로 적용");
  addSettingRow_('휴일', HOLIDAYS_DEFAULT_, HOLIDAYS_DESC_);
  var haveRooms = rsh.getDataRange().getValues().slice(1).map(function (r) { return String(r[0]).trim(); });
  var newRooms = Object.keys(TIMETABLE_2026).filter(function (r) { return haveRooms.indexOf(r) < 0; });
  if (newRooms.length) {
    rsh.getRange(rsh.getLastRow() + 1, 1, newRooms.length, 3).setNumberFormat('@')
      .setValues(newRooms.map(function (r) { return [r, 'O', '']; }));
  }
  // 고정 방식이 비어 있는 교실만 기본값을 적음 (체육관은 기본 사용, 잘 안 쓰는 교실은 확정 필요)
  var rv = rsh.getDataRange().getValues();
  for (var k = 1; k < rv.length; k++) {
    var name = String(rv[k][0]).trim();
    if (!name || !ROOM_MODE_2026[name]) continue;
    if (!String(rv[k][3] || '').trim()) {
      rsh.getRange(k + 1, 4, 1, 2).setNumberFormat('@').setValues([ROOM_MODE_2026[name]]);
    } else if (String(rv[k][4] || '').trim() === '월 16:00') {
      rsh.getRange(k + 1, 5).setNumberFormat('@').setValue('금 16:00'); // 12-21 바뀐 기본 마감
    }
  }

  // 2) 고정시간표 탭: 교실×수업 시간칸 줄이 없으면 만들고, 빈 칸만 채움
  var slots = getSlots_().filter(function (s) { return s.kind === '수업'; }).map(function (s) { return s.name; });
  var v = fsh.getDataRange().getValues();
  var rowOf = {};
  for (var i = 1; i < v.length; i++) rowOf[String(v[i][0]).trim() + '|' + String(v[i][1]).trim()] = i + 1;

  var filled = 0, skipped = 0;
  Object.keys(TIMETABLE_2026).forEach(function (room) {
    slots.forEach(function (slot) {
      var want = TIMETABLE_2026[room][slot] || ['', '', '', '', ''];
      var row = rowOf[room + '|' + slot];
      if (!row) {
        row = fsh.getLastRow() + 1;
        fsh.getRange(row, 1, 1, 7).setNumberFormat('@').setValues([[room, slot, '', '', '', '', '']]);
        rowOf[room + '|' + slot] = row;
      }
      var cur = fsh.getRange(row, 3, 1, 5).getValues()[0];
      var next = cur.map(function (c, d) {
        if (String(c).trim()) { if (want[d] && String(c).trim() !== want[d]) skipped++; return c; }
        if (want[d]) { filled++; return want[d]; }
        return c;
      });
      fsh.getRange(row, 3, 1, 5).setNumberFormat('@').setValues([next]);
    });
  });

  clearCache();
  ss.toast('교실 ' + newRooms.length + '곳 추가, 고정 칸 ' + filled + '개 입력' +
    (skipped ? ', 이미 다른 값이 있어 건너뛴 칸 ' + skipped + '개' : ''), '특별실 예약', 10);
}


/** 예전 교실 탭에 '고정 방식', '확정 마감' 열 제목이 없으면 붙입니다 (값은 건드리지 않음) */
function addRoomModeColumns_() {
  var sh = sheet_(SHEET.ROOMS);
  if (String(sh.getRange(1, 4).getValue()).trim() === '고정 방식') return;
  sh.getRange(1, 4, 1, 2).setValues([['고정 방식', '확정 마감']]).setFontWeight('bold').setBackground('#e8eef7');
  sh.getRange('D:E').setNumberFormat('@');
  sh.setColumnWidth(4, 90); sh.setColumnWidth(5, 90);
  sh.getRange(1, 4).setNote("기본 사용: 고정반이 그냥 씀(안 쓰면 양보).\n확정 필요: 다음 주 고정 칸을 마감까지 '사용 확정'해야 유지, 안 하면 풀려서 대기한 반이나 누구나 예약.");
  sh.getRange(1, 5).setNote("확정 필요 교실의 마감. 사용하는 주의 '앞 주' 요일과 시각. 예: 금 16:00");
}

function addSettingRow_(key, value, desc) {
  var sh = sheet_(SHEET.SETTINGS);
  var keys = sh.getDataRange().getValues().map(function (r) { return String(r[0]).trim(); });
  if (keys.indexOf(key) >= 0) return;
  sh.getRange(sh.getLastRow() + 1, 1, 1, 3).setNumberFormat('@').setValues([[key, value, desc]]);
}

/** 오래된 예약 정리(선택): 기본 1년 지난 기록을 지웁니다. */
function cleanupOld() {
  var limit = Utilities.formatDate(new Date(Date.now() - 365 * 864e5), TZ, 'yyyy-MM-dd');
  var sh = sheet_(SHEET.BOOKINGS);
  var v = sh.getDataRange().getValues();
  for (var i = v.length - 1; i >= 1; i--) {
    if (dateStr_(v[i][2]) < limit) sh.deleteRow(i + 1);
  }
}

/* ───────────── 내부 도우미 ───────────── */

function sheet_(name) {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sh) throw new Error("'" + name + "' 탭이 없어요. 관리자가 setup 을 먼저 실행해야 해요.");
  return sh;
}

function makeSheet_(name, rows, widths) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (ss.getSheetByName(name)) return;
  var sh = ss.insertSheet(name);
  sh.getRange(1, 1, rows.length, rows[0].length).setNumberFormat('@').setValues(rows);
  sh.getRange(1, 1, 1, rows[0].length).setFontWeight('bold').setBackground('#e8eef7');
  sh.setFrozenRows(1);
  (widths || []).forEach(function (w, i) { sh.setColumnWidth(i + 1, w); });
}

function getSetting_(key) {
  var v = table_(SHEET.SETTINGS);
  if (!v) return '';
  for (var i = 1; i < v.length; i++) if (String(v[i][0]).trim() === key) return String(v[i][1]).trim();
  return '';
}

function getRooms_() {
  var v = table_(SHEET.ROOMS);
  if (!v) return [];
  return v.slice(1)
    .filter(function (r) { return String(r[0]).trim() && String(r[1]).trim().toUpperCase() !== 'X'; })
    .map(function (r) { return String(r[0]).trim(); });
}

function getSlots_() {
  var v = table_(SHEET.SLOTS);
  if (!v) return [];
  return v.slice(1)
    .filter(function (r) { return String(r[0]).trim(); })
    .map(function (r) {
      return {
        name: String(r[0]).trim(), time: String(r[1]).trim(), kind: String(r[2]).trim() || '수업',
        start: hm_(r[3]), end: hm_(r[4])
      };
    });
}

function getRoomMemo_() {
  var out = {};
  var v = table_(SHEET.ROOMS);
  if (!v) return out;
  v.slice(1).forEach(function (r) {
    if (String(r[0]).trim()) out[String(r[0]).trim()] = String(r[2] || '').trim();
  });
  return out;
}

/** '9:00' → '09:00' */
function hm_(v) {
  var m = String(v || '').trim().match(/^(\d{1,2}):(\d{2})/);
  return m ? ('0' + m[1]).slice(-2) + ':' + m[2] : '';
}

/** fixed[시간칸][요일 0~4] = '3학년' */
function getFixed_(room) {
  var out = {};
  var v = table_(SHEET.FIXED);
  if (!v) return out;
  v.slice(1).forEach(function (r) {
    if (String(r[0]).trim() !== room) return;
    var slot = String(r[1]).trim();
    if (!slot) return;
    out[slot] = [r[2], r[3], r[4], r[5], r[6]].map(function (x) { return String(x).trim(); });
  });
  return out;
}

function readBookings_(fresh) {
  sheet_(SHEET.BOOKINGS);
  var v = table_(SHEET.BOOKINGS, fresh);
  return v.slice(1).filter(function (r) { return r[0]; }).map(rowToBooking_);
}

function rowToBooking_(r) {
  return {
    id: String(r[0]), room: String(r[1]), date: dateStr_(r[2]), slot: String(r[3]),
    type: String(r[4]), name: String(r[5]), cls: String(r[6]), purpose: String(r[7]), hash: r[8],
    series: String(r[10] || '')
  };
}

function publicBooking_(b) {
  return { id: b.id, date: b.date, slot: b.slot, type: b.type, name: b.name, cls: b.cls, purpose: b.purpose, series: b.series };
}

function dateStr_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
  return String(v).trim();
}

function todayStr_() {
  return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
}

function weekDates_(monday) {
  var p = monday.split('-').map(Number);
  var out = [];
  for (var i = 0; i < 5; i++) {
    var d = new Date(Date.UTC(p[0], p[1] - 1, p[2] + i));
    out.push(Utilities.formatDate(d, 'UTC', 'yyyy-MM-dd'));
  }
  return out;
}

function addDays_(date, n) {
  var p = date.split('-').map(Number);
  return Utilities.formatDate(new Date(Date.UTC(p[0], p[1] - 1, p[2] + n)), 'UTC', 'yyyy-MM-dd');
}

function dayIndex_(date) {
  var p = date.split('-').map(Number);
  var wd = new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay(); // 0=일
  if (wd < 1 || wd > 5) throw new Error('주말은 예약할 수 없어요.');
  return wd - 1;
}

function checkRoomAndDate_(room, date) {
  if (getRooms_().indexOf(room) < 0) throw new Error('없는 교실이에요.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('날짜가 이상해요.');
  if (date < todayStr_()) throw new Error('지난 날짜는 예약할 수 없어요.');
  dayIndex_(date);
}

function clean_(req) {
  req = req || {};
  ['room', 'date', 'name', 'cls', 'purpose', 'pw', 'repeatUntil'].forEach(function (k) {
    req[k] = String(req[k] == null ? '' : req[k]).trim().slice(0, 100);
  });
  // 시트 수식으로 해석되지 않게
  ['name', 'cls', 'purpose'].forEach(function (k) {
    if (/^[=+\-@]/.test(req[k])) req[k] = "'" + req[k];
  });
  req.slots = (req.slots || []).map(String);
  return req;
}

function hash_(pw) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, 'idam-room:' + pw);
  return bytes.map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
}

function isAdminPw_(pw) {
  var admin = getSetting_('관리자 비밀번호');
  return !!admin && pw === admin;
}

function newId_() {
  return Utilities.getUuid().slice(0, 8);
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error('사람이 몰려서 잠시 뒤에 다시 해 주세요.');
  try { return fn(); } finally { dropCache_(SHEET.BOOKINGS); lock.releaseLock(); }
}

/* ───────────── 캐시 (속도) ───────────── */
// 시트를 매번 읽지 않도록 내용을 잠깐(10분) 기억해 둡니다. 예약이 바뀌거나 시트를 고치면 바로 비웁니다.
var MEMO_ = {};
var CACHE_SEC_ = 600;

function table_(name, fresh) {
  if (!fresh && MEMO_[name]) return MEMO_[name];
  var cache = CacheService.getScriptCache(), key = 't:' + name;
  if (!fresh) {
    var hit = cache.get(key);
    if (hit) return (MEMO_[name] = JSON.parse(hit));
  }
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sh) return null;
  var v = sh.getDataRange().getDisplayValues();
  var text = JSON.stringify(v);
  if (text.length < 90000) cache.put(key, text, CACHE_SEC_); // 캐시 한 칸 한도(100KB) 안일 때만
  return (MEMO_[name] = v);
}

function dropCache_(name) {
  delete MEMO_[name];
  CacheService.getScriptCache().remove('t:' + name);
}

/** 시트를 직접 고치면 캐시를 비웁니다 (자동 실행되는 함수) */
function onEdit(e) {
  try { dropCache_(e.range.getSheet().getName()); } catch (err) { clearCache(); }
}

/** 시트 수정이 화면에 안 보이면 이 함수를 한 번 실행하세요 */
function clearCache() {
  [SHEET.SETTINGS, SHEET.ROOMS, SHEET.SLOTS, SHEET.FIXED, SHEET.BOOKINGS].forEach(dropCache_);
}
