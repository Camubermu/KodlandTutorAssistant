// Panel de retención en la página de grupo: botón con resumen en la barra,
// marca junto al nombre de cada estudiante y ventana con el detalle y qué hacer.
// El cálculo está en retention-rules.js.
//
// Red: dos lecturas (GET) por grupo, y solo del grupo que el tutor tiene abierto
// (el ID sale de la URL). Si a alguien no le alcanza el saldo, una más: el perfil
// del tutor de ese grupo, para saber quién es su TL. Al abrir el detalle, una por
// cada estudiante en rojo, de a una, para leer sus evaluaciones de tutor.
// Nunca sin token, y solo después de que BackOffice haya
// respondido bien la información general de ese mismo grupo. Si algo falla, no
// reintenta solo. Una versión anterior pedía un grupo ajeno y se asoció con
// cierres de sesión: no volver a poner IDs fijos ni consultas en bucle aquí.
(function () {
  const CACHE_MS = 10 * 60 * 1000;
  const BUTTON_ID = 'kodland-retention-button';
  const MODAL_ID = 'kodland-retention-modal';
  const results = new Map();   // groupId -> { at, data } | { at, error }
  const inFlight = new Map();
  let shownGroup = null;
  const CHIP_MARK = { urgent: '!!', watch: '!', ok: '✓', lost: '✕', none: '–' };

  const TEXT = {
    es: {
      loading: '📉 Retención…', error: '📉 Retención: no disponible', title: 'Retención del grupo', refresh: 'Actualizar',
      button: (p, n, r, b) => `📉 P${p} cierra en ${n} ${n === 1 ? 'clase' : 'clases'}${r ? ` · ${r} en riesgo` : ''}${b ? ` · ${b} sin saldo suficiente` : ''}`,
      noRule: t => `Este curso tiene ${t} lecciones y no hay regla de periodos para ese largo.`,
      finished: 'El grupo ya dio todas sus clases.', noSchedule: 'No encontré el horario del grupo.',
      noToken: 'Aún no hay sesión lista. Pulsa Actualizar en unos segundos.',
      denied: 'BackOffice no dio permiso para leer este grupo. Recarga la página.', failed: 'No pude leer los datos del grupo. Pulsa Actualizar.',
      period: (p, a, b) => `Periodo ${p} (L${a}–L${b})`, next: n => `Próxima clase: L${n}`,
      close: (c, d, n) => `Cierra en la L${c}${d ? `, el ${d}` : ''}: ${n === 1 ? 'falta 1 clase' : `faltan ${n} clases`}`,
      winOpen: (a, b, n) => `Ventana L${a}–L${b}: ${n === 1 ? 'queda 1 clase' : `quedan ${n} clases`}`, winClosed: (a, b) => `Ventana L${a}–L${b}: ya pasó`,
      rule: m => `Un estudiante te cuenta cuando cumple las dos condiciones: ${m} clases en el grupo contigo y haber estado en alguna clase de la ventana. Las faltas también cuentan como clases en el grupo.`,
      cols: ['Estudiante', 'Clases contigo', 'Ventana', '¿Te cuenta?', 'Saldo hasta el cierre', 'Asistencia', 'Qué hacer'],
      minOk: 'Cumplida', minMissing: n => n === 1 ? 'Falta 1' : `Faltan ${n}`,
      touched: n => `Tocada en la L${n}`, touchIn: n => n === 1 ? 'La toca en la próxima clase' : `La toca en ${n} clases`, noTouch: 'No la alcanza',
      counts: n => `Sí, desde la L${n}`, willCount: (n, l) => n === 1 ? `Desde la próxima clase (L${l})` : `En ${n} clases (L${l})`, wontCount: 'No en este periodo',
      lost: 'Salió: te restará al cierre', gone: 'Salió: no te cuenta',
      last: d => `Última: ${d}`, never: 'Aún no asiste',
      bal: (b, n) => `Tiene ${b}, necesita ${n}`, balOk: 'Le alcanza', balMissing: (n, l) => `Le ${n === 1 ? 'falta 1' : `faltan ${n}`}: sin saldo desde la L${l}`, balUnknown: 'BackOffice no muestra el saldo',
      balAllOk: n => n === 1 ? 'Saldo: a todos les alcanza para la clase que falta.' : `Saldo: a todos les alcanza para las ${n} clases que faltan.`,
      balTitle: 'Saldo: no les alcanza hasta el cierre', balWhy: 'Si llegan al cierre sin saldo, el sistema los puede contar como abandono. Pídele a CS que lo revise antes.',
      balLine: s => `${s.name}: tiene ${s.balance} y necesita ${s.classesToClose}. Se queda sin saldo desde la L${s.runsOutLesson}.`,
      copyCs: 'Copiar mensaje para CS', copied: 'Copiado', copyFail: 'No se pudo copiar',
      csNoTl: '(escribe tu TL)',
      evTitle: '¿Lo reportaste antes de que te contara?', evLoading: 'Revisando tus evaluaciones de tutor…', evFailed: 'No pude leer las evaluaciones de tutor. Pulsa Actualizar.',
      kind: { NO_CONNECTION_WITH_STUDENT: 'sin conexión con el estudiante', CANCEL_OR_REFUND: 'cancelación o reembolso', STUDY_PAUSE: 'pausa', CHANGE_COURSE: 'cambio de curso' },
      ev: {
        claim: (s, ev) => `sí. Lo reportaste el ${day(ev.at)}${TEXT.es.kind[ev.kind] ? ` (${TEXT.es.kind[ev.kind]})` : ''}. ${s.met ? `Empezó a contarte el ${day(s.metAt)}, así que CS tuvo más de 72 horas para actuar. ${s.outcome === 'lost' ? 'Puedes pedir que no te reste.' : 'Si se va, puedes pedir que no te reste.'}` : `Te contará desde el ${day(s.meetAt)}: CS todavía puede actuar.`}`,
        tight: (s, ev) => `lo reportaste el ${day(ev.at)}, antes de que te contara, pero con menos de 72 horas. CS puede no aceptarlo.`,
        noRequest: (s, ev) => `tienes una evaluación del ${day(ev.at)}, a tiempo, pero no parece pedir un cambio ni avisar de un problema. Revísala.`,
        late: (s, ev) => `tu evaluación es del ${day(ev.at)}, cuando ya te contaba (desde el ${day(s.metAt || s.meetAt)}).`,
        none: () => 'no hay evaluación tuya en este grupo.'
      },
      claimMessage: (s, d, c) => `Prioridad: Alta, Urgente
Tipo de solicitud: ${s.met ? 'Revisión de abandono en la retención del tutor' : 'Solicitud de tutor sin resolver'}
BO ESTUDIANTE: ${c.link}
Motivo: Reporté a ${s.name}, del grupo ${c.group}, en una evaluación de tutor el ${day(s.evaluation.evaluation.at)}${TEXT.es.kind[s.evaluation.evaluation.kind] ? ` (${TEXT.es.kind[s.evaluation.evaluation.kind]})` : ''}. ${s.met ? `Cumplió las dos condiciones de retención el ${day(s.metAt)}, más de 72 horas después, y ${s.outcome === 'lost' ? `contará como abandono al cierre del Periodo ${d.period.n}` : `si se va, contará como abandono en el Periodo ${d.period.n}`}${d.closeAt ? ` (${day(d.closeAt)})` : ''}. ¿Pueden revisar qué pasó con esa solicitud y si corresponde que no me cuente?` : `Va a cumplir las dos condiciones de retención el ${day(s.meetAt)}. ¿Pueden resolver la solicitud antes de esa fecha?`}
TL: ${c.tl}
Tags CS: ${c.tags}`,
      // Plantilla de solicitudes a CS: un mensaje por estudiante.
      csMessage: (s, d, c) => `Prioridad: ${s.level === 'urgent' ? 'Alta, Urgente' : 'Alta'}
Tipo de solicitud: Revisión del saldo del alumno
BO ESTUDIANTE: ${c.link}
Motivo: A ${s.name}, del grupo ${c.group}, no le alcanza el saldo para llegar al cierre del Periodo ${d.period.n}. Tiene ${s.balance} y necesita ${s.classesToClose}: ${s.balanceMissing === 1 ? 'le falta 1 clase' : `le faltan ${s.balanceMissing} clases`}. Se queda sin saldo desde la L${s.runsOutLesson} (${day(s.runsOutAt)}) y el grupo cierra en la L${d.period.c}${d.closeAt ? ` (${day(d.closeAt)})` : ''}. Si llega sin saldo, puede contar como abandono. ¿Pueden revisarlo antes de esa clase? Si es un error, por favor agréguenle el saldo que falta. Si es un pago pendiente, avísenme.
TL: ${c.tl}
Tags CS: ${c.tags}`,
      reason: { unmarked: s => `Asistencia sin marcar: ${s.unmarked.map(n => `L${n}`).join(', ')}`, missedRow: s => `Faltó a las últimas ${s.missedInRow} clases`, missedLast: () => 'Faltó a la última clase', missedOften: s => `Faltó a ${s.missedLastFour} de sus últimas 4 clases`, blocked: () => 'Está bloqueado', noBalance: () => 'No tiene saldo', lowBalance: s => `Le ${s.balanceMissing === 1 ? 'falta 1 clase' : `faltan ${s.balanceMissing} clases`} de saldo para el cierre` },
      todo: {
        unmarked: s => `Confirma si asistió a la ${s.unmarked.map(n => `L${n}`).join(', ')}: en BackOffice quedó sin marcar.`,
        family: 'Escríbele hoy a la familia y pregunta qué pasa.', familySoft: 'Pregunta a la familia si vendrá a la próxima clase.', cs: 'Pide a CS que revise el saldo.',
        evalBefore: d => `Haz la evaluación de tutor antes del ${d}.`, evalLate: 'Haz la evaluación de tutor hoy: ya faltan menos de 72 horas para que te cuente.',
        keep: n => n === 1 ? 'Debe seguir en el grupo en la próxima clase, la de cierre.' : `Debe seguir en el grupo ${n} clases más.`, lost: 'Avisa a tu TL si crees que no debe contarte.', claim: 'Pide a CS que revise el caso: lo reportaste a tiempo.', askCs: d => `Pide a CS que resuelva tu solicitud antes del ${d}.`, ok: 'Va bien.'
      },
      early: {
        title: 'Primeras clases: aún se puede evitar que te cuenten',
        before: d => `La primera clase es el ${d}. Antes de ese día:`,
        steps: { 'kodland-broadcast-group-welcome': 'Bienvenida al grupo', 'kodland-broadcast-first-class': 'Aviso de primera clase' },
        used: (name, d) => `✅ «${name}»: usaste el botón el ${d}.`, notUsed: name => `⬜ «${name}»: aún no usas el botón en este navegador.`,
        link: '✅ El grupo tiene link de WhatsApp.', noLink: '⬜ Falta el link de WhatsApp del grupo.',
        allFine: 'Nadie ha faltado en sus primeras clases.', deadline: (l, d) => `Te cuenta desde la L${l} (${d}).`,
        attended: 'asistió', missed: 'faltó',
        stage: { unmarked: 'tiene la última clase sin marcar', missedFirst: 'faltó a su primera clase', missedOnce: 'faltó por primera vez', missedAgain: 'volvió a faltar', missedTwice: 'faltó a dos clases seguidas', cameBack: 'ya volvió, pero perdió una clase' },
        ifMissed: 'Si faltó, escríbele hoy a la familia y ofrécele una clase extra.',
        todo: {
          missedFirst: ['Escríbele hoy a la familia.', 'Si responde, ofrécele una clase extra para recuperarla.', 'Si no responde, ten lista la evaluación de tutor: hazla si falta a la próxima.'],
          missedOnce: ['Escríbele a la familia y envíale la grabación (🎥).', 'Si la necesita, ofrécele una clase extra.'],
          missedAgain: ['Ya había faltado antes. Pregunta a la familia si va a continuar.', 'Envíale la grabación (🎥) u ofrécele una clase extra.'],
          cameBack: ['Envíale la grabación (🎥) u ofrécele una clase extra para ponerse al día.']
        },
        evaluate: d => `Haz la evaluación de tutor antes del ${d} y pide que lo saquen del grupo si no va a continuar.`,
        evaluateLate: 'Haz la evaluación de tutor hoy: faltan menos de 72 horas para que te cuente.',
        reported: (d, l, x) => `Ya hiciste la evaluación (${d}). Falta que CS lo saque antes de la L${l} (${x}): insiste hoy.`,
        reportedTight: (d, l, x) => `Ya hiciste la evaluación (${d}), pero con menos de 72 horas. Insiste con CS para que actúe antes de la L${l} (${x}).`,
        check: d => `Tienes una evaluación del ${d}, pero no parece pedir que lo saquen. Revísala.`
      },
      report: {
        title: m => `Reporte del módulo ${m.n} para las familias`, why: m => `El grupo ya terminó el módulo ${m.n} (L${m.to}). Envíale a cada familia su reporte.`,
        done: d => `usaste el botón del reporte el ${d}.`, pending: 'pendiente.', make: 'Hacer reporte',
        allDone: n => `✅ Usaste el botón del reporte con ${n === 1 ? 'el estudiante' : `los ${n} estudiantes`}.`,
        history: 'Módulos anteriores:', notRecorded: 'sin registro',
        note: 'Se registra al generar el reporte y abrirse WhatsApp, solo en este navegador. No confirma que lo hayas enviado.',
        short: (n, m) => n === 1 ? `1 reporte M${m} pendiente` : `${n} reportes M${m} pendientes`
      },
      offer: 'Ofrecer clase extra',
      offerMessage: (name, tutor, course) => `¡Hola! Soy ${tutor}, de Kodland. ${name || 'Tu hijo/a'} se perdió una clase${course ? ` de ${course}` : ''} y no queremos que se atrase. ¿Les gustaría que coordinemos una clase extra para recuperarla? Cuéntenme qué días y horarios les quedan bien. 😊`,
      write: 'Escribir a la familia', noPhone: 'No hay teléfono de este estudiante.',
      chip: { counts: (p, n) => `P${p}: ya te cuenta, cierra en ${n}`, willCount: (p, n) => `P${p}: te cuenta en ${n} ${n === 1 ? 'clase' : 'clases'}`, wontCount: p => `P${p}: no te cuenta`, lost: p => `P${p}: te restará`, gone: p => `P${p}: no te cuenta` },
      note: 'Cálculo con las reglas del portal TL. El número oficial es el de BackOffice. Si alguien salió hacia otro grupo, aquí no se ve.'
    },
    en: {
      loading: '📉 Retention…', error: '📉 Retention: unavailable', title: 'Group retention', refresh: 'Refresh',
      button: (p, n, r, b) => `📉 P${p} closes in ${n} ${n === 1 ? 'class' : 'classes'}${r ? ` · ${r} at risk` : ''}${b ? ` · ${b} short of balance` : ''}`,
      noRule: t => `This course has ${t} lessons and there is no period rule for that length.`,
      finished: 'This group has finished all its classes.', noSchedule: 'I could not find the group schedule.',
      noToken: 'The session is not ready yet. Press Refresh in a few seconds.',
      denied: 'BackOffice did not allow reading this group. Reload the page.', failed: 'I could not read the group data. Press Refresh.',
      period: (p, a, b) => `Period ${p} (L${a}–L${b})`, next: n => `Next class: L${n}`,
      close: (c, d, n) => `Closes at L${c}${d ? `, on ${d}` : ''}: ${n} ${n === 1 ? 'class' : 'classes'} left`,
      winOpen: (a, b, n) => `Window L${a}–L${b}: ${n} ${n === 1 ? 'class' : 'classes'} left`, winClosed: (a, b) => `Window L${a}–L${b}: already passed`,
      rule: m => `A student counts for you once both conditions are met: ${m} classes in the group with you, and being in the group for at least one window class. Absences also count as classes in the group.`,
      cols: ['Student', 'Classes with you', 'Window', 'Counts for you?', 'Balance until the close', 'Attendance', 'What to do'],
      minOk: 'Met', minMissing: n => `${n} to go`,
      touched: n => `Touched at L${n}`, touchIn: n => n === 1 ? 'Touches it next class' : `Touches it in ${n} classes`, noTouch: 'Will not reach it',
      counts: n => `Yes, since L${n}`, willCount: (n, l) => n === 1 ? `From next class (L${l})` : `In ${n} classes (L${l})`, wontCount: 'Not in this period',
      lost: 'Left: will count against you', gone: 'Left: does not count',
      last: d => `Last: ${d}`, never: 'Has not attended yet',
      bal: (b, n) => `Has ${b}, needs ${n}`, balOk: 'Enough', balMissing: (n, l) => `${n} short: no balance from L${l}`, balUnknown: 'BackOffice does not show the balance',
      balAllOk: n => `Balance: everyone has enough for the ${n} remaining ${n === 1 ? 'class' : 'classes'}.`,
      balTitle: 'Balance: not enough to reach the close', balWhy: 'If they reach the close with no balance, the system may count them as a drop. Ask CS to check before then.',
      balLine: s => `${s.name}: has ${s.balance}, needs ${s.classesToClose}. No balance from L${s.runsOutLesson}.`,
      copyCs: 'Copy message for CS', copied: 'Copied', copyFail: 'Could not copy',
      csNoTl: '(enter your TL)',
      evTitle: 'Did you report it before the student counted?', evLoading: 'Checking your tutor evaluations…', evFailed: 'I could not read the tutor evaluations. Press Refresh.',
      kind: { NO_CONNECTION_WITH_STUDENT: 'no contact with the student', CANCEL_OR_REFUND: 'cancellation or refund', STUDY_PAUSE: 'pause', CHANGE_COURSE: 'course change' },
      ev: {
        claim: (s, ev) => `yes. You reported it on ${day(ev.at)}${TEXT.en.kind[ev.kind] ? ` (${TEXT.en.kind[ev.kind]})` : ''}. ${s.met ? `The student started counting on ${day(s.metAt)}, so CS had more than 72 hours to act. ${s.outcome === 'lost' ? 'You can ask for it not to count against you.' : 'If the student leaves, you can ask for it not to count against you.'}` : `The student will count from ${day(s.meetAt)}: CS can still act.`}`,
        tight: (s, ev) => `you reported it on ${day(ev.at)}, before the student counted, but less than 72 hours ahead. CS may not accept it.`,
        noRequest: (s, ev) => `you have an evaluation from ${day(ev.at)}, on time, but it does not seem to ask for a change or flag a problem. Check it.`,
        late: (s, ev) => `your evaluation is from ${day(ev.at)}, when the student already counted (since ${day(s.metAt || s.meetAt)}).`,
        none: () => 'there is no evaluation of yours in this group.'
      },
      claimMessage: (s, d, c) => `Priority: High, Urgent
Request type: ${s.met ? 'Review of a drop in tutor retention' : 'Unresolved tutor request'}
BO STUDENT: ${c.link}
Reason: I reported ${s.name}, from group ${c.group}, in a tutor evaluation on ${day(s.evaluation.evaluation.at)}${TEXT.en.kind[s.evaluation.evaluation.kind] ? ` (${TEXT.en.kind[s.evaluation.evaluation.kind]})` : ''}. ${s.met ? `Both retention conditions were met on ${day(s.metAt)}, more than 72 hours later, and ${s.outcome === 'lost' ? `it will count as a drop when Period ${d.period.n} closes` : `if the student leaves, it will count as a drop in Period ${d.period.n}`}${d.closeAt ? ` (${day(d.closeAt)})` : ''}. Could you check what happened with that request and whether it should not count against me?` : `Both retention conditions will be met on ${day(s.meetAt)}. Could you resolve the request before that date?`}
TL: ${c.tl}
CS tags: ${c.tags}`,
      csMessage: (s, d, c) => `Priority: ${s.level === 'urgent' ? 'High, Urgent' : 'High'}
Request type: Student balance check
BO STUDENT: ${c.link}
Reason: ${s.name}, from group ${c.group}, does not have enough balance to reach the close of Period ${d.period.n}. Has ${s.balance}, needs ${s.classesToClose}: ${s.balanceMissing} short. No balance from L${s.runsOutLesson} (${day(s.runsOutAt)}), and the group closes at L${d.period.c}${d.closeAt ? ` (${day(d.closeAt)})` : ''}. With no balance, this student may count as a drop. Could you check it before that class? If it is an error, please add the missing balance. If it is a pending payment, please let me know.
TL: ${c.tl}
CS tags: ${c.tags}`,
      reason: { unmarked: s => `Attendance not marked: ${s.unmarked.map(n => `L${n}`).join(', ')}`, missedRow: s => `Missed the last ${s.missedInRow} classes`, missedLast: () => 'Missed the last class', missedOften: s => `Missed ${s.missedLastFour} of the last 4 classes`, blocked: () => 'Is blocked', noBalance: () => 'Has no balance', lowBalance: s => `${s.balanceMissing} ${s.balanceMissing === 1 ? 'class' : 'classes'} of balance short for the close` },
      todo: {
        unmarked: s => `Confirm whether the student attended ${s.unmarked.map(n => `L${n}`).join(', ')}: it was not marked in BackOffice.`,
        family: 'Write to the family today and ask what is going on.', familySoft: 'Ask the family if they are coming to the next class.', cs: 'Ask CS to check the balance.',
        evalBefore: d => `Submit the tutor evaluation before ${d}.`, evalLate: 'Submit the tutor evaluation today: less than 72 hours until this student counts.',
        keep: n => n === 1 ? 'Must still be in the group next class, the closing one.' : `Must stay in the group ${n} more classes.`, lost: 'Tell your TL if you think this should not count.', claim: 'Ask CS to review it: you reported it on time.', askCs: d => `Ask CS to resolve your request before ${d}.`, ok: 'Doing well.'
      },
      early: {
        title: 'First classes: you can still keep them from counting',
        before: d => `The first class is on ${d}. Before that day:`,
        steps: { 'kodland-broadcast-group-welcome': 'Group welcome', 'kodland-broadcast-first-class': 'First class notice' },
        used: (name, d) => `✅ "${name}": you used the button on ${d}.`, notUsed: name => `⬜ "${name}": button not used yet in this browser.`,
        link: '✅ The group has a WhatsApp link.', noLink: '⬜ The group WhatsApp link is missing.',
        allFine: 'Nobody has missed their first classes.', deadline: (l, d) => `Counts from L${l} (${d}).`,
        attended: 'attended', missed: 'missed',
        stage: { unmarked: 'has the last class not marked', missedFirst: 'missed their first class', missedOnce: 'missed for the first time', missedAgain: 'missed again', missedTwice: 'missed two classes in a row', cameBack: 'is back, but missed a class' },
        ifMissed: 'If the student missed it, write to the family today and offer an extra class.',
        todo: {
          missedFirst: ['Write to the family today.', 'If they reply, offer an extra class to catch up.', 'If they do not reply, get the tutor evaluation ready: submit it if they miss the next one.'],
          missedOnce: ['Write to the family and send the recording (🎥).', 'If needed, offer an extra class.'],
          missedAgain: ['They had missed before. Ask the family if they are going to continue.', 'Send the recording (🎥) or offer an extra class.'],
          cameBack: ['Send the recording (🎥) or offer an extra class to catch up.']
        },
        evaluate: d => `Submit the tutor evaluation before ${d} and ask for the student to be removed if not continuing.`,
        evaluateLate: 'Submit the tutor evaluation today: less than 72 hours until this student counts.',
        reported: (d, l, x) => `You already submitted the evaluation (${d}). CS must remove the student before L${l} (${x}): follow up today.`,
        reportedTight: (d, l, x) => `You submitted the evaluation (${d}), but less than 72 hours ahead. Follow up so CS acts before L${l} (${x}).`,
        check: d => `You have an evaluation from ${d}, but it does not seem to ask for removal. Check it.`
      },
      report: {
        title: m => `Module ${m.n} report for the families`, why: m => `The group has finished module ${m.n} (L${m.to}). Send each family their report.`,
        done: d => `you used the report button on ${d}.`, pending: 'pending.', make: 'Create report',
        allDone: n => `✅ You used the report button for ${n === 1 ? 'the student' : `all ${n} students`}.`,
        history: 'Previous modules:', notRecorded: 'not recorded',
        note: 'Recorded when the report is generated and WhatsApp opens, only in this browser. It does not confirm you sent it.',
        short: (n, m) => n === 1 ? `1 M${m} report pending` : `${n} M${m} reports pending`
      },
      offer: 'Offer an extra class',
      offerMessage: (name, tutor, course) => `Hi! This is ${tutor}, from Kodland. ${name || 'Your child'} missed a class${course ? ` of ${course}` : ''} and we do not want them to fall behind. Would you like us to arrange an extra class to catch up? Let me know which days and times suit you. 😊`,
      write: 'Write to the family', noPhone: 'There is no phone number for this student.',
      chip: { counts: (p, n) => `P${p}: counts for you, closes in ${n}`, willCount: (p, n) => `P${p}: counts in ${n} ${n === 1 ? 'class' : 'classes'}`, wontCount: p => `P${p}: does not count`, lost: p => `P${p}: will count against you`, gone: p => `P${p}: does not count` },
      note: 'Calculated with the TL portal rules. The official number is the one in BackOffice. Moves to another group are not visible here.'
    }
  };
  // Los demás idiomas de la extensión usan inglés por ahora.
  const tx = () => TEXT[getMessageLanguage() === 'es' ? 'es' : 'en'];
  const day = ms => new Date(ms).toLocaleDateString(getMessageLanguage() === 'es' ? 'es' : 'en', { day: 'numeric', month: 'short' });

  // TL del tutor, tal como sale en su perfil de BackOffice. Si no se puede leer,
  // el tutor lo escribe a mano; nunca bloquea el panel.
  const teamLeads = new Map();
  async function loadTeamLead(tutorId) {
    if (teamLeads.has(tutorId)) return teamLeads.get(tutorId);
    try {
      const r = await kodlandApiV2(`/teachers/${tutorId}/get_general_info_for_teacher_backoffice_page/`);
      const name = r.ok ? String(r.data?.team_lead?.full_name || '').trim() : '';
      if (name) teamLeads.set(tutorId, name);
      return name;
    } catch (error) {
      console.warn('[Retention] TL', error.message);
      return '';
    }
  }

  async function load(groupId, force) {
    const cached = results.get(groupId);
    if (!force && cached && Date.now() - cached.at < CACHE_MS) return cached;
    if (inFlight.has(groupId)) return inFlight.get(groupId);
    const job = (async () => {
      let result;
      try {
        if (!(await waitForAuthToken(10000))) throw new Error('noToken');
        const info = await fetchGroupGeneralInfo(groupId);
        if (!info) throw new Error('denied');
        const read = async path => {
          const r = await kodlandApiV2(`/student_groups/${groupId}/${path}/`);
          if (r.status === 401 || r.status === 403) throw new Error('denied');
          if (!r.ok || !Array.isArray(r.data)) throw new Error('failed');
          return r.data;
        };
        const schedule = await read('schedule_view');
        const students = await read('get_students_main_data');
        const data = evaluateGroupRetention({ schedule, students, courseTitle: info.course?.title || '' });
        if (data.state === 'ok' && shortOfBalance(data).length) data.teamLead = await loadTeamLead(data.tutorId);
        result = { at: Date.now(), data };
      } catch (error) {
        console.warn('[Retention]', error.message);
        result = { at: Date.now(), error: ['noToken', 'denied'].includes(error.message) ? error.message : 'failed' };
      }
      results.set(groupId, result);
      return result;
    })().finally(() => inFlight.delete(groupId));
    inFlight.set(groupId, job);
    return job;
  }

  function earlyTodo(s, t) {
    if (s.early === 'unmarked') return [t.todo.unmarked(s), t.early.ifMissed];
    if (s.early !== 'missedTwice') return t.early.todo[s.early];
    const { verdict, evaluation: ev } = s.evaluation || {};
    if (verdict === 'claim') return [t.early.reported(day(ev.at), s.meetLesson, day(s.meetAt))];
    if (verdict === 'tight') return [t.early.reportedTight(day(ev.at), s.meetLesson, day(s.meetAt))];
    const evaluate = s.evaluateBefore > Date.now() ? t.early.evaluate(day(s.evaluateBefore)) : t.early.evaluateLate;
    return [...(verdict === 'noRequest' ? [t.early.check(day(ev.at))] : []), evaluate, t.todo.family];
  }

  function broadcastsUsed(groupId) {
    try {
      return JSON.parse(localStorage.getItem(`kodland_broadcast_used_${groupId}`) || '{}') || {};
    } catch (error) {
      return {};
    }
  }

  // Seguimiento de las primeras clases del Periodo 1: qué dejar listo antes de la
  // primera, y qué hacer con cada falta antes de que se cumplan las condiciones.
  function earlyHtml(d, t) {
    const e = escapeHtml, all = d.students.filter(s => s.early);
    if (d.period.n !== 1 || !all.length) return '';
    let body = '';
    if (d.nextLesson === 1) {
      const groupId = extractGroupId(), used = broadcastsUsed(groupId);
      const steps = Object.entries(t.early.steps).map(([id, name]) => used[id] ? t.early.used(name, day(used[id])) : t.early.notUsed(name));
      steps.unshift(getGroupWhatsAppLink(groupId) ? t.early.link : t.early.noLink);
      body = `<p>${e(t.early.before(day(d.nextAt)))}</p><ul class="kodland-ret-steps">${steps.map(x => `<li>${e(x)}</li>`).join('')}</ul>`;
    } else {
      const order = ['missedTwice', 'unmarked', 'missedAgain', 'missedFirst', 'missedOnce', 'cameBack'];
      const list = all.filter(s => order.includes(s.early)).sort((a, b) => order.indexOf(a.early) - order.indexOf(b.early));
      // «Nadie ha faltado» solo si vale para todo el grupo, no para uno que acaba de entrar
      if (!list.length && (all.every(s => s.early === 'starts') || d.students.some(s => !s.isOut && !s.early))) return '';
      body = list.length ? `<ul>${list.map(s => {
        const history = [...s.history.map(h => `L${h.n} ${h.attended ? t.early.attended : t.early.missed}`), ...s.unmarked.map(n => `L${n} ?`)].join(' · ');
        return `<li><strong>${e(s.name)}</strong> ${e(t.early.stage[s.early])} <small>(${e(history)}). ${e(t.early.deadline(s.meetLesson, day(s.meetAt)))}</small>
          ${earlyTodo(s, t).map(x => `<div>→ ${e(x)}</div>`).join('')}
          ${s.early !== 'cameBack' ? `<button class="kodland-ret-write" data-student="${e(s.id)}">${e(t.write)}</button> ` : ''}${s.early !== 'missedTwice' ? `<button class="kodland-ret-write kodland-ret-offer" data-student="${e(s.id)}">${e(t.offer)}</button>` : ''}</li>`;
      }).join('')}</ul>` : `<p>${e(t.early.allFine)}</p>`;
    }
    return `<div class="kodland-ret-evals kodland-ret-early"><strong>${e(t.early.title)}</strong>${body}</div>`;
  }

  // Reportes por módulo: se recuerda el del último módulo terminado, hasta que
  // termina el siguiente. Solo para quienes siguen y asistieron a algo de ese módulo.
  // Vale el reporte de ese módulo o el general, si se hizo desde su última clase.
  function reportAt(used, studentId, module) {
    const marks = used[studentId] || {};
    return Math.max(0, ...[marks[module.n], marks.general].filter(at => at >= module.endedAt));
  }
  const attendedModule = (s, m) => s.attendedLessons.some(n => n >= m.from && n <= m.to);

  function moduleReports(d) {
    const module = d.finishedModules[d.finishedModules.length - 1];
    if (!module) return null;
    const used = moduleReportsUsed();
    const list = d.students.filter(s => !s.isOut && attendedModule(s, module))
      .map(s => ({
        s, at: reportAt(used, s.id, module),
        history: d.finishedModules.slice(0, -1).filter(m => attendedModule(s, m)).map(m => ({ n: m.n, at: reportAt(used, s.id, m) }))
      }))
      .sort((a, b) => (a.at ? 1 : 0) - (b.at ? 1 : 0) || a.s.name.localeCompare(b.s.name));
    return { module, list, pending: list.filter(r => !r.at).length };
  }

  function reportsHtml(d, t) {
    const reports = moduleReports(d), e = escapeHtml;
    if (!reports?.list.length) return '';
    const { module, list, pending } = reports;
    const anyHistory = list.some(r => r.history.some(h => h.at));
    const rows = list.map(({ s, at, history }) => {
      const past = anyHistory && history.length ? `<div class="kodland-ret-quote">${e(t.report.history)} ${e(history.map(h => `M${h.n} ${h.at ? `✅ ${day(h.at)}` : t.report.notRecorded}`).join(' · '))}</div>` : '';
      return `<li>${at ? '✅' : '⬜'} <strong>${e(s.name)}</strong>: ${e(at ? t.report.done(day(at)) : t.report.pending)}${at ? '' : ` <button class="kodland-ret-write kodland-ret-report" data-student="${e(s.id)}" data-module="${module.n}">${e(t.report.make)}</button>`}${past}</li>`;
    }).join('');
    const body = pending || anyHistory ? `${pending ? `<p>${e(t.report.why(module))}</p>` : ''}<ul class="kodland-ret-steps">${rows}</ul>` : `<p>${e(t.report.allDone(list.length))}</p>`;
    return `<div class="kodland-ret-evals kodland-ret-early"><strong>${e(t.report.title(module))}</strong>${body}<p><small>${e(t.report.note)}</small></p></div>`;
  }

  function todoList(s, t) {
    const reported = s.evaluation?.verdict === 'claim';
    if (s.outcome === 'lost') return [reported ? t.todo.claim : t.todo.lost];
    if (s.outcome === 'gone') return [];
    const list = [], has = r => s.reasons.includes(r);
    if (s.early && s.early !== 'starts' && s.early !== 'fine') {
      list.push(...earlyTodo(s, t));
      if (has('blocked') || has('noBalance') || has('lowBalance')) list.push(t.todo.cs);
      return list;
    }
    if (has('unmarked')) list.push(t.todo.unmarked(s));
    if (has('missedRow')) list.push(t.todo.family);
    else if (has('missedLast') || has('missedOften')) list.push(t.todo.familySoft);
    if (has('blocked') || has('noBalance') || has('lowBalance')) list.push(t.todo.cs);
    if (s.outcome === 'willCount' && s.level === 'urgent') {
      list.push(reported ? t.todo.askCs(day(s.meetAt)) : s.evaluateBefore > Date.now() ? t.todo.evalBefore(day(s.evaluateBefore)) : t.todo.evalLate);
    }
    if (s.outcome === 'counts' && s.level !== 'ok') list.push(t.todo.keep(s.classesToClose));
    return list.length ? list : [t.todo.ok];
  }

  const shortOfBalance = d => d.students.filter(s => s.balanceMissing > 0);

  function balanceHtml(d, t) {
    const list = shortOfBalance(d), e = escapeHtml;
    if (!list.length) return d.students.some(s => !s.isOut && s.balance == null) ? '' : `<p>${e(t.balAllOk(d.classesToClose))}</p>`;
    return `<div class="kodland-ret-balance"><strong>${e(t.balTitle)}</strong>
      <p>${e(t.balWhy)}</p>
      <ul>${list.map(s => `<li>${e(t.balLine(s))} <button class="kodland-ret-write kodland-ret-copy" data-student="${e(s.id)}">${e(t.copyCs)}</button></li>`).join('')}</ul></div>`;
  }

  const CS_TAGS = '@Angie Daniela @Juan Holguin';

  // El TL sale del perfil del tutor en BackOffice.
  async function copyForCs(button, d, t) {
    const s = d.students.find(x => x.id === button.dataset.student);
    const context = {
      tl: d.teamLead ? `@${d.teamLead}` : t.csNoTl, tags: CS_TAGS,
      group: document.title.trim() || extractGroupId(), link: `${location.origin}/students/${s.id}`
    };
    const text = button.dataset.kind === 'claim' ? t.claimMessage(s, d, context) : t.csMessage(s, d, context);
    try {
      await navigator.clipboard.writeText(text);
      button.textContent = t.copied;
    } catch (error) {
      button.textContent = t.copyFail;
    }
  }

  // Evaluaciones de tutor de quienes ya salieron y van a restar, o están en rojo.
  const needsEvaluationCheck = s => s.outcome === 'lost' || (s.level === 'urgent' && s.outcome !== 'wontCount');

  function loadEvaluations(groupId, d) {
    if (d.evaluations) return d.evaluations;
    d.evaluations = (async () => {
      const tutorName = getGroupTeacherName(groupId);
      for (const s of d.students.filter(needsEvaluationCheck)) {
        const r = await kodlandApiV2(`/student_comments/?student=${s.id}&teacher_comment=true&page=1&page_size=100`);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const comments = Array.isArray(r.data) ? r.data : r.data?.results;
        if (!Array.isArray(comments)) throw new Error('formato');
        s.evaluation = classifyTutorEvaluations(comments, { groupId, tutorId: d.tutorId, tutorName, countsAt: s.metAt || s.meetAt });
      }
      if (!d.teamLead && d.students.some(s => s.evaluation?.verdict === 'claim')) d.teamLead = await loadTeamLead(d.tutorId);
      d.evaluationState = 'done';
    })().catch(error => {
      console.warn('[Retention] Evaluaciones', error.message);
      d.evaluationState = 'failed';
    });
    return d.evaluations;
  }

  function evaluationsHtml(d, t) {
    const list = d.students.filter(needsEvaluationCheck), e = escapeHtml;
    if (!list.length) return '';
    if (d.evaluationState !== 'done') return `<div class="kodland-ret-evals"><strong>${e(t.evTitle)}</strong><p>${e(d.evaluationState === 'failed' ? t.evFailed : t.evLoading)}</p></div>`;
    const order = ['claim', 'tight', 'noRequest', 'late', 'none'];
    const rows = [...list].sort((a, b) => order.indexOf(a.evaluation.verdict) - order.indexOf(b.evaluation.verdict)).map(s => {
      const { verdict, evaluation: ev } = s.evaluation;
      const quote = ev?.text ? `<div class="kodland-ret-quote">«${e(ev.text.length > 180 ? `${ev.text.slice(0, 180)}…` : ev.text)}»</div>` : '';
      return `<li class="kodland-ret-ev-${verdict}"><strong>${e(s.name)}</strong>: ${e(t.ev[verdict](s, ev))}${verdict === 'claim' ? ` <button class="kodland-ret-write kodland-ret-copy" data-kind="claim" data-student="${e(s.id)}">${e(t.copyCs)}</button>` : ''}${quote}</li>`;
    }).join('');
    return `<div class="kodland-ret-evals"><strong>${e(t.evTitle)}</strong><ul>${rows}</ul></div>`;
  }

  function writeToFamily(studentId, offer) {
    const info = studentGeneralInfoCache[studentId];
    const phone = info && formatPhoneForWhatsApp(info.parent_phone || info.parent?.phone || info.parent_phone_number || info.parent?.phone_number || '');
    if (!phone) { alert(tx().noPhone); return; }
    const studentName = info.student_first_name || '', tutorName = getExtensionSettings().tutorName, courseName = findCourseName();
    const message = offer ? tx().offerMessage(studentName, tutorName, courseName)
      : generateAbsenceMessage(getMessageLanguage(), { studentName, tutorName, courseName });
    window.open(`https://api.whatsapp.com/send?phone=${phone.replace(/^\+/, '')}&text=${encodeMessageForWhatsApp(message)}`, '_blank');
  }

  function bodyHtml(result, t) {
    if (result.error) return `<p>${escapeHtml(t[result.error])}</p>`;
    const d = result.data;
    if (d.state === 'noRule') return `<p>${escapeHtml(t.noRule(d.total))}</p>`;
    if (d.state !== 'ok') return `<p>${escapeHtml(t[d.state])}</p>`;
    const p = d.period, e = escapeHtml;
    const facts = [
      t.period(p.n, p.s, p.c), t.next(d.nextLesson), t.close(p.c, d.closeAt && day(d.closeAt), d.classesToClose),
      d.window.open ? t.winOpen(p.w[0], p.w[1], d.window.left) : t.winClosed(p.w[0], p.w[1])
    ].map(x => `<li>${e(x)}</li>`).join('');
    const rows = d.students.map(s => {
      const active = !s.isOut;
      const windowText = s.windowTouched ? t.touched(s.windowLesson) : active && s.classesToWindow ? t.touchIn(s.classesToWindow) : t.noTouch;
      const outcome = { counts: () => t.counts(s.metLesson), willCount: () => t.willCount(s.classesToMeet, s.meetLesson), wontCount: () => t.wontCount, lost: () => t.lost, gone: () => t.gone }[s.outcome]();
      const attendance = [...s.reasons.map(r => t.reason[r](s)), s.lastAttended ? t.last(day(s.lastAttended)) : t.never];
      const balanceText = !active || s.outcome === 'wontCount' ? ['—'] : s.balance == null ? [t.balUnknown]
        : [t.bal(s.balance, s.classesToClose), s.balanceMissing ? t.balMissing(s.balanceMissing, s.runsOutLesson) : t.balOk];
      const canWrite = active && s.reasons.some(r => r.startsWith('missed'));
      return `<tr class="kodland-ret-${s.level}">
        <td><strong>${e(s.name)}</strong></td>
        <td>${s.withTutor}/${d.min}<br><small>${e(s.minMissing ? t.minMissing(s.minMissing) : t.minOk)}</small></td>
        <td>${e(windowText)}</td><td>${e(outcome)}</td>
        <td>${balanceText.map(x => `<div>${e(x)}</div>`).join('')}</td>
        <td>${attendance.map(x => `<div>${e(x)}</div>`).join('')}</td>
        <td>${todoList(s, t).map(x => `<div>${e(x)}</div>`).join('')}${canWrite ? `<button class="kodland-ret-write" data-student="${e(s.id)}">${e(t.write)}</button>` : ''}</td></tr>`;
    }).join('');
    return `<ul class="kodland-ret-facts">${facts}</ul>${reportsHtml(d, t)}${earlyHtml(d, t)}${balanceHtml(d, t)}${evaluationsHtml(d, t)}<p>${e(t.rule(d.min))}</p>
      <div class="kodland-ret-scroll"><table class="kodland-ret-table"><thead><tr>${t.cols.map(c => `<th>${e(c)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>
      <p><small>${e(t.note)}</small></p>`;
  }

  function openModal(groupId) {
    document.getElementById(MODAL_ID)?.remove();
    const result = results.get(groupId);
    if (!result) return;
    const t = tx();
    const modal = document.createElement('div');
    modal.id = MODAL_ID;
    modal.className = 'kodland-modal';
    modal.innerHTML = `<div class="kodland-modal-content" role="dialog" aria-label="${escapeHtml(t.title)}">
      <div class="kodland-modal-header"><h2>${escapeHtml(t.title)}</h2><div class="kodland-header-actions">
        <button class="kodland-refresh-btn" title="${escapeHtml(t.refresh)}" aria-label="${escapeHtml(t.refresh)}">🔄</button>
        <button class="kodland-modal-close" aria-label="×">&times;</button></div></div>
      <div class="kodland-modal-body">${bodyHtml(result, t)}</div></div>`;
    modal.addEventListener('click', async event => {
      if (event.target === modal || event.target.closest('.kodland-modal-close')) { modal.remove(); return; }
      const copy = event.target.closest('.kodland-ret-copy');
      if (copy) { copyForCs(copy, result.data, t); return; }
      const report = event.target.closest('.kodland-ret-report');
      if (report) {
        const id = report.dataset.student, info = studentGeneralInfoCache[id];
        if (!info) { alert(t.noPhone); return; }
        modal.remove(); // la ventana del reporte queda debajo de esta
        showStudentReportModal(id, info, info.parent_phone || info.parent?.phone || info.parent_phone_number || info.parent?.phone_number || null, Number(report.dataset.module));
        return;
      }
      const write = event.target.closest('.kodland-ret-write');
      if (write) { writeToFamily(write.dataset.student, write.classList.contains('kodland-ret-offer')); return; }
      const refresh = event.target.closest('.kodland-refresh-btn');
      if (refresh) {
        refresh.disabled = true;
        await load(groupId, true);
        if (!modal.isConnected || extractGroupId() !== groupId) return;
        render(groupId);
        openModal(groupId);
      }
    });
    document.body.appendChild(modal);
    const d = result.data;
    if (d?.state === 'ok' && !d.evaluationState && d.students.some(needsEvaluationCheck)) {
      loadEvaluations(groupId, d).then(() => {
        if (modal.isConnected) modal.querySelector('.kodland-modal-body').innerHTML = bodyHtml(result, t);
      });
    }
  }

  function clear() {
    document.getElementById(BUTTON_ID)?.remove();
    document.getElementById(MODAL_ID)?.remove();
    document.querySelectorAll('.kodland-ret-chip').forEach(c => c.remove());
  }

  function render(groupId) {
    const t = tx(), result = results.get(groupId);
    let button = document.getElementById(BUTTON_ID);
    if (!button) {
      button = document.createElement('button');
      button.id = BUTTON_ID;
      button.className = 'kodland-toolbar-btn kodland-broadcast-btn';
      button.addEventListener('click', () => openModal(extractGroupId()));
      getOrCreateToolbar().appendChild(button);
    }
    let label = t.loading, level = '';
    if (result) {
      const d = result.data;
      if (d?.state === 'ok') {
        const urgent = d.students.filter(s => s.level === 'urgent').length;
        const risk = urgent + d.students.filter(s => s.level === 'watch').length;
        const reports = moduleReports(d);
        label = t.button(d.period.n, d.classesToClose, risk, shortOfBalance(d).length) + (reports?.pending ? ` · ${t.report.short(reports.pending, reports.module.n)}` : '');
        level = urgent ? 'urgent' : risk ? 'watch' : 'ok';
      } else label = result.error ? t.error : t.title;
    }
    if (button.textContent !== label) button.textContent = label;
    button.dataset.level = level;
    button.disabled = !result;
    renderChips(result, t);
  }

  function renderChips(result, t) {
    if (result?.data?.state !== 'ok') return;
    const d = result.data, byId = new Map(d.students.map(s => [s.id, s]));
    for (const link of document.querySelectorAll('a[href^="/students/"]')) {
      const s = byId.get(extractStudentId(link));
      if (!s) continue;
      const box = link.closest('.d-flex.flex-column.actions') || link.closest('[class*="actions"]') || link.parentElement;
      if (!box) continue;
      let chip = box.querySelector('.kodland-ret-chip');
      if (!chip) {
        chip = document.createElement('button');
        chip.type = 'button';
        chip.addEventListener('click', event => {
          event.preventDefault();
          event.stopPropagation();
          openModal(extractGroupId());
        });
        box.appendChild(chip);
      }
      const n = s.outcome === 'counts' ? s.classesToClose : s.classesToMeet;
      const text = [t.chip[s.outcome](d.period.n, n), ...s.reasons.map(r => t.reason[r](s))].join(' · ');
      const mark = `P${d.period.n} ${CHIP_MARK[s.level]}`;
      const cls = `kodland-ret-chip kodland-ret-${s.level}`;
      if (chip.className !== cls) chip.className = cls;
      if (chip.textContent !== mark) chip.textContent = mark;
      if (chip.title !== text) {
        chip.title = text;
        chip.setAttribute('aria-label', text);
      }
    }
  }

  // Se llama con cada cambio de la página: detecta el cambio de grupo (la web no
  // recarga al navegar) y repone lo que BackOffice haya vuelto a dibujar.
  function check() {
    const groupId = isGroupPage() && getExtensionSettings().showRetentionPanel ? extractGroupId() : null;
    if (groupId !== shownGroup) {
      clear();
      shownGroup = groupId;
      if (groupId) load(groupId, false).then(() => { if (shownGroup === groupId) render(groupId); });
    }
    if (groupId && (!document.getElementById(BUTTON_ID) || results.has(groupId))) render(groupId);
  }

  registerDomWatcher(check);
})();
