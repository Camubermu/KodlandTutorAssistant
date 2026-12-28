// Reglas de retención (periodos, ventanas y mínimo de clases con el tutor).
// Son las mismas del portal TL: si cambian allá, cambiar RETENTION_RULES aquí.
// Este archivo no toca la página ni la red: solo calcula.

// s = primera lección del periodo · c = lección de cierre · w = ventana [desde, hasta]
// min = lecciones que el estudiante debe llevar en el grupo con el tutor
const RETENTION_RULES = {
  32: { min: 3, periods: [{ n: 1, s: 1, c: 10, w: [1, 6] }, { n: 2, s: 11, c: 18, w: [11, 13] }, { n: 3, s: 19, c: 32, w: [19, 25] }] },
  40: { min: 4, periods: [{ n: 1, s: 1, c: 13, w: [1, 8] }, { n: 2, s: 14, c: 25, w: [14, 18] }, { n: 3, s: 26, c: 40, w: [26, 34] }] },
  64: { min: 7, periods: [{ n: 1, s: 1, c: 20, w: [1, 11] }, { n: 2, s: 21, c: 40, w: [21, 31] }, { n: 3, s: 41, c: 64, w: [41, 52] }] },
  80: { min: 8, periods: [{ n: 1, s: 1, c: 26, w: [1, 14] }, { n: 2, s: 27, c: 60, w: [27, 40] }, { n: 3, s: 61, c: 80, w: [61, 70] }] }
};
// Asistencia en BO: 2 asistió · 1 faltó con motivo · 0 faltó · 9 no estaba en el grupo.
// Faltar no saca del grupo: 0, 1 y 2 cuentan como «estar en el grupo».
// Cualquier otro valor en una clase ya dada es «sin marcar» (azul en BO).
const RETENTION_IN_GROUP = new Set([0, 1, 2]);
const RETENTION_UNMARKED_AFTER_MS = 3 * 3600e3; // margen para que se marque sola
// La evaluación del tutor va al menos 72 h antes de que se cumplan las dos condiciones.
const RETENTION_EVALUATION_LEAD_MS = 72 * 3600e3;
// Con este número de clases o menos hasta el cierre, un saldo que no alcanza es urgente.
const RETENTION_BALANCE_URGENT_CLASSES = 4;

function retentionParseBalance(value) {
  const match = /-?\d+/.exec(String(value ?? ''));
  return match ? Number(match[0]) : null;
}

function retentionNormalizeLessons(schedule) {
  return (Array.isArray(schedule) ? schedule : [])
    .map(l => ({ n: l.lesson_number, t: Date.parse(l.timetable_time), tid: l.teacher_id ?? null }))
    .filter(l => l.n && !Number.isNaN(l.t))
    .sort((a, b) => a.n - b.n);
}

function retentionCourseLength(courseTitle, lessons) {
  const match = /\[(\d+)\s*L\]/i.exec(courseTitle || '');
  return match ? Number(match[1]) : Math.max(0, ...lessons.map(l => l.n));
}

// Tutor actual: el que más se repite en las próximas 3 clases (así un
// reemplazo de un solo día no cambia el resultado); si no quedan, en las últimas 3.
function retentionCurrentTutorId(lessons, now) {
  const future = lessons.filter(l => l.t > now && l.tid != null).slice(0, 3);
  const sample = future.length ? future : lessons.filter(l => l.tid != null).slice(-3);
  const counts = new Map();
  for (const l of sample) counts.set(l.tid, (counts.get(l.tid) || 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

// Etapa del estudiante según sus primeras clases en el grupo. Se mide desde SU
// primera clase, no desde la L1: así también sirve para quien entra después.
function retentionEarlyStage(history) {
  if (!history.length) return 'starts';
  const missed = history.filter(h => !h.attended).length;
  const last = history[history.length - 1];
  if (!last.attended) {
    if (history.length >= 2 && !history[history.length - 2].attended) return 'missedTwice';
    if (history.length === 1) return 'missedFirst';
    return missed > 1 ? 'missedAgain' : 'missedOnce';
  }
  return missed ? 'cameBack' : 'fine';
}

function retentionEvaluateStudent(student, ctx) {
  const { lessons, period, min, tutorId, now, groupUnmarked = new Set() } = ctx;
  const info = student.main_info;
  const att = {};
  for (const m of student.progress_info || []) {
    for (const l of m.lessons_data || []) att[l.lesson_number] = l.attendance_status;
  }
  const wasIn = l => l.t <= now && RETENTION_IN_GROUP.has(att[l.n]);
  const inWindow = l => l.n >= period.w[0] && l.n <= period.w[1];

  // Fecha y lección en que un tutor cumple las dos condiciones con este estudiante
  const conditionsWith = tid => {
    const mine = lessons.filter(l => l.n <= period.c && l.tid === tid && wasIn(l));
    const nth = mine[min - 1] || null;
    const win = lessons.find(l => inWindow(l) && wasIn(l)) || null;
    return { mine: mine.length, nth, win, met: nth && win ? (nth.t >= win.t ? nth : win) : null };
  };

  const cond = conditionsWith(tutorId);
  const status = info.status || 'active';
  const blocked = status === 'blocked';
  const isOut = status !== 'active' && !blocked;
  const past = lessons.filter(wasIn);
  const future = lessons.filter(l => l.t > now && l.n <= period.c);
  const balance = retentionParseBalance(info.balance);

  // Clases dadas sin asistencia marcada. Un 9 suele ser «no estaba en el grupo»,
  // salvo que nadie del grupo tenga marca ese día (groupUnmarked).
  const given = lessons.filter(l => l.t <= now - RETENTION_UNMARKED_AFTER_MS);
  const lastGiven = given[given.length - 1];
  const unmarked = given.filter(l => !RETENTION_IN_GROUP.has(att[l.n]) && (att[l.n] !== 9 || groupUnmarked.has(l.n)));

  let missedInRow = 0;
  for (let i = past.length - 1; i >= 0 && att[past[i].n] !== 2; i--) missedInRow++;
  const attended = past.filter(l => att[l.n] === 2);
  const lastFour = past.slice(-4);

  const out = {
    id: String(info.student_id),
    name: info.full_name || `ID ${info.student_id}`,
    status, isOut, balance,
    withTutor: cond.mine,
    minMissing: Math.max(0, min - cond.mine),
    windowTouched: !!cond.win,
    windowLesson: cond.win ? cond.win.n : null,
    classesToWindow: null,
    met: !!cond.met, metLesson: cond.met ? cond.met.n : null, metAt: cond.met ? cond.met.t : null,
    classesToMeet: cond.met ? 0 : null, meetLesson: null, meetAt: null, evaluateBefore: null,
    missedInRow,
    missedLastFour: lastFour.filter(l => att[l.n] !== 2).length,
    lastAttended: attended.length ? attended[attended.length - 1].t : null,
    classesToClose: future.length,
    balanceMissing: 0, runsOutLesson: null, runsOutAt: null,
    reasons: [], level: 'ok', outcome: null, early: null, history: [],
    attendedLessons: attended.map(l => l.n), unmarked: unmarked.map(l => l.n)
  };

  if (isOut) {
    // Si salió, el 0 es del tutor con el que salió, siempre que cumpla con él las
    // condiciones; si no las cumple, de los tutores anteriores que sí las cumplen.
    const lastTid = past.length ? past[past.length - 1].tid : null;
    const leftWithOther = lastTid !== tutorId && lastTid != null && conditionsWith(lastTid).met;
    out.outcome = cond.met && !leftWithOther ? 'lost' : 'gone';
    out.level = out.outcome === 'lost' ? 'lost' : 'none';
    return out;
  }

  if (!cond.met) {
    // Proyección: cuándo cumpliría las dos si sigue en el grupo
    const futureMine = future.filter(l => l.tid === tutorId);
    // Las clases sin marcar se dan por contadas: la fecha límite sale más temprana, nunca más tarde
    const pendingMine = unmarked.filter(l => l.tid === tutorId && l.n <= period.c).length;
    const nth = cond.nth || futureMine[Math.max(0, min - cond.mine - pendingMine - 1)] || null;
    const win = cond.win || (unmarked.some(inWindow) && future[0]) || future.find(inWindow) || null;
    if (!cond.win && win && inWindow(win)) out.classesToWindow = future.indexOf(win) + 1;
    if (nth && win) {
      const meet = nth.t >= win.t ? nth : win;
      out.meetLesson = meet.n;
      out.meetAt = meet.t;
      out.classesToMeet = future.indexOf(meet) + 1;
      out.evaluateBefore = meet.t - RETENTION_EVALUATION_LEAD_MS;
    }
  }
  out.outcome = cond.met ? 'counts' : (out.meetLesson ? 'willCount' : 'wontCount');

  // Saldo hasta el cierre: cada clase que falta gasta una. Solo importa para la
  // retención si el estudiante cuenta o va a contar en este periodo.
  if (balance != null && balance < future.length && out.outcome !== 'wontCount') {
    out.balanceMissing = future.length - balance;
    const uncovered = future[Math.max(0, balance)];
    out.runsOutLesson = uncovered.n;
    out.runsOutAt = uncovered.t;
  }

  // Primeras clases en el Periodo 1: todavía se puede evitar que cuente.
  if (period.n === 1 && !cond.met && out.outcome === 'willCount') {
    out.early = unmarked.length && lastGiven && unmarked[unmarked.length - 1].n === lastGiven.n ? 'unmarked' : retentionEarlyStage(past.map(l => ({ n: l.n, attended: att[l.n] === 2 })));
    out.history = past.map(l => ({ n: l.n, attended: att[l.n] === 2 }));
  }

  const urgent = [], watch = [];
  if (missedInRow >= 2) urgent.push('missedRow');
  else if (missedInRow === 1) watch.push('missedLast');
  if (missedInRow < 2 && out.missedLastFour >= 2) watch.push('missedOften');
  if (unmarked.length) watch.push('unmarked');
  if (blocked) urgent.push('blocked');
  else if (balance != null && balance <= 0) urgent.push('noBalance');
  else if (out.balanceMissing) (future.length <= RETENTION_BALANCE_URGENT_CLASSES ? urgent : watch).push('lowBalance');
  out.reasons = [...urgent, ...watch];
  out.level = urgent.length ? 'urgent' : watch.length ? 'watch' : 'ok';
  return out;
}

// Clases de los últimos 7 días en las que nadie tiene asistencia: BackOffice les
// pone 9 (o vacío) a todos mientras no se registra. Misma regla del portal TL.
function retentionGroupUnmarked(students, lessons, now) {
  const out = new Set();
  for (const l of lessons) {
    if (l.t > now || now - l.t > 7 * 864e5) continue;
    const marks = (Array.isArray(students) ? students : []).flatMap(s => (s?.progress_info || []).flatMap(m => m.lessons_data || []))
      .filter(x => Number(x.lesson_number) === l.n).map(x => x.attendance_status);
    if (marks.length && !marks.some(m => RETENTION_IN_GROUP.has(m))) out.add(l.n);
  }
  return out;
}

// Módulos ya terminados: [{ n, from, to, endedAt }]. Los límites salen de
// BackOffice; si no trae el curso completo, un módulo son 4 lecciones.
function retentionFinishedModules(students, lessons, total, now) {
  let modules = null;
  for (const s of Array.isArray(students) ? students : []) {
    const list = (s?.progress_info || []).map(m => (m.lessons_data || []).map(l => Number(l.lesson_number)).filter(Boolean)).filter(m => m.length);
    if (list.reduce((sum, m) => sum + m.length, 0) >= total) {
      modules = list.map(m => ({ from: Math.min(...m), to: Math.max(...m) })).sort((x, y) => x.from - y.from);
      break;
    }
  }
  if (!modules) modules = Array.from({ length: Math.ceil(total / 4) }, (_, i) => ({ from: i * 4 + 1, to: Math.min(total, i * 4 + 4) }));
  return modules
    .map((m, i) => ({ n: i + 1, ...m, endedAt: lessons.find(l => l.n === m.to)?.t ?? null }))
    .filter(m => m.endedAt != null && m.endedAt <= now);
}

function evaluateGroupRetention({ schedule, students, courseTitle = '', now = Date.now() }) {
  const lessons = retentionNormalizeLessons(schedule);
  if (!lessons.length) return { state: 'noSchedule' };
  const total = retentionCourseLength(courseTitle, lessons);
  const rule = RETENTION_RULES[total];
  if (!rule) return { state: 'noRule', total };
  const next = lessons.find(l => l.t > now);
  if (!next) return { state: 'finished', total };
  const period = rule.periods.find(p => next.n >= p.s && next.n <= p.c);
  const tutorId = retentionCurrentTutorId(lessons, now);
  if (!period || tutorId == null) return { state: 'noSchedule' };

  const close = lessons.find(l => l.n === period.c) || null;
  const [w0, w1] = period.w;
  const groupUnmarked = retentionGroupUnmarked(students, lessons, now);
  const order = { urgent: 0, watch: 1, lost: 2, ok: 3, none: 4 };
  const rows = (Array.isArray(students) ? students : [])
    .filter(s => s && s.main_info && s.main_info.student_id)
    .map(s => retentionEvaluateStudent(s, { lessons, period, min: rule.min, tutorId, now, groupUnmarked }))
    .sort((a, b) => order[a.level] - order[b.level] || a.name.localeCompare(b.name));

  return {
    state: 'ok', total, min: rule.min, period, tutorId,
    nextLesson: next.n, nextAt: next.t, finishedModules: retentionFinishedModules(students, lessons, total, now),
    closeAt: close ? close.t : null,
    classesToClose: lessons.filter(l => l.t > now && l.n <= period.c).length,
    window: next.n <= w1 ? { open: true, left: w1 - next.n + 1 } : { open: false, left: 0 },
    students: rows
  };
}

// ¿El tutor reportó a tiempo a un estudiante que le cuenta o le va a contar?
// Mismas reglas del portal TL: solo valen las evaluaciones del propio tutor en
// este grupo, y «a tiempo» es al menos 72 h antes de cumplirse las dos condiciones.
const RETENTION_REQUEST_KINDS = new Set(['NO_CONNECTION_WITH_STUDENT', 'CANCEL_OR_REFUND', 'STUDY_PAUSE', 'CHANGE_COURSE']);
const RETENTION_REQUEST_TEXT = /no asist|inasist|no ingres|no se conect|no respond|sin respuesta|no contest|ausen|falt[aoó]|abandon|dej[oó] de|no ha vuelto|retir|expuls|sacar|dar de baja|desert|no vuelve|no regres|pausa|reembols|mover(lo|la)?\b|traslad|transfer|cambi\w*\s+(\w+\s+){0,3}(curso|grupo|horario|nivel|tutor)|chang\w*\s+(\w+\s+){0,3}(course|group|schedule|level|tutor)|absent|not attend|no[- ]show|refund|expel|remove|drop(ped)? out/i;

function retentionNameKey(name) {
  return String(name || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .split(/\s+/).filter(Boolean).sort().join(' ');
}

function classifyTutorEvaluations(comments, { groupId, tutorId, tutorName, countsAt }) {
  const own = (Array.isArray(comments) ? comments : [])
    .filter(c => c && String(c.student_group_id) === String(groupId))
    .filter(c => String(c.author) === String(tutorId) || (tutorName && retentionNameKey(c.author_name) === retentionNameKey(tutorName)))
    .map(c => ({
      at: Date.parse(c.time), kind: c.problem_kind || null, text: String(c.text || '').replace(/\s+/g, ' ').trim(),
      asks: RETENTION_REQUEST_KINDS.has(c.problem_kind) || RETENTION_REQUEST_TEXT.test(c.text || '')
    }))
    .filter(c => !Number.isNaN(c.at))
    .sort((a, b) => a.at - b.at);
  if (!own.length || !countsAt) return { verdict: 'none', evaluation: null };
  const onTime = own.filter(c => c.at <= countsAt - RETENTION_EVALUATION_LEAD_MS);
  const asked = onTime.find(c => c.asks);
  if (asked) return { verdict: 'claim', evaluation: asked };
  const tight = own.find(c => c.at < countsAt && !onTime.includes(c));
  if (tight) return { verdict: 'tight', evaluation: tight };
  if (onTime.length) return { verdict: 'noRequest', evaluation: onTime[onTime.length - 1] };
  return { verdict: 'late', evaluation: own[0] };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { evaluateGroupRetention, retentionFinishedModules, classifyTutorEvaluations, retentionEvaluateStudent, RETENTION_RULES };
}
