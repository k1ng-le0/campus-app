/* 老农民校园通 · 前端逻辑
   纯原生 JS，无框架、无构建。数据来自同源的 bridge.py，
   bridge.py 再替浏览器去登录 newjw.cau.edu.cn。 */

'use strict';

const APP_VERSION = '1.0.3';
const KEY = {
  token: 'cau.token',
  data: 'cau.data',
  settings: 'cau.settings',
  notice: 'cau.notice',
  user: 'cau.lastUser',
  timetables: 'cau.timetables',
};

const DAY_CN = ['一', '二', '三', '四', '五', '六', '日'];

/* App 内更新检查。
   版本源是仓库 main 分支的 version.json（build_apk.py 打包时自动写），
   实际的取回逻辑在 localapi.js 的 /api/update（走原生 HTTP，免 CORS）。
   下载走 GitHub Releases 固定链接 —— 附件名必须纯 ASCII，
   中文文件名会被 GitHub 改名，链接就对不上了。 */
const RELEASE_PAGE = 'https://github.com/k1ng-le0/campus-app/releases/latest';
const apkUrl = (v) =>
  'https://github.com/k1ng-le0/campus-app/releases/download/v' + v + '/caucampus-v' + v + '.apk';
const IN_APP = !!(window.Android && typeof window.Android.req2 === 'function');
const DEFAULT_TIMES = [
  ['08:00', '09:50'],
  ['10:10', '12:00'],
  ['14:00', '15:50'],
  ['16:10', '18:00'],
  ['19:00', '20:50'],
  ['21:00', '22:30'],
];

const TABS = ['schedule', 'study', 'notice', 'me'];
const SUBPAGES = ['calendar', 'settings', 'times'];
const SUB_PARENT = { calendar: 'schedule', settings: 'me', times: 'me' };

const $ = (id) => document.getElementById(id);
const pad2 = (n) => (n < 10 ? '0' + n : '' + n);

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
function escAttr(s) { return esc(s).replace(/'/g, '&#39;'); }

const store = {
  get(k, d) {
    try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); }
    catch (e) { return d; }
  },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
  del(k) { try { localStorage.removeItem(k); } catch (e) {} },
};

let TOKEN = (() => {
  const q = new URLSearchParams(location.search).get('k');
  if (q) {
    store.set(KEY.token, q);
    // 别让口令留在地址栏里（截图/投屏会漏）
    try { history.replaceState({}, '', location.pathname + location.hash); } catch (e) {}
    return q;
  }
  return store.get(KEY.token, '') || '';
})();

// ------------------------------------------------------------------ 状态

let DATA = store.get(KEY.data, null);
let CFG = Object.assign({
  startDate: '',
  semesterId: '',
  totalWeeks: 0,
  view: 'week',
  week: 0,
  times: null,
  hidden: [],
  studyView: 'exam',
  examSem: '',
  gradeTerm: '全部',
  viewSem: '',      // 课表页正在查看的学期；空/当前学期 id = 跟随教务当前学期
  semCal: {},       // 非当前学期手动校正的开学日期与总周数 { [学期id]: { startDate, totalWeeks } }
}, store.get(KEY.settings, {}));
if (!CFG.semCal || typeof CFG.semCal !== 'object' || Array.isArray(CFG.semCal)) CFG.semCal = {};

let BOUND = null;      // null=还没问过 / true / false
let CRED = null;       // none / ok / broken
let SEMS = (DATA && DATA.semesters) ? DATA.semesters : [];
let EXAM_CACHE = {};
let TT_CACHE = store.get(KEY.timetables, {}) || {};   // 查看过的其它学期课表，离线也能再看
if (!TT_CACHE || typeof TT_CACHE !== 'object' || Array.isArray(TT_CACHE)) TT_CACHE = {};
let TT_LOADING = {};   // 正在从教务读取的学期 id
let TT_ERROR = {};     // 读取失败的原因 { 学期id: 文案 }
let NOTICE = store.get(KEY.notice, null);
let NOTICE_ALL = false;   // false = 隐藏招聘/招租/招标（默认）；true = 显示全部
let noticeLoading = false;
let CUR_PAGE = 'schedule';
let CUR_DAY = null;
let COURSE_INDEX = [];
let COURSE_SEL = null;
let syncing = false;
let SETTINGS_BACK = 'me';   // 从「我的」进学期设置回「我的」；从周次面板进回「课表」

// ------------------------------------------------------------------ 时间

const ymd = (d) => d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
const mdDot = (d) => (d.getMonth() + 1) + '.' + pad2(d.getDate());
const parseYmd = (s) => {
  const p = String(s || '').split('-').map(Number);
  return (p.length === 3 && p[0]) ? new Date(p[0], p[1] - 1, p[2]) : null;
};
const addDays = (d, n) => {
  const x = new Date(d.getTime());
  x.setDate(x.getDate() + n);
  return x;
};
const today0 = () => {
  const t = new Date();
  return new Date(t.getFullYear(), t.getMonth(), t.getDate());
};
const mondayOf = (d) => {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  return addDays(x, -((x.getDay() + 6) % 7));
};
const mondayAfter = (d) => {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const back = (x.getDay() + 6) % 7;
  return addDays(x, back === 0 ? 0 : 7 - back);
};
const fmtAgo = (ts) => {
  if (!ts) return '';
  const d = Math.floor(Date.now() / 1000) - Number(ts);
  if (d < 60) return '刚刚';
  if (d < 3600) return Math.floor(d / 60) + ' 分钟前';
  if (d < 86400) return Math.floor(d / 3600) + ' 小时前';
  return Math.floor(d / 86400) + ' 天前';
};

function toast(msg, ms) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.hidden = true; }, ms || 2400);
}

// ------------------------------------------------------------------ 网络

async function api(path, body) {
  const headers = { 'X-Token': TOKEN };
  const opt = { method: body ? 'POST' : 'GET', headers };
  if (body) {
    headers['Content-Type'] = 'application/json';
    opt.body = JSON.stringify(body);
  }
  let r;
  try {
    r = await fetch(path, opt);
  } catch (e) {
    throw new Error('连不上本地服务，确认 bridge.py 还在运行');
  }
  if (r.status === 403) throw new Error('访问凭证不对，重新打开电脑启动窗口里那个带 ?k= 的地址');
  let j;
  try { j = await r.json(); }
  catch (e) { throw new Error('本地服务返回的不是 JSON'); }
  return j;
}

// ------------------------------------------------------------------ 学期 / 周次

/* 农专教务的学期写法：2026-2027学年秋季 / 春季 / 夏季。
   未收录校历时估算：秋季 9/1、春季 2/20、夏季 7/1 之后最近的周一。
   这个值只是「没有校历时」的估算，用户可以在「我的 → 学期设置」里改。 */
function semesterBase(semester) {
  const s = String(semester || '').replace(/\s+/g, '').replace(/[—–－]/g, '-');
  const m = /(\d{4})-(\d{4})\s*学年\s*(秋季|春季|夏季)/.exec(s);
  if (m) {
    const y1 = Number(m[1]);
    const y2 = Number(m[2]);
    if (m[3] === '秋季') return new Date(y1, 8, 1);
    if (m[3] === '春季') return new Date(y2, 1, 20);
    return new Date(y2, 6, 1);
  }
  // 兼容「2026-2027学年第1学期」这种写法
  const m2 = /(\d{4})-(\d{4})\s*学年\s*第?\s*([12一二])\s*学期/.exec(s);
  if (m2) {
    const y1 = Number(m2[1]);
    const y2 = Number(m2[2]);
    const term = m2[3] === '一' ? 1 : m2[3] === '二' ? 2 : Number(m2[3]);
    return term === 1 ? new Date(y1, 8, 1) : new Date(y2, 1, 20);
  }
  return null;
}

// 中国农业大学 2026–2027 学年校历。键为 semesterBase 返回的学期基准日。
const CALENDAR = {
  '2026-09-01': '2026-09-14',
  '2027-02-20': '2027-03-01',
};

function calendarStart(semester) {
  const base = semesterBase(semester);
  if (base) return CALENDAR[ymd(base)] || '';
  // 未绑定或学期名称无法识别时，按本机日期匹配教学周。
  const today = today0();
  return Object.values(CALENDAR).find(s =>
    today >= parseYmd(s) && today < addDays(parseYmd(s), 18 * 7)) || '';
}

function defaultStart(semester) {
  const date = calendarStart(semester);
  if (date) return parseYmd(date);
  const base = semesterBase(semester);
  if (!base) return mondayOf(today0());
  return mondayAfter(base);
}

function startDate() {
  const c = parseYmd(CFG.startDate);
  if (c) return c;
  return defaultStart(DATA && DATA.semester);
}

function totalWeeks() {
  let n = Number(CFG.totalWeeks) || 18;
  if (n < 1) n = 18;
  if (n > 30) n = 30;
  return n;
}

function weekOf(date) {
  const start = mondayOf(startDate());
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const n = Math.floor((d - start) / (7 * 86400000)) + 1;
  if (n < 1) return 1;
  if (n > totalWeeks()) return totalWeeks();
  return n;
}

function currentWeek() {
  return weekOf(today0());
}

function weekRange(w) {
  const mon = addDays(mondayOf(startDate()), (w - 1) * 7);
  return { mon, sun: addDays(mon, 6) };
}

function currentSemId() {
  return (DATA && (DATA.semesterId || DATA.semester)) || '';
}

function semByValue(sid) {
  return (Array.isArray(SEMS) ? SEMS : []).find((s) => s && s.value === sid) || null;
}

// 课表页正在查看的学期：默认跟随教务当前学期；手动选过其它学期且仍可用时才用它。
function viewedSemId() {
  if (!DATA) return '';
  const cur = currentSemId();
  const v = String(CFG.viewSem || '');
  if (!v || v === cur) return cur || v;
  if (semByValue(v) || TT_CACHE[v]) return v;
  return cur;
}

function viewingCurrent() {
  return viewedSemId() === currentSemId();
}

function viewSemester() {
  const sid = viewedSemId();
  if (DATA && sid === currentSemId()) {
    return { value: sid, label: DATA.semester || sid, current: true };
  }
  const hit = semByValue(sid);
  if (hit) return { value: hit.value, label: hit.label || hit.value, current: false };
  const c = TT_CACHE[sid];
  return {
    value: sid,
    label: (c && c.semester) || sid,
    current: sid === currentSemId(),
  };
}

// 课表页当前要画的课表：当前学期直接用同步下来的 DATA，其它学期用本机缓存。
function scheduleData() {
  if (!DATA) return null;
  if (viewingCurrent()) return DATA;
  return TT_CACHE[viewedSemId()] || null;
}

function semOverride(sid) {
  const o = CFG.semCal && CFG.semCal[sid];
  return (o && typeof o === 'object') ? o : null;
}

/* 课表页视图相关的日期/周数：当前学期沿用 CFG 里的手动设置；
   其它学期用各自校历的默认值，必要时在「学期设置」里单独校正。 */
function viewStartDate() {
  if (viewingCurrent()) return startDate();
  const o = semOverride(viewedSemId());
  const c = o && parseYmd(o.startDate);
  if (c) return c;
  return defaultStart(viewSemester().label);
}

function viewTotalWeeks() {
  let n;
  if (viewingCurrent()) {
    n = totalWeeks();
  } else {
    const o = semOverride(viewedSemId());
    const d = scheduleData();
    n = Number(o && o.totalWeeks) || Math.max(18, Number(d && d.totalWeeks) || 0);
  }
  if (n < 1) n = 18;
  if (n > 30) n = 30;
  return n;
}

function viewWeekOf(date) {
  const start = mondayOf(viewStartDate());
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const n = Math.floor((d - start) / (7 * 86400000)) + 1;
  if (n < 1) return 1;
  if (n > viewTotalWeeks()) return viewTotalWeeks();
  return n;
}

function viewCurrentWeek() {
  return viewWeekOf(today0());
}

function viewWeekRange(w) {
  const mon = addDays(mondayOf(viewStartDate()), (w - 1) * 7);
  return { mon, sun: addDays(mon, 6) };
}

function semesterLabel() {
  if (!DATA || !DATA.semester) return '未绑定';
  const s = viewSemester();
  return (s.label || DATA.semester) + (s.value ? ' · ' + viewTotalWeeks() + ' 周' : '');
}

// 把某学期的课表存一份到本机，切换学期和离线查看都用得上。
function cacheTimetable(sid, src) {
  if (!sid || !src || !Array.isArray(src.courses)) return;
  TT_CACHE[sid] = {
    semester: src.semester || sid,
    semesterId: src.semesterId || sid,
    unitCount: src.unitCount,
    times: src.times,
    totalWeeks: src.totalWeeks,
    courses: src.courses,
    fetchedAt: Number(src.fetchedAt || src.syncedAt) || Math.floor(Date.now() / 1000),
  };
  store.set(KEY.timetables, TT_CACHE);
}

// ------------------------------------------------------------------ 课程工具

function normTimes(t) {
  if (!Array.isArray(t) || t.length < 1) return DEFAULT_TIMES;
  return t.map((x) => (Array.isArray(x) && x.length >= 2) ? [x[0], x[1]] : ['', '']);
}
function times() {
  return normTimes(CFG.times || (DATA && DATA.times) || DEFAULT_TIMES);
}
function unitCount() {
  const n = (DATA && Number(DATA.unitCount)) || times().length || 6;
  return Math.max(1, Math.min(10, n));
}
function viewTimes() {
  const d = scheduleData();
  return normTimes(CFG.times || (d && d.times) || (DATA && DATA.times) || DEFAULT_TIMES);
}
function viewUnitCount() {
  const d = scheduleData();
  const n = (d && Number(d.unitCount)) || (DATA && Number(DATA.unitCount)) || viewTimes().length || 6;
  return Math.max(1, Math.min(10, n));
}
function courseKey(c) {
  return [c.name, c.code, c.teacher, c.room].join('|');
}
function isHidden(c) {
  const key = c.code || c.name;
  return (CFG.hidden || []).includes(key);
}
// 自定义课程：只存本机设置（CFG.custom），同步教务不会覆盖，解除绑定也不清。
function customCourses() {
  return Array.isArray(CFG.custom) ? CFG.custom : [];
}
function visibleCourses() {
  return ((DATA && DATA.courses) || [])
    .filter((c) => !isHidden(c))
    .concat(customCourses());
}
// 课表页展示用：非当前学期只读展示教务课表，隐藏/自定义课程只属于当前学期。
function viewCourses() {
  if (viewingCurrent()) return visibleCourses();
  const d = scheduleData();
  return (d && Array.isArray(d.courses)) ? d.courses.slice() : [];
}
function coursesAt(day, period, week) {
  return viewCourses().filter((c) =>
    (c.weeks || []).includes(week) &&
    (c.slots || []).some((s) => s.day === day && s.period === period));
}
function displayName(c) {
  return String(c.name || '').replace(/^\([^)]+\)/, '');
}
function courseColor(c) {
  let h = 0;
  const s = String(c.name || '') + String(c.code || '');
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return 'c' + (h % 8);
}
function compressWeeks(weeks) {
  const arr = (weeks || []).slice().sort((a, b) => a - b);
  if (!arr.length) return '';
  const out = [];
  let a = arr[0], b = arr[0];
  for (let i = 1; i < arr.length; i++) {
    if (arr[i] === b + 1) { b = arr[i]; continue; }
    out.push(a === b ? String(a) : a + '-' + b);
    a = b = arr[i];
  }
  out.push(a === b ? String(a) : a + '-' + b);
  return out.join(',') + ' 周';
}
function slotsText(c) {
  return (c.slots || []).map((s) => '周' + DAY_CN[s.day] + ' 第' + (s.period + 1) + '大节').join('；');
}
function teacherFirst(c) {
  return String(c.teacher || '').split(',')[0].replace(/\*$/, '');
}

// ------------------------------------------------------------------ 今日概览

// 未夹取的学期周数。weekOf() 是给「翻周浏览」用的，会硬夹在 1..totalWeeks，
// 概览要判断「现在到底在不在学期里」，必须用真实周数：假期里它 <1 或 >totalWeeks。
function rawWeekOf(date) {
  const start = mondayOf(startDate());
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  return Math.floor((d - start) / (7 * 86400000)) + 1;
}

function toMin(hm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hm || ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

// 把「今天」的课展开成 [{period,start,end,course}]（分钟制，按开始时间排）。
// 🔴 纯计算、不碰 DOM：todayState 依赖它，jsdom 测试直接调。
function todayLessons(now, week) {
  const day = (now.getDay() + 6) % 7;   // slots.day 里 0 = 周一
  const tms = times();
  const out = [];
  visibleCourses().forEach((c) => {
    if (!(c.weeks || []).includes(week)) return;
    (c.slots || []).forEach((s) => {
      if (s.day !== day) return;
      const t = tms[s.period];
      const a = t ? toMin(t[0]) : null;
      const b = t ? toMin(t[1]) : null;
      if (a == null || b == null || b <= a) return;
      out.push({ period: s.period, start: a, end: b, course: c });
    });
  });
  out.sort((x, y) => x.start - y.start);
  return out;
}

// 今日概览状态。纯函数：jsdom 里 mock DATA/CFG 后直接调，逐场景断言。
// mode: now=正在上 / next=今天还有课 / done=今天的课上完了 / free=今天没课 /
//       before=学期未开始 / after=学期已结束
function todayState(now) {
  if (!DATA || !Array.isArray(DATA.courses) || !DATA.courses.length) return null;
  const week = rawWeekOf(now);
  const wk = totalWeeks();
  const st = { week: week, mode: '', lesson: null, minutes: 0, exam: null, next: null };

  // 考试倒计时：和「学业-考试」同一份来源，取当前学期最近一场未开始的
  const ex = EXAM_CACHE[DATA.semesterId] || DATA.exams || null;
  const items = (ex && ex.exams) || [];
  const t0 = today0();
  st.exam = items.filter((e) => e.date && parseYmd(e.date) >= t0)[0] || null;

  if (week < 1) { st.mode = 'before'; return st; }
  if (week > wk) { st.mode = 'after'; return st; }

  const min = now.getHours() * 60 + now.getMinutes();
  const lessons = todayLessons(now, week);
  const cur = lessons.find((l) => min >= l.start && min < l.end);
  if (cur) {
    st.mode = 'now';
    st.lesson = cur;
    st.minutes = cur.end - min;
    return st;
  }
  const next = lessons.find((l) => l.start > min);
  if (next) {
    st.mode = 'next';
    st.lesson = next;
    st.minutes = next.start - min;
    return st;
  }
  // 课上完 / 今天没课：往后找 7 天里最近一节，让周末的人知道周几有课
  st.mode = lessons.length ? 'done' : 'free';
  for (let i = 1; i <= 7; i++) {
    const d = addDays(new Date(now.getFullYear(), now.getMonth(), now.getDate()), i);
    const w2 = rawWeekOf(d);
    if (w2 < 1 || w2 > wk) break;      // 走出学期就停
    const day2 = (d.getDay() + 6) % 7;
    const has = visibleCourses().some((c) => (c.weeks || []).includes(w2) &&
      (c.slots || []).some((s) => s.day === day2));
    if (has) { st.next = { in: i, day: day2 }; break; }
  }
  return st;
}

function renderTodayBar() {
  const bar = $('todayBar');
  if (!bar) return;
  // 今日概览只对「当前学期」有意义；翻看往期/未来学期时先收起来。
  if (!viewingCurrent()) { bar.hidden = true; return; }
  const st = todayState(new Date());
  if (!st) { bar.hidden = true; return; }
  bar.hidden = false;
  const l = st.lesson;
  const tms = times();
  let main = '', badge = '', sub = '', now = false;
  const nextTxt = () => st.next
    ? '下节课 周' + DAY_CN[st.next.day] + (st.next.in === 1 ? '（明天）' : '（' + st.next.in + ' 天后）')
    : '这学期没课了';

  if (st.mode === 'now') {
    now = true;
    main = '正在上 · ' + esc(displayName(l.course));
    badge = '还剩 ' + st.minutes + ' 分钟';
    sub = (tms[l.period] ? tms[l.period][1] : '') + ' 下课' +
      (l.course.room ? ' · ' + esc(l.course.room) : '');
  } else if (st.mode === 'next') {
    main = '下节课 · ' + esc(displayName(l.course));
    badge = st.minutes >= 60
      ? '还有 ' + Math.floor(st.minutes / 60) + ' 小时' + (st.minutes % 60 ? ' ' + (st.minutes % 60) + ' 分' : '')
      : '还有 ' + st.minutes + ' 分钟';
    sub = (tms[l.period] ? tms[l.period][0] : '') + ' 上课' +
      (l.course.room ? ' · ' + esc(l.course.room) : '') +
      ' · 第 ' + (l.period + 1) + ' 大节';
  } else if (st.mode === 'done') {
    main = '今天的课已结束';
    sub = nextTxt();
  } else if (st.mode === 'free') {
    main = '今天没课';
    sub = st.next ? nextTxt() : '近期没有排课';
  } else if (st.mode === 'before') {
    main = '学期还没开始';
    sub = '第 1 周从 ' + ymd(weekRange(1).mon) + ' 开始，课表已就绪';
  } else if (st.mode === 'after') {
    main = '本学期课程已结束';
    sub = '新学期课表发布后，到「我的」里同步一次';
  }

  let html = '<div class="tb-top"><span class="tb-main">' + main + '</span>' +
    (badge ? '<span class="tb-badge">' + badge + '</span>' : '') + '</div>' +
    (sub ? '<div class="tb-sub">' + sub + '</div>' : '');
  if (st.exam) {
    const d = Math.round((parseYmd(st.exam.date) - today0()) / 86400000);
    const when = d === 0 ? '今天 ' + (st.exam.begin || '') : d === 1 ? '明天' : '还有 ' + d + ' 天';
    html += '<div class="tb-exam">距 <b>' + esc(st.exam.name) + '</b> 考试 ' + when +
      (st.exam.date ? '<span class="nums"> · ' + esc(st.exam.date) + '</span>' : '') + '</div>';
  }
  bar.classList.toggle('now', now);
  bar.innerHTML = html;
}

// ------------------------------------------------------------------ 页面切换

function showPage(name) {
  TABS.concat(SUBPAGES).forEach((t) => {
    const el = $('page-' + t);
    if (el) el.hidden = (t !== name);
  });
  CUR_PAGE = name;
  const hl = SUB_PARENT[name] || name;
  document.querySelectorAll('.tab').forEach((b) =>
    b.classList.toggle('active', b.dataset.tab === hl));
}

function switchTab(name) {
  showPage(name);
  if (name === 'schedule') { renderSchedule(); window.scrollTo(0, 0); }
  if (name === 'study') { renderStudy(); window.scrollTo(0, 0); }
  if (name === 'notice') {
    renderNotice();
    // 进公告页顺手同步一次门户通知（原生会节流，不会每次都打学校服务器）
    syncPortalNotices();
    window.scrollTo(0, 0);
  }
  if (name === 'me') { renderMe(); window.scrollTo(0, 0); }
}

function openSub(name) {
  showPage(name);
  if (name === 'calendar') renderCalendar();
  if (name === 'settings') renderSettings();
  if (name === 'times') renderTimes();
  window.scrollTo(0, 0);
}

// ------------------------------------------------------------------ 课表

function semLabelOf(sid) {
  const hit = semByValue(sid);
  if (hit) return hit.label || hit.value;
  if (DATA && sid === currentSemId()) return DATA.semester || sid;
  const c = TT_CACHE[sid];
  return (c && c.semester) || sid;
}

function semOptions() {
  const cur = currentSemId();
  const seen = {};
  const list = [];
  (Array.isArray(SEMS) ? SEMS : []).forEach((s) => {
    if (!s || !s.value || seen[s.value]) return;
    seen[s.value] = true;
    list.push({ value: s.value, label: s.label || s.value });
  });
  if (DATA && cur && !seen[cur]) {
    seen[cur] = true;
    list.unshift({ value: cur, label: DATA.semester || cur });
  }
  const v = viewedSemId();
  if (v && !seen[v]) {
    seen[v] = true;
    list.push({ value: v, label: semLabelOf(v) });
  }
  return list;
}

function renderSemesterPicker() {
  const bar = $('semesterBar');
  if (!bar) return;
  const list = semOptions();
  if (!list.length) { bar.hidden = true; return; }
  bar.hidden = false;
  const cur = currentSemId();
  const v = viewedSemId();
  const sel = $('semesterSelect');
  if (!sel) return;
  const sig = list.map((s) => s.value + '\u0001' + s.label).join('\u0002') + '\u0003' + cur;
  if (sel.dataset.sig !== sig) {
    sel.innerHTML = list.map((s) =>
      '<option value="' + escAttr(s.value) + '">' +
      esc(s.label + (s.value === cur ? '（当前学期）' : '')) + '</option>').join('');
    sel.dataset.sig = sig;
  }
  if (sel.value !== v) sel.value = v;
  const back = $('backCurrentSem');
  if (back) back.hidden = viewingCurrent();
  const note = $('semesterNote');
  if (note) {
    if (viewingCurrent()) {
      note.hidden = true;
    } else if (TT_LOADING[v]) {
      note.hidden = false;
      note.textContent = '正在读取「' + viewSemester().label + '」的课表…';
    } else {
      note.hidden = false;
      note.textContent = '正在查看 ' + (viewSemester().label || '非当前学期') +
        ' · ' + viewTotalWeeks() + ' 周 · 仅查看教务课表';
    }
  }
}

async function loadTimetable(sid, opts) {
  opts = opts || {};
  if (!sid || TT_LOADING[sid]) return;
  TT_LOADING[sid] = true;
  delete TT_ERROR[sid];
  if (opts.manual) $('btnRefreshSchedule').classList.add('busy');
  if (viewedSemId() === sid) renderSchedule();
  let failed = '';
  try {
    let url = '/api/timetable?semester=' + encodeURIComponent(sid);
    const label = semLabelOf(sid);
    if (label) url += '&name=' + encodeURIComponent(label);
    const r = await api(url);
    if (r && r.ok && Array.isArray(r.courses)) {
      cacheTimetable(sid, {
        semester: r.semester || label,
        semesterId: r.semesterId || sid,
        unitCount: r.unitCount,
        times: r.times,
        totalWeeks: r.totalWeeks,
        courses: r.courses,
      });
      if (Array.isArray(r.semesters) && r.semesters.length) {
        const cur = currentSemId();
        SEMS = r.semesters.map((s) => ({
          value: s.value, label: s.label, current: s.value === cur,
        }));
        if (cur && !SEMS.some((s) => s.value === cur)) {
          SEMS.unshift({ value: cur, label: (DATA && DATA.semester) || cur, current: true });
        }
      }
    } else {
      failed = (r && r.error) || '取课表失败';
      if (r && r.needBind) BOUND = false;
    }
  } catch (e) {
    failed = (e && e.message) || String(e);
  }
  delete TT_LOADING[sid];
  if (failed) TT_ERROR[sid] = failed;
  if (opts.manual) $('btnRefreshSchedule').classList.remove('busy');
  if (viewedSemId() === sid) renderSchedule();
  if (opts.manual) {
    if (failed) toast('刷新失败：' + failed, 3600);
    else toast('已更新这个学期的课表');
  }
}

function selectSemester(sid) {
  if (!sid || sid === viewedSemId()) return;
  CFG.viewSem = sid;
  if (sid === currentSemId()) {
    CFG.week = currentWeek();
    CUR_DAY = today0();
  } else {
    CFG.week = 1;
    CUR_DAY = viewWeekRange(1).mon;
  }
  saveCfg();
  renderSchedule();
  try { window.scrollTo(0, 0); } catch (e) {}
  if (sid !== currentSemId() && !TT_CACHE[sid] && !TT_LOADING[sid] && BOUND !== false) {
    loadTimetable(sid);
  }
}

// 正在看其它学期、但本机还没有它的课表时，补读一次（启动/同步后用）。
function ensureViewLoaded() {
  if (!DATA || viewingCurrent()) return;
  const sid = viewedSemId();
  if (sid && !TT_CACHE[sid] && !TT_LOADING[sid] && !TT_ERROR[sid]) loadTimetable(sid);
}

function renderSchedule() {
  renderSemesterPicker();
  $('semesterLabel').textContent = semesterLabel();
  renderTodayBar();
  const curView = viewingCurrent();
  const sdata = scheduleData();
  const sid = viewedSemId();
  const loading = !!TT_LOADING[sid];
  const loadErr = TT_ERROR[sid] || '';
  // 当前学期：有教务数据、或者有自定义课程，都算「有课表」
  const hasData = curView
    ? (!!(DATA && Array.isArray(DATA.courses)) || customCourses().length > 0)
    : !!sdata;
  const hasCourses = hasData && viewCourses().length > 0;
  $('weekbar').hidden = !hasData;
  $('scheduleWrap').hidden = !hasCourses;
  $('scheduleEmpty').hidden = hasCourses;

  const stale = $('staleBar');
  const nowSec = Date.now() / 1000;
  if (curView) {
    // 🔴 DATA 可能为 null（只加了自定义课、还没绑教务），要先判空
    if (hasData && DATA && DATA.syncedAt && (nowSec - DATA.syncedAt) > 12 * 3600) {
      stale.hidden = false;
      stale.textContent = '显示的是 ' + fmtAgo(DATA.syncedAt) + '同步的数据，连上教务系统后点刷新';
    } else {
      stale.hidden = true;
    }
  } else if (sdata && sdata.fetchedAt && (nowSec - sdata.fetchedAt) > 12 * 3600) {
    stale.hidden = false;
    stale.textContent = '显示的是 ' + fmtAgo(sdata.fetchedAt) + '缓存的课表，点右上角刷新可更新';
  } else {
    stale.hidden = true;
  }

  if (!hasCourses) {
    const title = $('scheduleEmptyTitle');
    const text = $('scheduleEmptyText');
    const btn = $('goBind1');
    let btnText = '', act = '', showBtn = true;
    if (!curView && !sdata && BOUND === false) {
      title.textContent = '还没有绑定教务账号';
      text.textContent = '绑定后会自动同步课表、考试和成绩。';
      btnText = '去绑定'; act = 'bind';
    } else if (!curView && !sdata && loading) {
      title.textContent = '正在读取课表…';
      text.textContent = '正在从教务系统获取「' + (viewSemester().label || '这个学期') + '」的课表。';
      showBtn = false;
    } else if (!curView && !sdata && loadErr) {
      title.textContent = '这个学期的课表没取到';
      text.textContent = loadErr;
      btnText = '重试'; act = 'retrySem';
    } else if (!curView && !sdata && BOUND === null) {
      title.textContent = '正在检查账号…';
      text.textContent = '马上就好。';
      showBtn = false;
    } else if (!curView && !sdata) {
      title.textContent = '正在读取课表…';
      text.textContent = '正在准备获取「' + (viewSemester().label || '这个学期') + '」的课表。';
      showBtn = false;
    } else if (BOUND === null) {
      title.textContent = '正在检查账号…';
      text.textContent = '马上就好。';
      showBtn = false;
    } else if (!BOUND) {
      title.textContent = '还没有绑定教务账号';
      text.textContent = '绑定后会自动同步课表、考试和成绩。';
      btnText = '去绑定'; act = 'bind';
    } else if (hasData) {
      title.textContent = curView ? '这学期没有课表' : '这个学期没有课表';
      text.textContent = curView
        ? '教务系统里这个学期没有排课。'
        : '教务系统里这个学期没有排课，或者课表还没发布。';
      btnText = curView ? '刷新数据' : '重新加载';
      act = curView ? 'sync' : 'reloadSem';
    } else {
      title.textContent = '还没有课表数据';
      text.textContent = '账号已绑定，点下面的按钮取一次课表。';
      btnText = '去同步'; act = 'sync';
    }
    btn.hidden = !showBtn;
    if (showBtn) {
      btn.textContent = btnText;
      btn.dataset.act = act;
    }
    return;
  }

  if (!CFG.week || CFG.week < 1 || CFG.week > viewTotalWeeks()) {
    CFG.week = curView ? currentWeek() : 1;
    saveCfg();
  }
  const w = CFG.week;
  const r = viewWeekRange(w);
  $('weekNum').textContent = '第 ' + w + ' 周';
  $('weekRange').textContent = mdDot(r.mon) + ' – ' + mdDot(r.sun);
  $('todayBtn').hidden = !curView;
  if (curView) {
    const todayW = currentWeek();
    $('todayBtn').textContent = (w === todayW) ? '本周' : '今天';
  }

  if (CFG.view === 'day') {
    $('weekView').hidden = true;
    $('dayView').hidden = false;
    renderDayView();
  } else {
    $('weekView').hidden = false;
    $('dayView').hidden = true;
    renderWeekHead(r.mon);
    renderWeekGrid(r.mon);
  }
}

function renderWeekHead(mon) {
  let html = '<div></div>';
  for (let i = 0; i < 7; i++) {
    const d = addDays(mon, i);
    const isToday = ymd(d) === ymd(today0());
    html += '<button class="day-head' + (isToday ? ' today' : '') + '" data-date="' + ymd(d) + '">' +
      '<div class="dn">周' + DAY_CN[i] + '</div>' +
      '<div class="dd">' + mdDot(d) + '</div>' +
      '</button>';
  }
  $('weekHead').innerHTML = html;
}

function sameCourseAt(c, day, period, week) {
  if (period < 0 || period >= viewUnitCount()) return false;
  return coursesAt(day, period, week).some((x) => courseKey(x) === courseKey(c));
}

function renderWeekGrid(mon) {
  const w = CFG.week;
  const n = viewUnitCount();
  const ts = viewTimes();
  const todayStr = viewingCurrent() ? ymd(today0()) : '';
  COURSE_INDEX = [];
  let html = '';
  for (let p = 0; p < n; p++) {
    const t = ts[p] || ['', ''];
    html += '<div class="gutter"><b>第' + (p + 1) + '节</b>' +
      esc(t[0]) + '<br>' + esc(t[1]) + '</div>';
    for (let d = 0; d < 7; d++) {
      const date = addDays(mon, d);
      const todayCls = ymd(date) === todayStr ? ' today-col' : '';
      const list = coursesAt(d, p, w);
      html += '<div class="slot' + todayCls + '">';
      if (list.length) {
        list.forEach((c) => {
          const idx = COURSE_INDEX.push(c) - 1;
          const top = sameCourseAt(c, d, p - 1, w);
          const bottom = sameCourseAt(c, d, p + 1, w);
          const cls = 'course-block ' + courseColor(c) +
            (top ? ' cont-top' : '') + (bottom ? ' cont-bottom' : '') +
            (list.length > 1 ? ' multi' : '');
          html += '<button class="' + cls + '" data-ci="' + idx + '">' +
            '<span class="cn">' + esc(displayName(c)) + '</span>' +
            (c.room ? '<span class="cr">' + esc(c.room) + '</span>' : '') +
            (list.length > 1 ? '<span class="more">+' + (list.length - 1) + '</span>' : '') +
            '</button>';
        });
      }
      html += '</div>';
    }
  }
  $('weekGrid').innerHTML = html;
}

function renderDayView() {
  const mon = mondayOf(addDays(mondayOf(viewStartDate()), (CFG.week - 1) * 7));
  let cur = CUR_DAY || today0();
  if (ymd(cur) < ymd(mon) || ymd(cur) > ymd(addDays(mon, 6))) cur = mon;
  const dayIdx = Math.max(0, Math.min(6,
    Math.round((new Date(cur.getFullYear(), cur.getMonth(), cur.getDate()) - mon) / 86400000)));
  const date = addDays(mon, dayIdx);
  const w = CFG.week;
  const ts = viewTimes();
  const n = viewUnitCount();

  let html = '<div class="day-hero"><b>' + (date.getMonth() + 1) + '月' + date.getDate() + '日</b>' +
    '<span>周' + DAY_CN[dayIdx] + ' · 第 ' + w + ' 周</span></div>' +
    '<div class="day-list">';
  for (let p = 0; p < n; p++) {
    const t = ts[p] || ['', ''];
    const list = coursesAt(dayIdx, p, w);
    html += '<div class="day-row">' +
      '<div class="day-time"><b>' + (p + 1) + '</b>' + esc(t[0]) + '<br>' + esc(t[1]) + '</div>' +
      '<div class="day-cell' + (list.length ? '' : ' empty') + '">';
    if (!list.length) {
      html += '';
    } else {
      list.forEach((c) => {
        const idx = COURSE_INDEX.push(c) - 1;
        html += '<button class="day-course ' + courseColor(c) + '" data-ci="' + idx + '">' +
          '<div class="n">' + esc(displayName(c)) + '</div>' +
          '<div class="m">' + [c.room, teacherFirst(c)].filter(Boolean).map(esc).join(' · ') + '</div>' +
          '</button>';
      });
    }
    html += '</div></div>';
  }
  html += '</div>';
  $('dayView').innerHTML = html;
}

function openCourse(c) {
  if (!c) return;
  COURSE_SEL = c;
  let btns;
  if (c.custom) {
    btns =
      '<button class="btn block" id="btnEditCustom" style="margin-top:14px">编辑这门课</button>' +
      '<button class="btn danger block" id="btnDelCustom" style="margin-top:8px">删除这门课</button>' +
      '<p class="hint tiny">自定义课程只保存在本机，和教务同步无关；改完点保存立刻生效。</p>';
  } else if (!viewingCurrent()) {
    btns =
      '<p class="hint tiny" style="margin-top:12px">正在查看非当前学期的课表，仅供查看。' +
      '隐藏课程请切回当前学期。</p>';
  } else {
    const hidden = isHidden(c);
    btns =
      '<button class="btn ' + (hidden ? '' : 'danger') + ' block" id="btnHideCourse">' +
        (hidden ? '恢复这门课' : '隐藏这门课') +
      '</button>' +
      '<p class="hint tiny">隐藏的是整门课（按课程代码），这个学期所有时段一起消失。恢复在「我的」页。</p>';
  }
  $('courseTitle').textContent = displayName(c);
  $('courseBody').innerHTML =
    '<div class="course-detail">' +
      '<div class="cd-code">' +
        esc(c.custom ? '自定义课程' :
          ([c.code, c.classNo].filter(Boolean).join(' · ') || '课程代码未知')) +
      '</div>' +
      '<div class="cd-rows">' +
        '<div class="cd-row"><div class="k">教师</div><div class="v">' + esc(c.teacher || '—') + '</div></div>' +
        '<div class="cd-row"><div class="k">教室</div><div class="v">' + esc(c.room || '—') + '</div></div>' +
        '<div class="cd-row"><div class="k">周次</div><div class="v">' + esc(compressWeeks(c.weeks) || '—') + '</div></div>' +
        '<div class="cd-row"><div class="k">节次</div><div class="v">' + esc(slotsText(c) || '—') + '</div></div>' +
      '</div>' +
      btns +
    '</div>';
  $('courseSheet').hidden = false;
}

function toggleHideCourse() {
  const c = COURSE_SEL;
  if (!c) return;
  if (!viewingCurrent()) { toast('请先切回当前学期再隐藏课程'); return; }
  const key = c.code || c.name;
  const arr = Array.isArray(CFG.hidden) ? CFG.hidden.slice() : [];
  const i = arr.indexOf(key);
  if (i >= 0) arr.splice(i, 1);
  else arr.push(key);
  CFG.hidden = arr;
  saveCfg();
  $('courseSheet').hidden = true;
  renderSchedule();
  renderMe();
  toast(i >= 0 ? '已恢复这门课' : '已隐藏这门课');
}

// ------------------------------------------------------------------ 自定义课程

let EDIT_CUST = null;   // 正在编辑的自定义课对象（数组里的引用）；null = 新增

// 打开添加/编辑浮层。prefill 为自定义课对象时是编辑，null 时是新增。
function openCourseEdit(prefill) {
  // 自定义课程只属于当前学期；如果正在看往期/未来学期，先切回当前学期再编辑。
  if (!viewingCurrent() && currentSemId()) {
    CFG.viewSem = currentSemId();
    CFG.week = currentWeek();
    CUR_DAY = today0();
    saveCfg();
    renderSchedule();
    toast('自定义课程属于当前学期，已切回当前学期');
  }
  EDIT_CUST = (prefill && prefill.custom) ? prefill : null;
  $('courseEditTitle').textContent = EDIT_CUST ? '编辑课程' : '添加课程';

  const selected = (prefill && prefill.slots) || [];
  let html = '<span>大节</span>' + DAY_CN.map(d => '<span>周' + d + '</span>').join('');
  for (let period = 0; period < viewUnitCount(); period++) {
    html += '<span>' + (period + 1) + '</span>';
    DAY_CN.forEach((label, day) => {
      const on = selected.some(s => s.day === day && s.period === period);
      html += `<button type="button" data-day="${day}" data-period="${period}"
        aria-label="周${label}第${period + 1}大节" aria-pressed="${on}"></button>`;
    });
  }
  $('ceSlots').innerHTML = html;
  updateSlotSummary();

  $('ceName').value = prefill ? String(prefill.name || '') : '';
  $('ceTeacher').value = prefill ? String(prefill.teacher || '') : '';
  $('ceRoom').value = prefill ? String(prefill.room || '') : '';

  renderCeWeeks(prefill && prefill.weeks ? prefill.weeks : [viewingCurrent() ? currentWeek() : 1]);
  $('courseSheet').hidden = true;
  $('courseEditSheet').hidden = false;
}

// 周次点选网格。sel 是初始选中的周次数组；「本周」那格加 outline。
function renderCeWeeks(sel) {
  const n = viewTotalWeeks();
  const on = new Set(sel || []);
  const now = viewingCurrent() ? currentWeek() : 0;
  let html = '';
  for (let w = 1; w <= n; w++) {
    html += '<button type="button" class="week-cell' + (on.has(w) ? ' on' : '') +
      (w === now ? ' now' : '') + '" data-w="' + w + '">' + w + '</button>';
  }
  $('ceWeeks').innerHTML = html;
}

function ceSelectedWeeks() {
  return Array.from($('ceWeeks').querySelectorAll('.week-cell.on'))
    .map((b) => Number(b.dataset.w))
    .sort((a, b) => a - b);
}

function ceSelectedSlots() {
  return Array.from($('ceSlots').querySelectorAll('button[aria-pressed="true"]'),
    b => ({ day: Number(b.dataset.day), period: Number(b.dataset.period) }))
    .sort((a, b) => a.day - b.day || a.period - b.period);
}

function updateSlotSummary() {
  const slots = ceSelectedSlots();
  const days = DAY_CN.map(() => []);
  slots.forEach(s => days[s.day].push(s.period + 1));
  $('ceSummary').textContent = days.map((periods, day) =>
    periods.length ? '周' + DAY_CN[day] + '第' + periods.join('、') + '大节' : ''
  ).filter(Boolean).join('；') || '点选上课时段';
  $('ceClearSlots').disabled = !slots.length;
}

function saveCustomCourse() {
  const name = $('ceName').value.trim();
  if (!name) { toast('课程名称要填一个'); return; }
  const weeks = ceSelectedWeeks();
  if (!weeks.length) { toast('至少选一个周次'); return; }
  const slots = ceSelectedSlots();
  if (!slots.length) { toast('至少选一个上课时间'); return; }
  const obj = {
    custom: true,
    name: name,
    code: '',
    classNo: '',
    teacher: $('ceTeacher').value.trim(),
    room: $('ceRoom').value.trim(),
    weeks: weeks,
    slots: slots,
  };
  const editing = !!EDIT_CUST;
  const arr = customCourses();
  if (editing) {
    const i = arr.indexOf(EDIT_CUST);
    if (i >= 0) arr[i] = obj; else arr.push(obj);
  } else {
    arr.push(obj);
  }
  CFG.custom = arr;
  saveCfg();
  EDIT_CUST = null;
  $('courseEditSheet').hidden = true;
  renderSchedule();
  renderMe();
  toast(editing ? '已保存修改' : '已添加「' + name + '」');
}

function deleteCustomCourse() {
  const c = COURSE_SEL;
  if (!c || !c.custom) return;
  if (!confirm('删除自定义课程「' + displayName(c) + '」？')) return;
  const arr = customCourses();
  const i = arr.indexOf(c);
  if (i >= 0) arr.splice(i, 1);
  CFG.custom = arr;
  saveCfg();
  $('courseSheet').hidden = true;
  renderSchedule();
  renderMe();
  toast('已删除');
}

// ------------------------------------------------------------------ 学业：考试 / 成绩 / 学分

function renderStudy() {
  const view = CFG.studyView || 'exam';
  document.querySelectorAll('#studySeg .seg-btn').forEach((b) =>
    b.classList.toggle('on', b.dataset.view === view));
  $('studyExam').hidden = view !== 'exam';
  $('studyGrade').hidden = view !== 'grade';
  $('studyCredit').hidden = view !== 'credit';
  if (view === 'exam') renderExams();
  if (view === 'grade') renderGrades();
  if (view === 'credit') renderCredit();
}

function examSemOptions() {
  const list = Array.isArray(SEMS) ? SEMS.slice() : [];
  if (!list.length) return [];
  const curIdx = Math.max(0, list.findIndex((s) => s.value === (DATA && DATA.semesterId)));
  return list.slice(curIdx, curIdx + 6);
}

function renderExamChips() {
  const opts = examSemOptions();
  if (!opts.length) { $('examChips').hidden = true; return; }
  $('examChips').hidden = false;
  $('examChips').innerHTML = opts.map((s) =>
    '<button class="chip' + (s.value === (CFG.examSem || (DATA && DATA.semesterId)) ? ' on' : '') +
    '" data-sem="' + escAttr(s.value) + '">' + esc(s.label) + '</button>').join('');
}

function renderExams() {
  if (!DATA) {
    $('examBody').innerHTML = emptyHTML('还没有考试数据', '绑定教务账号并同步后显示考试安排。', '去绑定', 'bind');
    $('examChips').hidden = true;
    return;
  }
  const sid = CFG.examSem || DATA.semesterId || '';
  const ex = EXAM_CACHE[sid] || (sid === DATA.semesterId ? DATA.exams : null);
  renderExamChips();
  if (!ex) {
    $('examBody').innerHTML = '<div class="notice-loading">正在取这一学期的考试安排…</div>';
    loadExams(sid);
    return;
  }
  if (ex.error) {
    $('examBody').innerHTML = '<div class="notice-error">' + esc(ex.error) +
      '<div style="margin-top:12px"><button class="btn small" id="examRetry">再试一次</button></div></div>';
    return;
  }
  const items = (ex.exams || []).slice();
  if (!items.length) {
    const isCurrent = sid === (DATA.semesterId || '');
    $('examBody').innerHTML = emptyHTML(
      isCurrent ? '这学期还没排考' : '这个学期没有查到考试安排',
      isCurrent
        ? '教务系统还没发布这学期的考试安排，等通知后再刷新。'
        : '教务系统可能只保留当前学期的考试；历史学期查不到不代表没考过。',
      '刷新数据', 'sync');
    return;
  }
  const today = today0();
  const upcoming = items.filter((e) => !e.date || parseYmd(e.date) >= today);
  const past = items.filter((e) => e.date && parseYmd(e.date) < today);
  const next = upcoming[0];
  let html = '';
  if (next) {
    html += '<div class="exam-summary">下一场 <b>' + esc(next.name) + '</b>' +
      (next.date ? ' · ' + esc(next.date) + ' ' + esc(next.begin || '') : '') + '</div>';
  }
  upcoming.forEach((e) => { html += examCard(e, false); });
  if (past.length) {
    html += '<div class="section-label">已经考完</div>';
    past.forEach((e) => { html += examCard(e, true); });
  }
  $('examBody').innerHTML = html;
}

function examCard(e, past) {
  const diff = e.date ? Math.round((parseYmd(e.date) - today0()) / 86400000) : null;
  let count = '';
  if (diff != null) {
    if (diff < 0) count = '已结束<small>' + e.date + '</small>';
    else if (diff === 0) count = '今天<small>' + (e.begin || '') + '</small>';
    else if (diff === 1) count = '明天<small>' + (e.begin || '') + '</small>';
    else count = '还有 ' + diff + ' 天<small>' + e.date + '</small>';
  }
  const meta = [];
  if (e.time) meta.push(esc(e.time));
  if (e.room) meta.push('考场 ' + esc(e.room));
  if (e.seat) meta.push('座位 ' + esc(e.seat));
  if (e.session) meta.push(esc(e.session));
  if (e.campus) meta.push(esc(e.campus));
  return '<div class="exam-card' + (past ? ' exam-past' : '') + '">' +
    '<div class="exam-top"><div class="exam-name">' + esc(e.name) + '</div>' +
    (count ? '<div class="exam-count">' + count + '</div>' : '') + '</div>' +
    '<div class="exam-meta">' + meta.join(' · ') + '</div>' +
    (e.note ? '<div class="exam-meta">' + esc(e.note) + '</div>' : '') +
    '</div>';
}

async function loadExams(sid) {
  if (!sid) return;
  try {
    const r = await api('/api/exams?semester=' + encodeURIComponent(sid));
    if (r && r.ok) {
      EXAM_CACHE[sid] = r;
      if (CFG.examSem === sid) renderExams();
    } else {
      EXAM_CACHE[sid] = { ok: false, error: (r && r.error) || '取考试安排失败', exams: [], published: false };
      if (CFG.examSem === sid) renderExams();
    }
  } catch (e) {
    EXAM_CACHE[sid] = { ok: false, error: e.message || String(e), exams: [], published: false };
    if (CFG.examSem === sid) renderExams();
  }
}

function scoreClass(score) {
  const n = parseFloat(score);
  if (!isNaN(n)) {
    if (n < 60) return 'bad';
    if (n < 80) return 'mid';
    return 'good';
  }
  return 'letter';
}

function renderGrades() {
  if (!DATA || !DATA.grades || !DATA.grades.courses) {
    $('gradeBody').innerHTML = emptyHTML('还没有成绩', '绑定教务账号并同步后显示已出成绩。', '去绑定', 'bind');
    return;
  }
  const g = DATA.grades;
  const s = g.summary || {};
  const courses = g.courses || [];
  if (!courses.length) {
    $('gradeBody').innerHTML = emptyHTML('还没有已出成绩', '教务系统里还没有出成绩的课程。', '刷新数据', 'sync');
    return;
  }
  const terms = (s.byTerm || []).map((x) => x.term).filter(Boolean);
  const filter = CFG.gradeTerm || '全部';
  if (filter !== '全部' && !terms.includes(filter)) CFG.gradeTerm = '全部';
  const shown = (CFG.gradeTerm && CFG.gradeTerm !== '全部')
    ? courses.filter((c) => c.term === CFG.gradeTerm) : courses;

  let html = '<div class="grade-hero">' +
    (s.weighted != null
      ? '<div class="big">' + esc(s.weighted) + ' <small>加权平均分</small></div>'
      : '<div class="big">' + esc(s.totalCredits != null ? s.totalCredits : '—') + ' <small>已获学分</small></div>') +
    '<div class="cap">' + (s.weighted != null
      ? '按百分制成绩和学分加权；等级制课程不计入'
      : '成绩以等级制为主，未计算加权平均分') + '</div>' +
    '<div class="grade-stats">' +
      '<div class="grade-stat"><b>' + esc(s.totalCredits != null ? s.totalCredits : '—') + '</b><span>已获学分</span></div>' +
      '<div class="grade-stat"><b>' + esc(s.count || courses.length) + '</b><span>门课程</span></div>' +
      '<div class="grade-stat"><b>' + esc(Object.keys(s.letters || {}).length) + '</b><span>等级种数</span></div>' +
    '</div></div>';

  html += '<div class="chips">' +
    ['全部'].concat(terms).map((t) =>
      '<button class="chip' + (t === (CFG.gradeTerm || '全部') ? ' on' : '') +
      '" data-term="' + escAttr(t) + '">' + esc(t) + '</button>').join('') + '</div>';

  const groups = {};
  shown.forEach((c) => { (groups[c.term || '未知学期'] = groups[c.term || '未知学期'] || []).push(c); });
  const termOrder = (s.byTerm || []).map((x) => x.term);
  const order = Object.keys(groups).sort((a, b) => {
    const ia = termOrder.indexOf(a);
    const ib = termOrder.indexOf(b);
    if (ia >= 0 && ib >= 0) return ia - ib;
    return b.localeCompare(a);
  });
  if (!order.length) {
    html += '<div class="notice-loading">这个学期还没有已出成绩。</div>';
  } else {
    order.forEach((term) => {
      const list = groups[term];
      const cred = list.reduce((n, c) => n + (Number(c.credit) || 0), 0);
      html += '<div class="term-block"><div class="term-head"><b>' + esc(term) + '</b>' +
        '<span>' + list.length + ' 门 · ' + (Math.round(cred * 100) / 100) + ' 学分</span></div>';
      list.forEach((c) => {
        const cls = scoreClass(c.score);
        html += '<div class="grade-row"><div class="grade-main">' +
          '<div class="grade-name">' + esc(c.name) + '</div>' +
          '<div class="grade-sub">' + esc([c.credit ? c.credit + ' 学分' : '', c.attr, c.way].filter(Boolean).join(' · ')) + '</div>' +
          '</div><div class="grade-score ' + cls + '">' + esc(c.score || '—') + '</div></div>';
      });
      html += '</div>';
    });
  }
  html += '<p class="hint tiny" style="padding:4px">只统计已出成绩的课程；在读课程不计入。</p>';
  $('gradeBody').innerHTML = html;
}

function renderCredit() {
  if (!DATA || !DATA.grades || !DATA.grades.summary) {
    $('creditBody').innerHTML = emptyHTML('还没有学分数据', '成绩同步后按学期统计已获学分。', '去绑定', 'bind');
    return;
  }
  const s = DATA.grades.summary;
  const by = s.byTerm || [];
  const total = s.totalCredits || 0;
  const max = Math.max(1, ...by.map((x) => x.credits || 0));
  let html = '<div class="grade-hero"><div class="big">' + esc(total) + ' <small>已获学分</small></div>' +
    '<div class="cap">按已出成绩的课程统计，不含在读课程和培养计划要求学分</div>' +
    '<div class="grade-stats"><div class="grade-stat"><b>' + esc(s.count || 0) + '</b><span>门课程</span></div>' +
    '<div class="grade-stat"><b>' + esc(by.length) + '</b><span>个学期</span></div></div></div>';
  if (!by.length) {
    html += '<div class="notice-loading">还没有可统计的学期。</div>';
  } else {
    html += '<div class="card"><div class="card-title"><b>每学期学分</b><span>已出成绩</span></div><div class="credit-bars">';
    by.forEach((x) => {
      const pct = Math.max(2, Math.round((x.credits || 0) / max * 100));
      html += '<div><div class="credit-bar-head"><span>' + esc(x.term) + '</span><b>' +
        (Math.round((x.credits || 0) * 100) / 100) + '</b></div>' +
        '<div class="credit-track"><div class="credit-fill" style="width:' + pct + '%"></div></div></div>';
    });
    html += '</div></div>';
  }
  $('creditBody').innerHTML = html;
}

// ------------------------------------------------------------------ 公告

/* 综合服务平台（one.cau.edu.cn）的校内通知，由原生层静默同步下来。
   状态有三种，界面上要分开说 —— 混成一句「没有通知」是最误导的：
     ok        同步到了，显示列表
     needlogin 登录过期了，得用户点一下重新登录（之后又是全自动）
     none      从没同步过（还没绑定 / 新装）
   `syncing` 是本地状态：原生那边正在跑，先别下结论。 */
let PORTAL_SYNCING = false;

function portalNotices() {
  try {
    if (!window.Android || typeof window.Android.loadPortalNotices !== 'function') return null;
    const raw = window.Android.loadPortalNotices();
    if (!raw) return null;
    const o = JSON.parse(raw);
    if (!o) return null;
    if (!o.items) o.items = [];
    return o;
  } catch (e) { return null; }
}

/* 门户通知那块的标题文案。把「为什么没有」说清楚，别让用户猜。 */
function portalHint(pn) {
  if (PORTAL_SYNCING) return '正在自动同步…';
  const st = (pn && pn.state) || 'none';
  if (st === 'needlogin') return '登录已过期，点这里重新登录一次（之后自动同步）';
  if (pn && pn.items && pn.items.length) {
    return '已同步 ' + pn.items.length + ' 条 · ' + fmtAgo(pn.at || 0) + ' · 点这里打开门户';
  }
  if (st === 'ok') return '已连接门户 · 暂时没有新通知';
  return '点这里登录一次综合服务平台，之后 App 会自动同步通知';
}

function renderNotice() {
  const body = $('noticeBody');
  /* 🔴 门户通知不能等公开通知：公开页是外网（校园网外常常连不上），
     门户通知是本机已经同步好的数据。以前这里 `!NOTICE` 就直接 return，
     结果公开页慢/失败时，明明有门户通知也一条都不显示。 */
  if (!NOTICE) {
    const pn0 = portalNotices();
    const hasPortal = !!(pn0 && pn0.items && pn0.items.length);
    if (!hasPortal) {
      body.innerHTML = '<div class="notice-loading">正在取学校通知…</div>';
    } else {
      body.innerHTML = '';
    }
    loadNotice(false);
    if (!hasPortal) return;
  }
  const d = (NOTICE && NOTICE.data) || {};
  const items = d.items || [];
  const pn = portalNotices();
  const pnItems = (pn && pn.items) || [];
  const needLogin = !!(pn && pn.state === 'needlogin');

  /* 综合服务平台的通知排在**最上面**：用户要的就是它。
     其余公开页面（学校主页 / 本科生院）退到下面当补充。 */
  let html = '<button class="notice-portal' + (needLogin ? ' need-login' : '') +
    '" data-action="portal">' +
    '<span class="notice-portal-t">综合服务平台 · 通知公告</span>' +
    '<span class="notice-portal-s">' + esc(portalHint(pn)) + '</span>' +
    '</button>';

  if (pnItems.length) {
    pnItems.forEach((it) => {
      html += '<button class="notice-row" data-portal="' + escAttr(it.url) + '">' +
        '<div class="notice-title">' + esc(it.title) + '</div>' +
        '<div class="notice-meta"><span>' + esc(it.date || '日期未知') + '</span>' +
        (it.dept ? '<span class="dept">' + esc(it.dept) + '</span>' : '') + '</div></button>';
    });
    html += '<div class="hint tiny" style="padding:14px 4px 8px">校园通知（公开页面）</div>';
  } else if (needLogin) {
    html += '<div class="notice-error" style="color:var(--sub)">' +
      '综合服务平台需要登录一次才能同步通知。登录后 App 会自动更新，不用再进来点。' +
      '<div style="margin-top:10px"><button class="btn small" data-action="portal">去登录</button></div></div>';
  }
  if (NOTICE && (NOTICE.error || d.ok === false)) {
    html += '<div class="notice-error">没取到校园通知：' + esc(NOTICE.error || d.error || '未知错误') +
      '<div style="margin-top:10px"><button class="btn small" id="noticeRetry">再试一次</button></div></div>';
  }
  if (!items.length) {
    if (!html) html += emptyHTML('最近没有筛选出的通知', '学校主页通知公告里，招聘/招租/招标这类已经过滤掉了。', '刷新', 'notice');
  } else {
    /* 「已隐藏 N 条」写在最上面：不写的话，用户看到最新一条是半个月前的，
       第一反应就是「这软件不更新了」—— 其实是学校那几天只发了招聘。 */
    html += '<div class="hint tiny" style="padding:0 4px 8px">' +
      '校园通知 · 更新于 ' + fmtAgo((NOTICE && NOTICE.at) || 0) +
      (d.cached ? ' · 本机缓存' : '') +
      ((d.hidden || 0) > 0 ? ' · 已隐藏 ' + d.hidden + ' 条招聘/招租' : '') + '</div>';
    items.forEach((it) => {
      html += '<button class="notice-row" data-url="' + escAttr(it.url) + '">' +
        '<div class="notice-title">' + esc(it.title) + '</div>' +
        '<div class="notice-meta"><span>' + esc(it.date || '日期未知') + '</span>' +
        ((it.dept || it.source) ? '<span class="dept">' + esc(it.dept || it.source) + '</span>' : '') + '</div></button>';
    });
  }
  /* 被滤掉多少条要说出来。不说的话，用户看到最新一条是半个月前的，
     只会以为「这软件不更新了」—— 其实是学校那几天只发了招聘。 */
  if ((d.hidden || 0) > 0 || NOTICE_ALL) {
    html += '<button class="btn block" style="margin-top:12px" data-action="notice-all">' +
      (NOTICE_ALL
        ? '只看学生相关（隐藏招聘 / 招租 / 招标）'
        : '显示全部（含 ' + (d.hidden || 0) + ' 条招聘 / 招租 / 招标）') +
      '</button>';
  }
  body.innerHTML = html;
}

/* 门户那边同步下来的校内通知：{at,state,items:[{title,url,date,dept}]}。
   读不到就返回 null —— 网页版没有这个能力，也不能编数据。 */
function openPortal(url) {
  const target = url || 'https://one.cau.edu.cn/tp_up/view?m=up';
  if (window.Android && typeof window.Android.openPortal === 'function') {
    const r = window.Android.openPortal(target);
    if (!r) return;                       // "" = 已经在应用内打开了
    // 后端返回 "fail: xxx"：起不来时**有意**退到系统浏览器 —— 至少让用户
    // 能看到内容（浏览器里要重新登录，但比什么都打不开强）。所以这里不 return。
    toast('应用内打不开，改用浏览器：' + String(r).split('fail:').join('').trim(), 3600);
  }
  window.open(target, '_blank', 'noopener'); // 网页版 / 应用内起不来时
}

/* 只打开「通知公告」列表页，不落到门户首页 —— 用户要的就是这个列表，
   省掉「进去再点校园信息」那一步。 */
function openPortalNotices() {
  const NOTICES = 'https://one.cau.edu.cn/tp_up/view?m=up#act=up/pim/allpim&querycondition=';
  if (window.Android && typeof window.Android.openPortalNotices === 'function') {
    const r = window.Android.openPortalNotices(false);
    if (!r) return;                       // "" = 已经在应用内打开了
    // 🔴 这里必须 return：原生起不来时不能继续往下走 openPortal，
    //    否则会再开一次系统浏览器 —— 用户看到两个页面、两条提示。
    toast('打不开综合服务平台：' + String(r).split('fail:').join('').trim(), 4200);
    return;
  }
  openPortal(NOTICES);                    // 网页版：直接跳浏览器
}

/* 静默同步一次（不弹窗）。原生那边异步回结果，结果会走 appPortalSynced。
   🔴 原生可能回 `pending:false`（被节流跳过）—— 那种情况不会有回调，
      必须立刻把「同步中」标记清掉，否则提示会一直卡在「正在自动同步…」。 */
function syncPortalNotices() {
  if (!window.Android || typeof window.Android.syncPortalNotices !== 'function') return;
  PORTAL_SYNCING = true;
  try {
    const r = window.Android.syncPortalNotices();
    if (r) {
      const o = JSON.parse(r);
      // ok:false（起不来）或 pending:false（被跳过）都不会有回调
      if (!o || o.ok === false || o.pending === false) PORTAL_SYNCING = false;
    } else {
      PORTAL_SYNCING = false;
    }
  } catch (e) { PORTAL_SYNCING = false; }
}

/* 原生层同步完（自动或手动）会调这个。参数是可选的同步结果：
     {"ok":true,"count":12,...}  → 已存好，重画即可
     {"ok":false,"needLogin":true} → 登录过期，提示用户
   不传参数也兼容（MainActivity 回到前台时只用来触发重画）。 */
window.appPortalSynced = function (resultJson) {
  // 🔴 只有「真的同步过」才清掉同步中标记。不传参数的调用（回前台重画）
  //    不能把正在跑的同步状态抹掉，否则提示会闪一下「点这里登录」。
  if (resultJson) PORTAL_SYNCING = false;
  try { renderNotice(); } catch (e) { /* 页面还没准备好就算了，下次切 tab 会重画 */ }
  return true;
};

async function loadNotice(force) {
  if (noticeLoading) return;
  noticeLoading = true;
  try {
    const r = await api('/api/notice?limit=40' + (NOTICE_ALL ? '&all=1' : '') +
      (force ? '&force=1' : ''));
    if (r && r.ok) {
      NOTICE = { at: r.at || Math.floor(Date.now() / 1000), data: r, error: '' };
    } else {
      NOTICE = NOTICE || { at: 0, data: { items: [] } };
      NOTICE.error = (r && r.error) || '取公告失败';
    }
  } catch (e) {
    NOTICE = NOTICE || { at: 0, data: { items: [] } };
    NOTICE.error = e.message || String(e);
  }
  store.set(KEY.notice, NOTICE);
  noticeLoading = false;
  renderNotice();
}

// ------------------------------------------------------------------ 更新检查

// 语义化版本比较：>0 表示 a 更新。解析失败按 0 处理，不会抛。
function cmpVersion(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

let checkingUpdate = false;

// manual=true 是「我的」页点按钮（失败要说话）；false 是启动时的静默检查
// （只在发现新版本时才出 toast，别天天喊「已是最新」）。
async function checkUpdate(manual) {
  if (!IN_APP) {
    if (manual) toast('网页版跟电脑上的代码一起更新，不用在这里检查');
    return;
  }
  if (checkingUpdate) return;
  checkingUpdate = true;
  if (manual) renderMe();
  try {
    const r = await api('/api/update');
    if (r && r.ok) {
      const isNew = cmpVersion(r.version, APP_VERSION) > 0;
      CFG.update = {
        checkedAt: Math.floor(Date.now() / 1000),
        latest: r.version,
        notes: r.notes || [],
        size: r.size || 0,
        isNew: isNew,
      };
      saveCfg();
      if (manual) toast(isNew ? '发现新版本 v' + r.version : '已是最新版本');
      if (isNew && !manual) toast('发现新版本 v' + r.version + '，到「我的」页下载', 4000);
    } else if (manual) {
      toast((r && r.error) || '检查失败，稍后再试');
    }
  } catch (e) {
    if (manual) toast('检查失败：' + (e.message || e));
  }
  checkingUpdate = false;
  renderMe();
}

// ------------------------------------------------------------------ 我的

function renderMe() {
  const p = (DATA && DATA.profile) || {};
  const name = p.name || '';
  const sid = p.studentId || '';
  const initial = name ? name.slice(0, 1) : '?';
  const bound = !!BOUND;
  const hidden = (CFG.hidden || []).slice();
  const hiddenCourses = ((DATA && DATA.courses) || []).filter((c) => hidden.includes(c.code || c.name));

  let html = '<div class="profile-card">' +
    '<div class="avatar">' + esc(initial) + '</div>' +
    '<div class="profile-main">' +
      '<div class="profile-name">' + esc(name || (bound ? '已绑定' : '未绑定')) + '</div>' +
      '<div class="profile-sub">' + (sid ? '学号 ' + esc(sid) : '绑定教务账号后同步课表和成绩') + '</div>' +
      '<div class="profile-status' + (bound ? '' : ' off') + '">' +
        (bound ? '已绑定 · 数据只存本机' : '未绑定') + '</div>' +
    '</div>' +
    (bound
      ? '<button class="btn small" data-action="sync"' + (syncing ? ' disabled' : '') + '>同步</button>'
      : '<button class="btn primary small" data-action="bind">绑定</button>') +
    '</div>';

  // 发现新版本：置顶一张卡，别藏在「关于」里让人看不见
  const upd = CFG.update;
  if (IN_APP && upd && upd.isNew && upd.latest) {
    const notes = (Array.isArray(upd.notes) ? upd.notes : []).slice(0, 3);
    html += '<div class="update-card">' +
      '<div class="upd-head"><span class="upd-badge">新版本</span>' +
      '<span class="upd-title">v' + esc(upd.latest) + '</span>' +
      (upd.size ? '<span class="upd-size">' + (upd.size / 1048576).toFixed(1) + ' MB</span>' : '') +
      '</div>' +
      (notes.length
        ? '<div class="upd-notes">' + notes.map((n) => '· ' + esc(n)).join('<br>') + '</div>'
        : '') +
      '<button class="btn primary block" data-action="download">去下载</button>' +
      '<button class="upd-link" data-action="releasepage">下载没反应？到 Releases 页看看</button>' +
      '</div>';
  }

  html += '<div class="section-label">账号</div><div class="list-card">' +
    '<button class="list-row" data-action="sync">' +
      '<span class="list-ico ico-blue"><svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 5v6h-6"/></svg></span>' +
      '<span class="list-main"><span class="list-title">同步教务数据</span>' +
      '<span class="list-sub">' + (DATA && DATA.syncedAt ? '上次 ' + fmtAgo(DATA.syncedAt) : '课表 / 考试 / 成绩') + '</span></span>' +
      '<span class="list-go">›</span></button>' +
    '<button class="list-row" data-action="bind">' +
      '<span class="list-ico ico-gray"><svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="3.4"/><path d="M5 20a7 7 0 0 1 14 0"/></svg></span>' +
      '<span class="list-main"><span class="list-title">' + (bound ? '重新绑定 / 切换账号' : '绑定教务账号') + '</span>' +
      '<span class="list-sub">用 newjw.cau.edu.cn 的学号密码</span></span><span class="list-go">›</span></button>' +
    '<button class="list-row" data-action="unbind">' +
      '<span class="list-ico ico-red"><svg viewBox="0 0 24 24"><path d="M6 7h12M9 7V5h6v2M8 7l1 13h6l1-13"/></svg></span>' +
      '<span class="list-main"><span class="list-title" style="color:var(--red)">解除绑定</span>' +
      '<span class="list-sub">删除本机保存的学号密码和课表数据</span></span><span class="list-go">›</span></button>' +
    '</div>';

  html += '<div class="section-label">课表</div><div class="list-card">' +
    '<button class="list-row" data-action="settings">' +
      '<span class="list-ico ico-orange"><svg viewBox="0 0 24 24"><rect x="3" y="4.5" width="18" height="16" rx="3"/><path d="M3 9.5h18M8 3v3M16 3v3"/></svg></span>' +
      '<span class="list-main"><span class="list-title">学期设置</span>' +
      '<span class="list-sub">开学日期 · 总周数</span></span><span class="list-go">›</span></button>' +
    '<button class="list-row" data-action="times">' +
      '<span class="list-ico ico-teal"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/></svg></span>' +
      '<span class="list-main"><span class="list-title">上课时间</span>' +
      '<span class="list-sub">6 个大节的起止时间</span></span><span class="list-go">›</span></button>' +
    '</div>';

  if (hiddenCourses.length) {
    html += '<div class="section-label">隐藏的课程</div><div class="list-card">';
    hiddenCourses.forEach((c) => {
      html += '<div class="list-row"><span class="list-main">' +
        '<span class="list-title">' + esc(displayName(c)) + '</span>' +
        '<span class="list-sub">' + esc(c.code || '') + '</span></span>' +
        '<button class="btn small" data-restore="' + escAttr(c.code || c.name) + '">恢复</button></div>';
    });
    html += '</div>';
  }

  const customs = customCourses();
  if (customs.length) {
    html += '<div class="section-label">自定义课程</div><div class="list-card">';
    customs.forEach((c, i) => {
      html += '<div class="list-row"><span class="list-main">' +
        '<span class="list-title">' + esc(displayName(c)) + '</span>' +
        '<span class="list-sub">' + esc(slotsText(c) || '—') + '</span></span>' +
        '<button class="btn small" data-editcustom="' + i + '">编辑</button></div>';
    });
    html += '</div>';
  }

  const updSub = !IN_APP ? ''
    : checkingUpdate ? '正在检查…'
    : (upd && upd.isNew && upd.latest ? '可更新到 v' + upd.latest
    : (upd && upd.checkedAt ? '已是最新 · ' + fmtAgo(upd.checkedAt) + '查过' : '点按检查更新'));

  html += '<div class="section-label">关于</div><div class="list-card">' +
    (IN_APP
      ? '<button class="list-row" data-action="checkupdate">' +
        '<span class="list-main"><span class="list-title">检查更新</span>' +
        '<span class="list-sub">当前 v' + APP_VERSION + (updSub ? ' · ' + esc(updSub) : '') +
        '</span></span><span class="list-go">›</span></button>'
      : '<div class="list-row"><span class="list-main"><span class="list-title">老农民校园通</span>' +
        '<span class="list-sub">版本 ' + APP_VERSION + ' · 只读客户端</span></span></div>') +
    '<div class="list-row"><span class="list-main"><span class="list-title">数据来源</span>' +
    '<span class="list-sub">newjw.cau.edu.cn（教务）· cau.edu.cn（公告）</span></span></div>' +
    '<div class="list-row"><span class="list-main"><span class="list-title">隐私</span>' +
    '<span class="list-sub">学号密码用 Windows DPAPI 加密存本机；不上传、无统计</span></span></div>' +
    '</div>' +
    '<p class="about">本软件只读：不选课、不评教、不代交作业、不绕过验证码。<br>' +
    '强智教务是会话独占的，登录后可能把浏览器里的教务挤下线。</p>';

  $('meBody').innerHTML = html;
}

// ------------------------------------------------------------------ 校历 / 设置 / 时间

function renderCalendar() {
  if (!DATA) {
    $('calendarBody').innerHTML = emptyHTML('还没有校历', '绑定教务账号后按学期推算周次。', '去绑定', 'bind');
    return;
  }
  const s = viewSemester();
  const curView = viewingCurrent();
  const n = viewTotalWeeks();
  const nowW = curView ? currentWeek() : 0;
  let html = '<div class="hint" style="padding:0 4px 10px">' +
    esc(s.label || DATA.semester || '') + ' · 共 ' + n + ' 周<br>' +
    (curView
      ? '已内置 2026–2027 学年秋、春季校历，默认 18 周。可在「我的 → 学期设置」调整。'
      : '未收录校历的学期按学期名估算开学日期，可在周次面板的「学期设置」里校正。') + '</div>';
  for (let w = 1; w <= n; w++) {
    const r = viewWeekRange(w);
    const isNow = curView && w === nowW;
    html += '<button class="calendar-row' + (isNow ? ' now' : '') + '" data-week="' + w + '">' +
      '<b>第 ' + w + ' 周' + (isNow ? ' <span class="now-tag">本周</span>' : '') + '</b>' +
      '<span>' + mdDot(r.mon) + ' – ' + mdDot(r.sun) + '</span></button>';
  }
  $('calendarBody').innerHTML = html;
}

function renderSettings() {
  const s = viewSemester();
  const curView = viewingCurrent();
  const d = viewStartDate();
  const calendar = calendarStart(s.label || (DATA && DATA.semester));
  $('settingsBody').innerHTML =
    '<div class="setting-group">' +
      '<div class="setting-row"><div class="setting-label">' + (curView ? '当前学期' : '正在查看的学期') + '</div>' +
      '<div class="setting-desc">' + esc(s.label || (DATA && DATA.semester) || '还没同步') + '</div></div>' +
      '<div class="setting-row"><div class="setting-label">开学第一周的周一</div>' +
      '<div class="setting-desc">' + (calendar ? '校历默认日期为 ' + calendar : '未匹配校历，请核对开学日期。') + '</div>' +
      '<input class="setting-input" id="setStart" type="date" value="' + ymd(d) + '"></div>' +
      '<div class="setting-row"><div class="setting-label">总周数</div>' +
      '<div class="setting-desc">' + (curView
        ? '默认 18 周。手动调整后，同一学期同步时保留。'
        : '默认 18 周。只影响这个学期的课表显示，可单独校正。') + '</div>' +
      '<input class="setting-input" id="setWeeks" type="number" min="1" max="30" value="' + viewTotalWeeks() + '"></div>' +
    '</div>' +
    '<button class="btn primary block" id="saveSettings">保存</button>' +
    '<button class="btn block" id="resetSettings">恢复默认日期和 18 周</button>' +
    '<p class="hint tiny" style="padding:12px 4px">只改本机显示，不改教务系统的数据。每个学期的调整分开保存。</p>';
}

function saveSettings() {
  const s = $('setStart') && $('setStart').value;
  const n = Number($('setWeeks') && $('setWeeks').value);
  if (!s) { toast('选一个开学日期'); return; }
  if (!Number.isInteger(n) || !(n >= 1 && n <= 30)) { toast('总周数填 1–30'); return; }
  if (viewingCurrent()) {
    CFG.startDate = s;
    CFG.totalWeeks = n;
    CFG.week = currentWeek();
  } else {
    const sid = viewedSemId();
    if (!CFG.semCal || typeof CFG.semCal !== 'object') CFG.semCal = {};
    CFG.semCal[sid] = { startDate: s, totalWeeks: n };
    CFG.week = Math.max(1, Math.min(n, CFG.week || 1));
  }
  saveCfg();
  renderSchedule();
  if (CUR_PAGE === 'settings') renderSettings();
  toast('已保存');
}

function resetSettings() {
  if (viewingCurrent()) {
    CFG.startDate = '';
    CFG.totalWeeks = 0;
    CFG.week = currentWeek();
  } else {
    const sid = viewedSemId();
    if (CFG.semCal && CFG.semCal[sid]) delete CFG.semCal[sid];
    CFG.week = 1;
  }
  saveCfg();
  renderSettings();
  renderSchedule();
  toast('已恢复默认设置');
}

function renderTimes() {
  const t = times();
  let html = '<div class="setting-group">';
  for (let i = 0; i < Math.max(6, t.length); i++) {
    const row = t[i] || ['', ''];
    html += '<div class="times-row"><div class="lbl">第' + (i + 1) + '大节</div>' +
      '<input type="time" data-p="' + i + '" data-k="0" value="' + escAttr(row[0] || '') + '">' +
      '<input type="time" data-p="' + i + '" data-k="1" value="' + escAttr(row[1] || '') + '"></div>';
  }
  html += '</div>' +
    '<button class="btn primary block" id="saveTimes">保存</button>' +
    '<button class="btn block" id="resetTimes">恢复默认</button>' +
    '<p class="hint tiny" style="padding:12px 4px">教务系统只给 6 个大节的起止时间；这里改的是本机显示，不影响学校排课。</p>';
  $('timesBody').innerHTML = html;
}

function collectTimes() {
  const arr = [];
  document.querySelectorAll('#timesBody input[type="time"]').forEach((el) => {
    const p = Number(el.dataset.p);
    const k = Number(el.dataset.k);
    if (!arr[p]) arr[p] = ['', ''];
    arr[p][k] = el.value;
  });
  return arr;
}

function saveTimes() {
  const arr = collectTimes();
  for (let i = 0; i < arr.length; i++) {
    if (!arr[i] || !arr[i][0] || !arr[i][1]) { toast('第 ' + (i + 1) + ' 大节时间没填完'); return; }
    if (arr[i][0] >= arr[i][1]) { toast('第 ' + (i + 1) + ' 大节结束时间要晚于开始时间'); return; }
  }
  CFG.times = arr;
  saveCfg();
  renderSchedule();
  toast('已保存');
}

function resetTimes() {
  CFG.times = null;
  saveCfg();
  renderTimes();
  renderSchedule();
  toast('已恢复默认时间');
}

// ------------------------------------------------------------------ 绑定 / 同步

function saveCfg() {
  store.set(KEY.settings, CFG);
}

function showLogin(msg) {
  $('loginSheet').hidden = false;
  $('loginMsg').textContent = msg || '';
  $('loginMsg').className = 'form-msg';
  $('loginUser').value = store.get(KEY.user, '') || (DATA && DATA.profile && DATA.profile.studentId) || '';
  $('loginPass').value = '';
  setTimeout(() => $('loginUser').focus(), 120);
}

function hideLogin() {
  $('loginSheet').hidden = true;
  $('loginPass').value = '';
}

async function doBind() {
  const user = $('loginUser').value.trim();
  const pass = $('loginPass').value;
  const msg = $('loginMsg');
  if (!user || !pass) {
    msg.textContent = '学号和密码都要填';
    return;
  }
  const btn = $('btnLogin');
  btn.disabled = true;
  msg.className = 'form-msg';
  msg.textContent = '正在登录并同步，约 10–20 秒…';
  try {
    const r = await api('/api/login', { username: user, password: pass, remember: true });
    if (r && r.ok) {
      store.set(KEY.user, user);
      applyPayload(r);
      hideLogin();
      toast('绑定成功，已同步');
      switchTab('schedule');
      if (r.saved && String(r.saved).indexOf('fail:') === 0) {
        toast('课表已同步，但密码没存住：' + r.saved.slice(6), 4200);
      }
    } else {
      msg.textContent = (r && r.error) || '登录失败';
      if (r && r.kind === 'net') msg.textContent += '（网络问题，不是密码错，换个网再试）';
    }
  } catch (e) {
    msg.textContent = e.message || String(e);
  } finally {
    btn.disabled = false;
  }
}

function applyPayload(p) {
  if (!p || !p.ok) return;
  // 换了另一个学号登录：上一个账号的学期缓存不能留着给新账号看
  const newStudent = (p.profile && p.profile.studentId) || '';
  const oldStudent = (DATA && DATA.profile && DATA.profile.studentId) || '';
  const sameAccount = !(newStudent && oldStudent && newStudent !== oldStudent);
  if (!sameAccount) {
    TT_CACHE = {};
    TT_LOADING = {};
    TT_ERROR = {};
    CFG.viewSem = '';
    CFG.semCal = {};
    store.del(KEY.timetables);
  }
  // 把旧的当前学期课表留一份缓存：以后换学期/看往期，不用重新联网也能翻到
  if (sameAccount && DATA && DATA.semesterId && Array.isArray(DATA.courses)) {
    cacheTimetable(DATA.semesterId, DATA);
  }
  const prevCur = currentSemId();
  const prevView = String(CFG.viewSem || '');
  DATA = p;
  SEMS = p.semesters || [];
  EXAM_CACHE = {};
  if (p.exams) EXAM_CACHE[p.semesterId || ''] = p.exams;
  CFG.examSem = p.semesterId || '';
  CFG.gradeTerm = '全部';
  CFG.studyView = CFG.studyView || 'exam';
  const term = p.semesterId || p.semester || '';
  if (CFG.semesterId !== term) {
    CFG.startDate = '';
    CFG.totalWeeks = 0;
    CFG.semesterId = term;
  }
  // 之前跟随当前学期 → 跟到新的当前学期；手动选的其它学期还在列表/缓存里就保持
  let nextView = term;
  if (prevView && prevView !== prevCur && prevView !== term &&
      (semByValue(prevView) || TT_CACHE[prevView])) {
    nextView = prevView;
  }
  CFG.viewSem = nextView;
  if (viewingCurrent()) CFG.week = currentWeek();
  else if (!CFG.week || CFG.week < 1) CFG.week = 1;
  BOUND = true;
  CRED = 'ok';
  saveCfg();
  store.set(KEY.data, DATA);
  renderAll();
  ensureViewLoaded();
}

async function probeBound() {
  if (!TOKEN) {
    BOUND = false;
    CRED = 'none';
    renderSchedule();
    renderMe();
    return;
  }
  try {
    const r = await api('/api/state');
    BOUND = !!(r && r.bound);
    CRED = (r && r.credState) || 'none';
  } catch (e) {
    BOUND = false;
    CRED = 'none';
  }
  renderSchedule();
  renderMe();
  if (BOUND && !DATA) {
    // 已绑定但手机上没有数据：不自动重登，等用户点同步
  }
}

async function doSync(opts) {
  opts = opts || {};
  if (syncing) return;
  if (!BOUND) {
    showLogin('');
    return;
  }
  syncing = true;
  document.querySelectorAll('#btnRefreshSchedule,#btnRefreshStudy').forEach((b) => b.classList.add('busy'));
  renderMe();
  try {
    const r = await api('/api/sync', {});
    if (r && r.ok) {
      applyPayload(r);
      if (!opts.silent) toast('同步完成');
    } else if (r && r.needBind) {
      BOUND = false;
      showLogin('本机没有保存的凭据，重新输入一次');
    } else if (r && r.authFail) {
      showLogin('教务系统不认这个密码，可能改过了');
    } else if (!opts.silent) {
      toast('同步失败：' + ((r && r.error) || '未知错误'), 4200);
    }
  } catch (e) {
    if (!opts.silent) toast('同步失败：' + (e.message || e), 4200);
  } finally {
    syncing = false;
    document.querySelectorAll('#btnRefreshSchedule,#btnRefreshStudy').forEach((b) => b.classList.remove('busy'));
    renderMe();
  }
}

async function doUnbind() {
  if (!confirm('解除绑定会删除本机保存的学号密码和课表数据，确定吗？')) return;
  try {
    await api('/api/unbind', {});
  } catch (e) { /* 本地清干净更重要 */ }
  DATA = null;
  SEMS = [];
  EXAM_CACHE = {};
  TT_CACHE = {};
  TT_LOADING = {};
  TT_ERROR = {};
  CFG.viewSem = '';
  BOUND = false;
  CRED = 'none';
  store.del(KEY.data);
  store.del(KEY.timetables);
  renderAll();
  toast('已解除绑定');
}

function restoreCourse(code) {
  const arr = (CFG.hidden || []).slice();
  const i = arr.indexOf(code);
  if (i >= 0) arr.splice(i, 1);
  CFG.hidden = arr;
  saveCfg();
  renderSchedule();
  renderMe();
  toast('已恢复');
}

// ------------------------------------------------------------------ 小组件

function emptyHTML(title, text, btn, action) {
  return '<div class="empty" style="min-height:44vh">' +
    '<div class="empty-ico"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M12 8v4.5M12 16h.01"/></svg></div>' +
    '<h2>' + esc(title) + '</h2><p>' + esc(text) + '</p>' +
    (btn ? '<button class="btn primary" data-action="' + action + '">' + esc(btn) + '</button>' : '') +
    '</div>';
}

function renderAll() {
  renderSchedule();
  renderStudy();
  renderNotice();
  renderMe();
  if (CUR_PAGE === 'calendar') renderCalendar();
  if (CUR_PAGE === 'settings') renderSettings();
  if (CUR_PAGE === 'times') renderTimes();
}

// ------------------------------------------------------------------ 事件

function bindEvents() {
  document.querySelectorAll('.tab').forEach((b) => {
    b.addEventListener('click', () => switchTab(b.dataset.tab));
  });

  $('prevWeek').addEventListener('click', () => {
    if (CFG.week > 1) { CFG.week--; saveCfg(); renderSchedule(); }
  });
  $('nextWeek').addEventListener('click', () => {
    if (CFG.week < viewTotalWeeks()) { CFG.week++; saveCfg(); renderSchedule(); }
  });
  $('todayBtn').addEventListener('click', () => {
    if (viewingCurrent()) {
      CFG.week = currentWeek();
      CUR_DAY = today0();
    }
    saveCfg();
    renderSchedule();
  });
  $('viewToggle').addEventListener('click', () => {
    CFG.view = CFG.view === 'day' ? 'week' : 'day';
    if (CFG.view === 'day') {
      const r = viewWeekRange(CFG.week || (viewingCurrent() ? currentWeek() : 1));
      const today = today0();
      CUR_DAY = (viewingCurrent() && ymd(today) >= ymd(r.mon) && ymd(today) <= ymd(r.sun)) ? today : r.mon;
    }
    saveCfg();
    renderSchedule();
  });
  $('semesterSelect').addEventListener('change', () => {
    selectSemester($('semesterSelect').value);
  });
  $('backCurrentSem').addEventListener('click', () => {
    const cur = currentSemId();
    if (cur) selectSemester(cur);
  });
  $('weekPick').addEventListener('click', openWeekSheet);
  $('weekClose').addEventListener('click', () => { $('weekSheet').hidden = true; });
  $('weekSettings').addEventListener('click', () => {
    $('weekSheet').hidden = true;
    SETTINGS_BACK = 'schedule';
    openSub('settings');
  });
  $('btnCalendar').addEventListener('click', () => openSub('calendar'));
  $('btnRefreshSchedule').addEventListener('click', () => {
    if (!viewingCurrent()) {
      if (BOUND === false) { showLogin(''); return; }
      loadTimetable(viewedSemId(), { manual: true });
      return;
    }
    doSync();
  });
  $('btnRefreshStudy').addEventListener('click', () => doSync());
  $('btnRefreshNotice').addEventListener('click', () => {
    // 刷新按钮同时拉两条线：公开通知 + 门户通知（后者静默，不弹窗）
    loadNotice(true);
    syncPortalNotices();
  });
  $('goBind1').addEventListener('click', () => {
    const act = $('goBind1').dataset.act || '';
    if (act === 'retrySem' || act === 'reloadSem') {
      if (!viewingCurrent()) { loadTimetable(viewedSemId(), { manual: true }); return; }
    }
    if (act === 'sync') { doSync(); return; }
    if (act === 'bind' || !BOUND) { showLogin(''); return; }
    doSync();
  });
  $('btnAddCourse').addEventListener('click', () => openCourseEdit(null));

  $('weekHead').addEventListener('click', (e) => {
    const b = e.target.closest('.day-head');
    if (!b) return;
    const d = parseYmd(b.dataset.date);
    if (!d) return;
    CUR_DAY = d;
    CFG.view = 'day';
    CFG.week = viewWeekOf(d);
    saveCfg();
    renderSchedule();
  });

  $('weekGrid').addEventListener('click', (e) => {
    const b = e.target.closest('.course-block');
    if (!b) return;
    openCourse(COURSE_INDEX[Number(b.dataset.ci)]);
  });
  $('dayView').addEventListener('click', (e) => {
    const b = e.target.closest('.day-course');
    if (!b) return;
    openCourse(COURSE_INDEX[Number(b.dataset.ci)]);
  });

  $('studySeg').addEventListener('click', (e) => {
    const b = e.target.closest('.seg-btn');
    if (!b) return;
    CFG.studyView = b.dataset.view;
    saveCfg();
    renderStudy();
  });

  $('examChips').addEventListener('click', (e) => {
    const b = e.target.closest('.chip');
    if (!b) return;
    CFG.examSem = b.dataset.sem;
    saveCfg();
    renderExams();
  });
  $('examBody').addEventListener('click', (e) => {
    const retry = e.target.closest('#examRetry');
    if (retry) {
      const sid = CFG.examSem || (DATA && DATA.semesterId) || '';
      delete EXAM_CACHE[sid];
      renderExams();
      return;
    }
    const b = e.target.closest('[data-action]');
    if (!b) return;
    if (b.dataset.action === 'sync') doSync();
    if (b.dataset.action === 'bind') showLogin('');
  });

  $('gradeBody').addEventListener('click', (e) => {
    const b = e.target.closest('.chip[data-term]');
    if (b) {
      CFG.gradeTerm = b.dataset.term;
      saveCfg();
      renderGrades();
      return;
    }
    const a = e.target.closest('[data-action]');
    if (a) {
      if (a.dataset.action === 'sync') doSync();
      if (a.dataset.action === 'bind') showLogin('');
    }
  });
  $('creditBody').addEventListener('click', (e) => {
    const a = e.target.closest('[data-action]');
    if (!a) return;
    if (a.dataset.action === 'sync') doSync();
    if (a.dataset.action === 'bind') showLogin('');
  });

  $('noticeBody').addEventListener('click', (e) => {
    const retry = e.target.closest('#noticeRetry');
    if (retry) { loadNotice(true); return; }
    const a = e.target.closest('[data-action="notice"]');
    if (a) { loadNotice(true); return; }
    const allBtn = e.target.closest('[data-action="notice-all"]');
    if (allBtn) { NOTICE_ALL = !NOTICE_ALL; loadNotice(true); return; }
    if (e.target.closest('[data-action="portal"]')) { openPortalNotices(); return; }
    const p = e.target.closest('[data-portal]');
    if (p) { openPortal(p.dataset.portal); return; }
    const b = e.target.closest('.notice-row');
    if (!b) return;
    const url = b.dataset.url;
    if (!url) return;
    const w = window.open(url, '_blank', 'noopener');
    if (!w) toast('浏览器拦了新窗口，长按链接复制到浏览器打开', 4200);
  });

  $('meBody').addEventListener('click', (e) => {
    const ec = e.target.closest('[data-editcustom]');
    if (ec) {
      const c = customCourses()[Number(ec.dataset.editcustom)];
      if (c) openCourseEdit(c);
      return;
    }
    const r = e.target.closest('[data-restore]');
    if (r) { restoreCourse(r.dataset.restore); return; }
    const a = e.target.closest('[data-action]');
    if (!a) return;
    const act = a.dataset.action;
    if (act === 'sync') doSync();
    if (act === 'bind') showLogin('');
    if (act === 'unbind') doUnbind();
    if (act === 'settings') { SETTINGS_BACK = 'me'; openSub('settings'); }
    if (act === 'times') openSub('times');
    if (act === 'checkupdate') checkUpdate(true);
    if (act === 'download') {
      // 新版本卡上的「去下载」：交给系统浏览器下载 APK，装不装由用户在系统里确认
      const v = (CFG.update && CFG.update.latest) || APP_VERSION;
      window.open(apkUrl(v));
    }
    if (act === 'releasepage') window.open(RELEASE_PAGE);
  });

  $('calendarBody').addEventListener('click', (e) => {
    const a = e.target.closest('[data-action]');
    if (a) { if (a.dataset.action === 'bind') showLogin(''); return; }
    const b = e.target.closest('.calendar-row');
    if (!b) return;
    CFG.week = Number(b.dataset.week);
    CUR_DAY = viewWeekRange(CFG.week).mon;
    saveCfg();
    switchTab('schedule');
  });

  $('settingsBody').addEventListener('click', (e) => {
    if (e.target.id === 'saveSettings') saveSettings();
    if (e.target.id === 'resetSettings') resetSettings();
  });
  $('timesBody').addEventListener('click', (e) => {
    if (e.target.id === 'saveTimes') saveTimes();
    if (e.target.id === 'resetTimes') resetTimes();
  });

  $('calBack').addEventListener('click', () => switchTab('schedule'));
  $('settingsBack').addEventListener('click', () => switchTab(SETTINGS_BACK || 'me'));
  $('timesBack').addEventListener('click', () => switchTab('me'));

  $('loginClose').addEventListener('click', hideLogin);
  $('btnLogin').addEventListener('click', doBind);
  $('loginPass').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') doBind();
  });
  $('togglePass').addEventListener('click', (e) => {
    e.preventDefault();
    const el = $('loginPass');
    const show = el.type === 'password';
    el.type = show ? 'text' : 'password';
    const b = $('togglePass');
    b.setAttribute('aria-pressed', show ? 'true' : 'false');
    b.setAttribute('aria-label', show ? '隐藏密码' : '显示密码');
  });
  $('courseClose').addEventListener('click', () => { $('courseSheet').hidden = true; });
  $('courseBody').addEventListener('click', (e) => {
    if (e.target.id === 'btnHideCourse') toggleHideCourse();
    if (e.target.id === 'btnEditCustom') openCourseEdit(COURSE_SEL);
    if (e.target.id === 'btnDelCustom') deleteCustomCourse();
  });

  $('courseEditClose').addEventListener('click', () => {
    EDIT_CUST = null;
    $('courseEditSheet').hidden = true;
  });
  $('ceSave').addEventListener('click', saveCustomCourse);
  $('ceSlots').addEventListener('click', (e) => {
    const button = e.target.closest('button[data-day]');
    if (!button) return;
    button.setAttribute('aria-pressed', button.getAttribute('aria-pressed') !== 'true');
    updateSlotSummary();
  });
  $('ceClearSlots').addEventListener('click', () => {
    $('ceSlots').querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', 'false'));
    updateSlotSummary();
  });
  $('ceWeeks').addEventListener('click', (e) => {
    const b = e.target.closest('.week-cell');
    if (b) b.classList.toggle('on');
  });
  $('ceQuick').addEventListener('click', (e) => {
    const q = e.target.closest('[data-q]');
    if (!q) return;
    const n = viewTotalWeeks();
    let sel = [];
    if (q.dataset.q === 'all') for (let w = 1; w <= n; w++) sel.push(w);
    if (q.dataset.q === 'odd') for (let w = 1; w <= n; w += 2) sel.push(w);
    if (q.dataset.q === 'even') for (let w = 2; w <= n; w += 2) sel.push(w);
    renderCeWeeks(sel);
  });

  document.querySelectorAll('.sheet-back').forEach((back) => {
    back.addEventListener('click', (e) => {
      if (e.target === back) back.hidden = true;
    });
  });
}

function openWeekSheet() {
  const n = viewTotalWeeks();
  const now = viewingCurrent() ? currentWeek() : 0;
  let html = '';
  for (let w = 1; w <= n; w++) {
    html += '<button class="week-cell' + (w === CFG.week ? ' on' : '') +
      (w === now ? ' now' : '') + '" data-week="' + w + '">第 ' + w + ' 周</button>';
  }
  $('weekPicker').innerHTML = html;
  $('weekPicker').onclick = (e) => {
    const b = e.target.closest('.week-cell');
    if (!b) return;
    CFG.week = Number(b.dataset.week);
    saveCfg();
    $('weekSheet').hidden = true;
    renderSchedule();
  };
  $('weekSheet').hidden = false;
}

// 安卓返回键（以后打包 APK 用）：先关浮层，再回 tab，最后才退出
window.appBack = function () {
  if (!$('loginSheet').hidden) { hideLogin(); return true; }
  if (!$('courseEditSheet').hidden) {
    EDIT_CUST = null;
    $('courseEditSheet').hidden = true;
    return true;
  }
  if (!$('courseSheet').hidden) { $('courseSheet').hidden = true; return true; }
  if (!$('weekSheet').hidden) { $('weekSheet').hidden = true; return true; }
  if (CUR_PAGE === 'settings') { switchTab(SETTINGS_BACK || 'me'); return true; }
  if (SUBPAGES.includes(CUR_PAGE)) { switchTab(SUB_PARENT[CUR_PAGE]); return true; }
  if (CUR_PAGE !== 'schedule') { switchTab('schedule'); return true; }
  return false;
};

// ------------------------------------------------------------------ 启动

// 旧版把推算日期和教务返回的周数也写入设置。只清除与旧默认值一致的项。
function migrateCalendar() {
  if (CFG.calendarVersion) return;
  if (DATA) {
    const base = semesterBase(DATA.semester);
    if (base && CFG.startDate === ymd(mondayAfter(base))) CFG.startDate = '';
    if (Number(CFG.totalWeeks) === Number(DATA.totalWeeks)) CFG.totalWeeks = 0;
    CFG.semesterId = DATA.semesterId || DATA.semester || '';
  }
  CFG.calendarVersion = 1;
  CFG.week = currentWeek();
  saveCfg();
}

function boot() {
  migrateCalendar();
  CUR_DAY = today0();
  if (!TOKEN) {
    toast('没有访问凭证：请用电脑启动窗口里那个带 ?k= 的地址打开', 5000);
  }
  bindEvents();
  renderAll();
  // 恢复上次的考试学期；没有就用当前学期
  if (DATA && DATA.semesterId) {
    CFG.examSem = CFG.examSem || DATA.semesterId;
  }
  probeBound().then(async () => {
    renderAll();
    if (BOUND && DATA && DATA.syncedAt &&
        (Date.now() / 1000 - DATA.syncedAt) > 12 * 3600) {
      await doSync({ silent: true });
    }
    // 上次停在往期/未来学期：如果还没缓存、也不在读取中，补读一次
    if (BOUND) ensureViewLoaded();
  });

  // App 内自动检查更新：12 小时最多一次，安静进行，有新版才出提示。
  // 晚 3 秒再查 —— 先让课表同步这种正事跑完，别抢首屏。
  if (IN_APP && (!CFG.update || (Date.now() / 1000 - CFG.update.checkedAt) > 12 * 3600)) {
    setTimeout(() => checkUpdate(false), 3000);
  }

  // 门户通知：启动就静默同步一次（原生那边 10 分钟节流）。
  // 用户不用再自己进门户点「校园信息」，公告页打开就是新的。
  if (IN_APP) setTimeout(() => syncPortalNotices(), 1500);
}

boot();

// 今日概览的倒计时每分钟刷新一次。只在课表页可见时才动 DOM，
// 其它页上空转，省电也省渲染。
setInterval(() => {
  if (CUR_PAGE === 'schedule') renderTodayBar();
}, 60000);
