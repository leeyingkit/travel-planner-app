// Trip rules and wording for the web client. Pure functions: no DOM, storage or network.
// Limits mirror src/travel_planner/config.py (tests/test_domain.py checks they agree).

export const VERSION = 'v0.1';
export const MAX_TRIP_DAYS = 60;
export const MAX_DESTINATION = 100;
export const MAX_TITLE = 200;
export const TITLE_COUNTER_FROM = 160;
export const MAX_NOTES = 2000;
export const ACCENT_COUNT = 6;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_MS = 24 * 60 * 60 * 1000;

// ---- dates (ISO "YYYY-MM-DD", counted in whole days, free of time zones) ----
export function dayNumber(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / DAY_MS);
}
export function fromDayNumber(n) {
  return new Date(n * DAY_MS).toISOString().slice(0, 10);
}
export function isoDate(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
export function todayISO(now = new Date()) {
  return isoDate(now);
}
export function msUntilMidnight(now = new Date()) {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return next - now;
}
function parts(iso) {
  const date = new Date(dayNumber(iso) * DAY_MS);
  return { y: date.getUTCFullYear(), m: date.getUTCMonth(), d: date.getUTCDate(), w: date.getUTCDay() };
}

export function tripLength(start, end) {
  return dayNumber(end) - dayNumber(start) + 1;
}
export function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}
export function formatLength(days) {
  return plural(days, 'day', 'days');
}
export function formatRange(start, end) {
  const a = parts(start);
  const b = parts(end);
  if (start === end) return `${a.d} ${MONTHS[a.m]} ${a.y}`;
  if (a.y === b.y && a.m === b.m) return `${a.d}–${b.d} ${MONTHS[b.m]} ${b.y}`;
  if (a.y === b.y) return `${a.d} ${MONTHS[a.m]} – ${b.d} ${MONTHS[b.m]} ${b.y}`;
  return `${a.d} ${MONTHS[a.m]} ${a.y} – ${b.d} ${MONTHS[b.m]} ${b.y}`;
}
export function tripSubtitle(trip) {
  return `${formatRange(trip.start, trip.end)} · ${formatLength(tripLength(trip.start, trip.end))}`;
}
export function dayDate(start, index) {
  return fromDayNumber(dayNumber(start) + index);
}
export function dayLabel(start, index) {
  return `Day ${index + 1} · ${dayDateLabel(start, index)}`;
}
// "Mon 28 Dec": the date part of a day heading.
export function dayDateLabel(start, index) {
  const p = parts(dayDate(start, index));
  return `${WEEKDAYS[p.w]} ${p.d} ${MONTHS[p.m]}`;
}
// Day index rows always name the month, so trips across two months stay clear.
export function dayShortLabel(start, index) {
  return `Day ${index + 1} · ${dayDateLabel(start, index)}`;
}
export function dayCompactLabel(start, index) {
  const p = parts(dayDate(start, index));
  return `Day ${index + 1} · ${p.d} ${MONTHS[p.m]}`;
}

// ---- trip status ----
export function todayIndex(trip, today) {
  const i = dayNumber(today) - dayNumber(trip.start);
  return i >= 0 && i < tripLength(trip.start, trip.end) ? i : -1;
}
export function tripStatus(trip, today) {
  const t = dayNumber(today);
  if (t > dayNumber(trip.end)) return { kind: 'past' };
  const inDays = dayNumber(trip.start) - t;
  return inDays <= 0 ? { kind: 'today' } : { kind: 'upcoming', inDays };
}
export function countdownLabel(inDays) {
  return `In ${plural(inDays, 'day', 'days')}`;
}
export function groupTrips(trips, today) {
  const upcoming = trips.filter((t) => tripStatus(t, today).kind !== 'past')
    .sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
  const past = trips.filter((t) => tripStatus(t, today).kind === 'past')
    .sort((a, b) => b.end.localeCompare(a.end) || b.start.localeCompare(a.start));
  return { upcoming, past };
}

// ---- trip form ----
// Returns the dates after the person picks one: Ends never falls before Starts.
export function adjustDates(start, end, changed) {
  if (changed === 'start' && start && (!end || end < start)) return { start, end: start };
  if (changed === 'end' && end && start && end < start) return { start: end, end };
  return { start, end };
}
export function checkTripDraft({ destination, start, end }) {
  const errors = {};
  if (!destination || !destination.trim()) errors.destination = 'Add a destination.';
  let days = 0;
  if (start && end) {
    days = tripLength(start, end);
    if (days > MAX_TRIP_DAYS) errors.dates = `Trips can be up to ${MAX_TRIP_DAYS} days. Pick an earlier end date.`;
  }
  return { ok: !errors.destination && !errors.dates && days > 0, days, errors };
}
export function checkActivityDraft({ title }) {
  const t = (title || '').trim();
  return { ok: t.length > 0 && t.length <= MAX_TITLE, empty: t.length === 0 };
}
export function titleCounter(title) {
  const n = (title || '').length;
  return n >= TITLE_COUNTER_FROM ? `${n}/${MAX_TITLE}` : '';
}

// ---- activities (array order within a day is the manual order) ----
export function activitiesForDay(activities, day) {
  return activities.filter((a) => a.day === day);
}
// A new activity with a time goes before the first activity that day with a later time; otherwise last.
export function insertActivity(activities, activity) {
  const list = activities.slice();
  if (activity.time) {
    const at = list.findIndex((a) => a.day === activity.day && a.time && a.time > activity.time);
    if (at >= 0) {
      list.splice(at, 0, activity);
      return list;
    }
  }
  let last = -1;
  list.forEach((a, i) => { if (a.day === activity.day) last = i; });
  list.splice(last >= 0 ? last + 1 : list.length, 0, activity);
  return list;
}
export function moveActivity(activities, id, direction) {
  const list = activities.slice();
  const i = list.findIndex((a) => a.id === id);
  if (i < 0) return list;
  const day = list[i].day;
  const step = direction === 'up' ? -1 : 1;
  let j = i + step;
  while (j >= 0 && j < list.length && list[j].day !== day) j += step;
  if (j < 0 || j >= list.length) return list;
  [list[i], list[j]] = [list[j], list[i]];
  return list;
}
export function updateActivity(activities, updated) {
  const old = activities.find((a) => a.id === updated.id);
  if (!old) return insertActivity(activities, updated);
  if (old.day !== updated.day) return insertActivity(activities.filter((a) => a.id !== updated.id), updated);
  return activities.map((a) => (a.id === updated.id ? updated : a));
}
export function removeActivity(activities, id) {
  const index = activities.findIndex((a) => a.id === id);
  return { list: activities.filter((a) => a.id !== id), index, removed: activities[index] };
}
export function restoreActivity(activities, activity, index) {
  const list = activities.slice();
  list.splice(Math.min(Math.max(index, 0), list.length), 0, activity);
  return list;
}
export function isDayAllDone(activities, day) {
  const list = activitiesForDay(activities, day);
  return list.length > 0 && list.every((a) => a.done);
}

// ---- changing trip dates ----
// Days that would disappear and still hold activities, when the trip gets `newLength` days.
export function daysToRemove(trip, newLength) {
  const removed = trip.activities.filter((a) => a.day >= newLength);
  const days = [...new Set(removed.map((a) => a.day))].sort((x, y) => x - y);
  const oldLength = tripLength(trip.start, trip.end);
  return { dayCount: Math.max(0, oldLength - newLength), days, activityCount: removed.length };
}
export function moveActivitiesIntoTrip(activities, newLength) {
  const kept = activities.filter((a) => a.day < newLength);
  const moved = activities.filter((a) => a.day >= newLength).map((a) => ({ ...a, day: newLength - 1 }));
  return kept.concat(moved);
}
export function joinDays(days) {
  const names = days.map((d) => `Day ${d + 1}`);
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}
export function removeDaysWording(info) {
  const verb = info.days.length === 1 ? 'has' : 'have';
  const they = info.activityCount === 1 ? 'It' : 'They';
  return {
    title: `Remove ${plural(info.dayCount, 'day', 'days')}?`,
    body: `${joinDays(info.days)} ${verb} ${plural(info.activityCount, 'activity', 'activities')}. ${they}'ll move to the last day of the trip.`,
  };
}
export function deleteTripWording(trip) {
  const n = trip.activities.length;
  return {
    title: `Delete trip to ${trip.destination}?`,
    body: n ? `Its ${plural(n, 'activity', 'activities')} will be deleted too.` : 'It has no activities yet.',
  };
}

export function newId() {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
