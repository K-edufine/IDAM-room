/**
 * 이담초 특별실 예약 — 데이터 API (구글 시트 + Apps Script)
 * 화면은 GitHub Pages(정적 사이트)에 있고, 이 스크립트는 시트를 읽고 쓰는 일만 합니다.
 *
 * 처음 한 번: 함수 'setup' 을 선택하고 ▶ 실행 → 시트 탭이 자동으로 만들어집니다.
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
  apiCancel: function (id, pw, all) { return apiCancel(id, pw, all); }
};
var READ_ONLY_ = ['apiStart', 'apiInit', 'apiToday', 'apiWeek', 'apiWeeks'];

/** 읽기: ?fn=apiWeek&args=["AI교실","2026-12-14"] */
function doGet(e) {
  var p = (e && e.parameter) || {};
  if (!p.fn) return json_({ ok: true, res: '특별실 예약 API가 작동 중이에요.' });
  if (READ_ONLY_.indexOf(p.fn) < 0) return json_({ ok: false, err: '쓰기는 POST로 보내야 해요.' });
  return handle_(p.fn, p.args ? JSON.parse(p.args) : []);
}

/** 쓰기: 본문 {"fn":"apiBook","args":[{...}]} (Content-Type: text/plain) */
function doPost(e) {
  var body = {};
  try { body = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, err: '요청 형식이 이상해요.' }); }
  return handle_(body.fn, body.args || []);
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
  return {
    dates: dates,
    fixed: fixed,
    bookings: rows.map(publicBooking_),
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
  getRooms_().forEach(function (room) {
    var fixed = getFixed_(room);
    var cells = {};
    slots.forEach(function (s) {
      var recs = all.filter(function (b) { return b.room === room && b.slot === s.name; });
      var bk = recs.filter(function (b) { return b.type === '예약'; })[0];
      var fx = (fixed[s.name] || [])[di] || '';
      var yd = fx && recs.some(function (b) { return b.type === '양보'; });
      if (bk) cells[s.name] = { state: 'booked', who: (bk.cls ? bk.cls + ' ' : '') + bk.name, purpose: bk.purpose };
      else if (fx && !yd) cells[s.name] = { state: 'fixed', who: fx };
      else if (yd) cells[s.name] = { state: 'yield', who: fx };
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
    var dayIdx = dayIndex_(req.date);
    var validSlots = getSlots_().map(function (s) { return s.name; });
    var ok = [], skipped = [];

    dates.forEach(function (date) {
      req.slots.forEach(function (slot) {
        if (validSlots.indexOf(slot) < 0) throw new Error('없는 시간 칸이에요: ' + slot);
        var same = all.filter(function (b) {
          return b.room === req.room && b.date === date && b.slot === slot;
        });
        var reason = '';
        var booked = same.filter(function (b) { return b.type === '예약'; })[0];
        var fixedText = fixed[slot] && fixed[slot][dayIdx];
        var yielded = same.some(function (b) { return b.type === '양보'; });
        if (booked) reason = booked.name + ' 예약';
        else if (fixedText && !yielded) reason = fixedText + ' 고정';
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
    var dayIdx = dayIndex_(req.date);
    req.slots.forEach(function (slot) {
      if (!(fixed[slot] && fixed[slot][dayIdx])) throw new Error(slot + '은(는) 고정 시간이 아니에요.');
      var exists = all.some(function (b) {
        return b.room === req.room && b.date === req.date && b.slot === slot && b.type === '양보';
      });
      if (exists) throw new Error(slot + '은(는) 이미 양보되어 있어요.');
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
          return x.room === b.room && x.date === b.date && x.slot === b.slot && x.type === '예약';
        });
        if (taken) throw new Error('양보한 시간에 이미 다른 분이 예약했어요. 그분과 먼저 이야기해 주세요.');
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

/* ───────────── 처음 설치 ───────────── */

/** 처음 한 번 실행: 시트 탭과 기본값을 만듭니다. 이미 있는 탭은 건드리지 않아요. */
function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  ss.setSpreadsheetTimeZone(TZ);

  makeSheet_(SHEET.SETTINGS, [
    ['항목', '값', '설명'],
    ['학교 이름', '이담초', '화면 위에 나오는 이름'],
    ['관리자 비밀번호', 'admin1234', '이 비밀번호로 누구의 예약이든 취소할 수 있어요. 꼭 바꿔 주세요.'],
    ['안내 문구', '빈 칸을 누르면 예약돼요. 고정 시간을 안 쓰면 눌러서 양보해 주세요.', '화면 위에 작게 나오는 안내']
  ], [140, 220, 420]);

  makeSheet_(SHEET.ROOMS, [
    ['교실', '사용', '메모(위치 등, 현황판에 표시)'],
    ['AI교실', 'O', ''],
    ['발명공작실', 'O', '']
  ], [160, 60, 300]);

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
 * - 넣은 뒤에도 고정시간표 탭에서 언제든 고치거나 지울 수 있어요.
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
  '발명 동아리실': {} // 고정 시간 없음
};

function addRooms2026() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var rsh = sheet_(SHEET.ROOMS);
  var fsh = sheet_(SHEET.FIXED);

  // 1) 교실 탭: 없는 교실만 아래에 추가
  var haveRooms = rsh.getDataRange().getValues().slice(1).map(function (r) { return String(r[0]).trim(); });
  var newRooms = Object.keys(TIMETABLE_2026).filter(function (r) { return haveRooms.indexOf(r) < 0; });
  if (newRooms.length) {
    rsh.getRange(rsh.getLastRow() + 1, 1, newRooms.length, 3).setNumberFormat('@')
      .setValues(newRooms.map(function (r) { return [r, 'O', '']; }));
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
