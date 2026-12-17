const months = ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"];
const shortMonths = ["янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];
const weekdays = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
const pad = n => String(n).padStart(2, "0");
const iso = date => date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate());
const startOfDay = d => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d, days) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);
const dayDiff = (from, to) => Math.round((startOfDay(to) - startOfDay(from)) / 86400000);
const daysInMonth = (year, month) => new Date(year, month + 1, 0).getDate();
const monthTitle = date => months[date.getMonth()] + " " + date.getFullYear();
const clock = value => /[T ]([01]\d:[0-5]\d|2[0-3]:[0-5]\d)/.exec(value)?.[1] || "";

function dateValue(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
    if (!match) return null;
    const date = new Date(+match[1], +match[2] - 1, +match[3]);
    return iso(date) === match[0] ? date : null;
}

function parseCalendarDate(text) {
    const value = text.trim();
    const local = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(value);
    if (local) return dateValue(local[3] + "-" + pad(local[2]) + "-" + pad(local[1]));
    return /^\d{4}-\d{2}-\d{2}$/.test(value) ? dateValue(value) : null;
}

function shortDate(value) {
    const date = dateValue(value);
    if (!date) return value;
    return date.getDate() + " " + shortMonths[date.getMonth()] +
        (date.getFullYear() === new Date().getFullYear() ? "" : " " + date.getFullYear()) +
        (clock(value) ? " " + clock(value) : "");
}

function monthGrid(cursor) {
    const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
    const offset = (first.getDay() + 6) % 7;
    const weeks = Math.ceil((offset + daysInMonth(first.getFullYear(), first.getMonth())) / 7);
    return Array.from({ length: weeks }, (_, w) => weekdays.map((_, i) => addDays(first, w * 7 + i - offset)));
}

function weekNumber(day) {
    const thursday = addDays(day, 3 - (day.getDay() + 6) % 7);
    return 1 + Math.floor(dayDiff(new Date(thursday.getFullYear(), 0, 1), thursday) / 7);
}

// Quadratic ease-out in remaining time, independent of the frame rate.
function scrollFrame(motion, dt) {
    const time = Math.max(0, motion.time - dt);
    const left = motion.left * (time / motion.time) ** 2;
    const step = motion.left - left;
    motion.time = time;
    motion.left = left;
    return step;
}

function scrollWeeks(first, offset, heightOf) {
    while (offset < 0) {
        first = addDays(first, -7);
        offset += heightOf(first);
    }
    for (let h = heightOf(first); offset >= h; h = heightOf(first)) {
        offset -= h;
        first = addDays(first, 7);
    }
    return [first, offset];
}

function taskSpan(props) {
    const start = dateValue(props.start), due = dateValue(props.due);
    return start && due && start > due ? [due, start] : [start || due, due || start];
}

function occursOn(day, from, to, repeat) {
    if (!from || day < from) return false;
    if (day <= to) return true;
    if (repeat === "daily") return true;
    if (repeat === "weekly") return dayDiff(to, day) % 7 === 0;
    if (repeat === "monthly") return day.getDate() === Math.min(to.getDate(), daysInMonth(day.getFullYear(), day.getMonth()));
    return false;
}

function shortcuts(today, range) {
    const saturday = addDays(today, (6 - today.getDay() + 7) % 7);
    const monday = addDays(today, 7 - (today.getDay() + 6) % 7);
    return [
        ["Сегодня", today, today, "status-success"],
        ["Завтра", addDays(today, 1), addDays(today, 1), "status-warning"],
        ["На выходных", saturday, addDays(saturday, 1), "status-info"],
        ["Следующая неделя", monday, addDays(monday, 6), "accent"],
    ].map(([title, start, end, color]) => ({ title, start, end: range ? end : start, color }));
}

function chooseDay(p, day) {
    if (!p.range || !p.start || p.end) {
        p.start = day;
        p.end = null;
    } else if (day < p.start) {
        p.end = p.start;
        p.start = day;
    } else p.end = day;
}

function pickerValue(p) {
    if (!p.start || (p.range && !p.end)) return null;
    const stamp = (day, time) => iso(day) + (time ? "T" + time : "");
    const start = stamp(p.start, p.time);
    if (!p.range) return start;
    const end = stamp(p.end, p.until);
    if (p.time && p.until && end < start) return null;
    return start + ".." + end;
}

module.exports = { months, weekdays, iso, clock, dateValue, parseCalendarDate, shortDate, startOfDay, addDays, dayDiff, daysInMonth,
    monthTitle, monthGrid, weekNumber, scrollFrame, scrollWeeks, taskSpan, occursOn, shortcuts, chooseDay, pickerValue };
