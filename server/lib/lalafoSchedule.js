// Расписание очереди Лалафо: окно публикаций, интервал, сколько уже ушло сегодня.
// Чистые функции — без базы, чтобы проверять их отдельно (lalafoSchedule.test.js).
//
// Время — бишкекское (UTC+6, перехода на летнее нет).
const TZ_SHIFT = 6 * 60;   // минут

const toMin = hhmm => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
  if (!m) return null;
  const v = +m[1] * 60 + +m[2];
  return v >= 0 && v <= 24 * 60 ? v : null;
};

// Минуты от полуночи по Бишкеку и начало бишкекских суток (как Date в UTC)
function bishkekClock(now = new Date()) {
  const local = new Date(now.getTime() + TZ_SHIFT * 60e3);
  const minutes = local.getUTCHours() * 60 + local.getUTCMinutes();
  const dayStart = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - TZ_SHIFT * 60e3);
  return { minutes, dayStart };
}

const windowLength = s => {
  const a = toMin(s.windowStart), b = toMin(s.windowEnd);
  return a == null || b == null || b <= a ? 0 : b - a;
};

// Рекомендуемый интервал: чтобы perDay объявлений уложились в окно —
// первое в начале окна, последнее в конце. Округляем вниз, чтобы точно успеть.
function recommendedInterval(s) {
  const len = windowLength(s);
  if (!len) return null;
  if (s.perDay <= 1) return len;
  return Math.floor(len / (s.perDay - 1));
}

const effectiveInterval = s => (s.intervalMin > 0 ? s.intervalMin : recommendedInterval(s));

// Сколько объявлений успеет уйти за окно при этом интервале
function fitsPerDay(s, interval = effectiveInterval(s)) {
  const len = windowLength(s);
  if (!len || !interval) return 0;
  return Math.floor(len / interval) + 1;
}

// Можно ли отправлять сейчас. sentToday — сколько ушло (или уходит) сегодня,
// lastSentAt — когда ушло последнее. Возвращает { ok } или { ok:false, reason, nextAt }.
function canSendNow(s, { sentToday, lastSentAt }, now = new Date()) {
  if (!s.enabled) return { ok: false, reason: 'Очередь на паузе' };
  const start = toMin(s.windowStart), end = toMin(s.windowEnd);
  if (!windowLength(s)) return { ok: false, reason: 'Окно публикаций задано неверно' };
  const { minutes, dayStart } = bishkekClock(now);
  const at = min => new Date(dayStart.getTime() + min * 60e3);
  const tomorrow = new Date(dayStart.getTime() + (24 * 60 + start) * 60e3);

  if (sentToday >= s.perDay) return { ok: false, reason: `Сегодня уже ${sentToday} из ${s.perDay}`, nextAt: tomorrow };
  if (minutes < start) return { ok: false, reason: 'Окно ещё не открылось', nextAt: at(start) };
  if (minutes >= end) return { ok: false, reason: 'Окно на сегодня закрыто', nextAt: tomorrow };

  const interval = effectiveInterval(s);
  if (lastSentAt && interval) {
    const due = new Date(new Date(lastSentAt).getTime() + interval * 60e3);
    if (due > now) {
      return due >= at(end)
        ? { ok: false, reason: 'Следующее уже не успевает сегодня', nextAt: tomorrow }
        : { ok: false, reason: 'Ждём интервал', nextAt: due };
    }
  }
  return { ok: true };
}

// Группа лимита по пути категории: первая из настроенных групп, чьё название
// есть среди звеньев пути («Дом и сад › Хозтовары › Вёдра» → «Хозтовары»,
// если такой лимит заведён, иначе «Дом и сад»). Ищем с конца — самая узкая.
const norm = t => String(t || '').toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
function limitGroupFor(category, limits = []) {
  const parts = String(category || '').split(/›|>|•|\//).map(norm).filter(Boolean);
  for (let i = parts.length - 1; i >= 0; i--) {
    const hit = limits.find(l => norm(l.group) === parts[i]);
    if (hit) return hit.group;
  }
  return '';
}

module.exports = {
  toMin, bishkekClock, windowLength, recommendedInterval, effectiveInterval,
  fitsPerDay, canSendNow, limitGroupFor,
};
