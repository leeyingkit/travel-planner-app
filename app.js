// travel-planner web UI: presents trips and collects changes. Rules live in domain.js, saving in api.js.
import * as D from './domain.js?v=6f32c8ae54';
import * as api from './api.js?v=f60f83f33f';

const PRIVACY = 'Your trips and photos are saved automatically in this browser, on this device. Nothing is sent anywhere.';
const NOT_A_PHOTO = "That file isn't a photo. Choose a JPEG or PNG picture.";
const noPhotosFound = (place) => `No photos found for ${place}. You can add your own instead.`;
const SAVE_FAILED = "Couldn't save. Check that the app is running and try again.";

const $app = document.getElementById('app');
const $layers = document.getElementById('layers');
const $toast = document.getElementById('toast');
const $hud = document.getElementById('hud');

const motionOK = () => !matchMedia('(prefers-reduced-motion: reduce)').matches;

const state = {
  trips: null,          // null while loading
  loadError: false,
  today: D.todayISO(),
  pastOpen: false,
  reorderKey: null,     // "tripId:day" being reordered
  justCreated: null,    // trip id whose first day gets focus
  popId: null,          // activity whose check just got ticked
  bounceDay: null,      // today's index when it just became "All done"
  flip: false,          // animate rows to their new places on next render
  appeared: new Set(),  // screens that already played their first-load stagger
};

// ---------------------------------------------------------------- small helpers
const local = {
  get(key) { try { const v = localStorage.getItem(key); return v == null ? null : JSON.parse(v); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* not remembered; still works */ } },
  remove(key) { try { localStorage.removeItem(key); } catch { /* nothing to do */ } },
};
const draftKey = (name) => `tp.draft.${name}`;

// Builds elements; strings always become text nodes, never HTML.
function h(tag, props, ...children) {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'style') for (const [p, val] of Object.entries(v)) el.style.setProperty(p, val);
      else if (k === 'focus') el.dataset.focus = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c);
  return el;
}

const ICONS = {
  gear: '<path d="M10.16 4.47L10.67 1.84L13.33 1.84L13.84 4.47A7.75 7.75 0 0 1 16.02 5.37L18.25 3.87L20.13 5.75L18.63 7.98A7.75 7.75 0 0 1 19.53 10.16L22.16 10.67L22.16 13.33L19.53 13.84A7.75 7.75 0 0 1 18.63 16.02L20.13 18.25L18.25 20.13L16.02 18.63A7.75 7.75 0 0 1 13.84 19.53L13.33 22.16L10.67 22.16L10.16 19.53A7.75 7.75 0 0 1 7.98 18.63L5.75 20.13L3.87 18.25L5.37 16.02A7.75 7.75 0 0 1 4.47 13.84L1.84 13.33L1.84 10.67L4.47 10.16A7.75 7.75 0 0 1 5.37 7.98L3.87 5.75L5.75 3.87L7.98 5.37A7.75 7.75 0 0 1 10.16 4.47Z"/><circle cx="12" cy="12" r="3"/>',
  chevronUpDown: '<path d="M8.5 9.5L12 6l3.5 3.5M8.5 14.5L12 18l3.5-3.5"/>',
  suitcase: '<rect x="3" y="7.5" width="18" height="12.5" rx="2.5"/><path d="M9 7.5V5.5A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5v2M8 7.5V20M16 7.5V20"/>',
  chevronRight: '<path d="M9 5l7 7-7 7"/>',
  chevronLeft: '<path d="M15 4.5L7.5 12l7.5 7.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  arrowUp: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  arrowDown: '<path d="M12 5v14M6 13l6 6 6-6"/>',
  check: '<path d="M6.5 12.5l3.5 3.5 7.5-8"/>',
  photo: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><circle cx="8.5" cy="10" r="1.75"/><path d="M21 15.5l-5-5L6 19"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
  alert: '<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.5v.01"/>',
};
function icon(name, cls = '') {
  const span = document.createElement('span');
  span.className = `icon ${cls}`.trim();
  span.setAttribute('aria-hidden', 'true');
  span.dataset.icon = name; // names the drawing, so tests can tell e.g. chevronUpDown from chevronRight
  const width = name === 'check' ? 2.5 : 1.75;
  span.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;
  return span;
}
const textButton = (label, onclick, focus, cls = '') => h('button', { class: `btn-text ${cls}`.trim(), type: 'button', onclick, focus }, label);
const errorLine = (text) => h('span', { class: 'msg-error' }, icon('alert'), h('span', { text }));
const getTrip = (id) => (state.trips || []).find((t) => t.id === id);
function replaceTrip(trip) {
  const list = (state.trips || []).filter((t) => t.id !== trip.id);
  list.push(trip);
  state.trips = list;
}
// Lets a line break only between the parts of "29 May – 2 Jun 2027 · 7 days", never inside a date.
function unbreakable(text) {
  return text.split(/( – | · )/).map((part, i) => (i % 2 ? part : h('span', { class: 'nowrap', text: part })));
}
function firstLetter(text) {
  const ch = Array.from(text.trim())[0] || '?';
  return ch.toLocaleUpperCase('en');
}

// ---------------------------------------------------------------- routing and rendering
function route() {
  const m = location.hash.match(/^#\/trip\/([A-Za-z0-9_-]{1,64})$/);
  return m ? { name: 'trip', id: m[1] } : { name: 'trips' };
}

let titleObserver = null;
function watchLargeTitle() {
  if (titleObserver) titleObserver.disconnect();
  const nav = document.getElementById('navbar');
  const title = $app.querySelector('.large-title');
  if (!nav || !title || !('IntersectionObserver' in window)) return;
  titleObserver = new IntersectionObserver(([entry]) => nav.classList.toggle('collapsed', !entry.isIntersecting),
    { rootMargin: `-${nav.offsetHeight}px 0px 0px 0px` });
  titleObserver.observe(title);
  onScroll();
}
function onScroll() {
  const nav = document.getElementById('navbar');
  if (nav) nav.classList.toggle('scrolled', window.scrollY > 0);
  markDayInView();
}
addEventListener('scroll', onScroll, { passive: true });

function captureRows() {
  const map = new Map();
  if (!state.flip) return map;
  for (const el of $app.querySelectorAll('[data-id]')) map.set(el.dataset.id, el.getBoundingClientRect().top);
  return map;
}
function animateRows(before) {
  state.flip = false;
  if (!before.size || !motionOK()) return;
  for (const el of $app.querySelectorAll('[data-id]')) {
    const old = before.get(el.dataset.id);
    const delta = old == null ? 0 : old - el.getBoundingClientRect().top;
    if (delta) el.animate([{ transform: `translateY(${delta}px)` }, { transform: 'none' }], { duration: 250, easing: 'ease-out' });
  }
}

function render({ newScreen = false } = {}) {
  const r = route();
  const active = document.activeElement;
  const focusKey = active && $app.contains(active) ? active.dataset.focus : null;
  const scrollY = window.scrollY;
  const before = captureRows();
  document.body.classList.toggle('trip-screen', r.name === 'trip');
  $app.replaceChildren(r.name === 'trip' ? tripScreen(r.id) : tripsScreen());
  fitDayIndex();
  watchLargeTitle();
  if (newScreen) placeScreen(r);
  else window.scrollTo(0, scrollY);
  if (focusKey && !newScreen) {
    let el = $app.querySelector(`[data-focus="${CSS.escape(focusKey)}"]`);
    if (el && el.disabled) el = el.parentElement.querySelector('button:not(:disabled)');
    if (el) el.focus({ preventScroll: true });
  }
  animateRows(before);
  state.popId = null;
  state.bounceDay = null;
}

function placeScreen(r) {
  window.scrollTo(0, 0);
  if (r.name !== 'trip' || !state.trips) return;
  const trip = getTrip(r.id);
  if (!trip) return;
  const ti = D.todayIndex(trip, state.today);
  if (ti > 0) {
    const section = document.getElementById(`day-${ti}`);
    if (section) section.scrollIntoView({ block: 'start', behavior: 'instant' });
  }
  if (state.justCreated === trip.id) {
    state.justCreated = null;
    const add = $app.querySelector('[data-focus="add:0"]');
    if (add) add.focus({ preventScroll: true });
  }
}

function navbar({ title, left, right }) {
  return h('header', { class: 'navbar', id: 'navbar' },
    h('div', { class: 'nav-inner' },
      h('div', { class: 'nav-left' }, left),
      h('div', { class: 'nav-title', 'aria-hidden': 'true', text: title }),
      h('div', { class: 'nav-right' }, right)));
}
const bottomBar = (button) => h('div', { class: 'bottom-bar' }, h('div', { class: 'column' }, button));

function appearOnce(screenKey) {
  const play = state.trips && !state.appeared.has(screenKey) && motionOK();
  if (state.trips) state.appeared.add(screenKey);
  return (el, i) => {
    if (play) { el.classList.add('appear'); el.style.setProperty('--i', String(Math.min(i, 12))); }
    return el;
  };
}

// ---------------------------------------------------------------- Trips screen
function tripsScreen() {
  document.title = 'Trips – travel-planner';
  const frag = document.createDocumentFragment();
  frag.append(navbar({
    title: 'Trips',
    right: h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Settings', focus: 'settings', onclick: openSettings }, icon('gear')),
  }));
  const main = h('main', { class: 'content column', id: 'main' }, h('h1', { class: 'large-title', text: 'Trips' }));
  if (state.loadError) main.append(loadError());
  else if (!state.trips) main.append(h('section', { class: 'section', 'aria-hidden': 'true' }, h('ul', { class: 'group' }, [0, 1, 2].map(skeletonRow))));
  else if (!state.trips.length) {
    main.append(h('div', { class: 'empty' }, icon('suitcase'),
      h('h2', { text: 'Plan Your First Trip' }),
      h('p', { text: "Add where you're going and when. We'll lay out the days for you." }),
      h('p', { class: 'empty-note', text: PRIVACY })));
  } else main.append(...tripSections());
  frag.append(main);
  // Nothing can be saved while trips can't load, so the only action offered is Try Again.
  if (!state.loadError) frag.append(bottomBar(h('button', { class: 'btn-primary', type: 'button', focus: 'newtrip', onclick: () => openTripSheet(null) }, 'New Trip')));
  return frag;
}

function skeletonRow() {
  return h('li', { class: 'skeleton-row' }, h('span', { class: 'skel circle' }),
    h('span', { class: 'row-text' }, h('span', { class: 'skel', style: { width: '55%' } }), h('span', { class: 'skel', style: { width: '75%', 'margin-top': '8px' } })));
}

function loadError() {
  return h('div', { class: 'error-block', role: 'alert' },
    icon('alert'),
    h('h2', { text: "Can't Reach Your Trips" }),
    h('p', { text: "Couldn't load your trips. Check that the app is running, then try again." }),
    h('button', { class: 'btn-bordered', type: 'button', focus: 'retry', onclick: load }, 'Try Again'));
}

function tripSections() {
  const { upcoming, past } = D.groupTrips(state.trips, state.today);
  const anim = appearOnce('trips');
  let n = 0;
  const upcomingRows = upcoming.length
    ? upcoming.map((t) => anim(tripRow(t), n++))
    : [h('li', null, h('div', { class: 'row hint', text: 'No upcoming trips. Tap New Trip to plan one.' }))];
  const out = [h('section', { class: 'section', 'aria-labelledby': 'h-upcoming' },
    h('div', { class: 'section-header' }, h('h2', { id: 'h-upcoming', text: 'Upcoming' })),
    h('ul', { class: 'group' }, upcomingRows))];
  if (past.length) {
    const toggle = h('button', {
      class: 'row past-toggle', type: 'button', focus: 'past', 'aria-expanded': String(state.pastOpen),
      onclick: () => { state.pastOpen = !state.pastOpen; render(); },
    }, h('span', { text: `Past (${past.length})` }), icon('chevronRight', 'chev'));
    out.push(h('section', { class: 'section', 'aria-label': 'Past' },
      h('ul', { class: 'group' }, anim(h('li', null, toggle), n++), state.pastOpen ? past.map((t) => tripRow(t)) : null)));
  }
  return out;
}

function tripRow(trip) {
  const status = D.tripStatus(trip, state.today);
  let capsule = null;
  if (status.kind === 'today') capsule = h('span', { class: 'capsule today', text: 'Today' });
  else if (status.kind === 'upcoming') capsule = h('span', { class: 'capsule', text: D.countdownLabel(status.inDays) });
  return h('li', { class: `trip accent-${trip.accent ?? 0}` },
    h('a', { class: 'row trip-row', href: `#/trip/${trip.id}`, focus: `trip:${trip.id}` },
      trip.photo ? tripThumb(trip) : letterTile(trip),
      h('span', { class: 'row-text' },
        h('span', { class: 'headline one-line', text: trip.destination }),
        h('span', { class: 'subhead' }, unbreakable(D.tripSubtitle(trip)))),
      capsule, icon('chevronRight', 'chev')));
}

const letterTile = (trip) => h('span', { class: 'letter', 'aria-hidden': 'true', text: firstLetter(trip.destination) });
// A photo that can't be shown (its file is gone) falls back to the trip's usual look.
function photoImg(name, alt, cls, onFail) {
  const img = h('img', { class: cls, src: api.photoUrl(name), alt, decoding: 'async' });
  img.addEventListener('error', () => onFail(img), { once: true });
  return img;
}
const tripThumb = (trip) => photoImg(trip.photo, `Photo of ${trip.destination}`, 'thumb', (img) => img.replaceWith(letterTile(trip)));
function tripBanner(trip) {
  const figure = h('figure', { class: 'banner' });
  figure.append(photoImg(trip.photo, `Photo of ${trip.destination}`, 'banner-img', () => figure.remove()),
    trip.photoCredit ? h('figcaption', { class: 'credit', text: trip.photoCredit }) : null);
  return figure;
}

// ---------------------------------------------------------------- Trip screen
function tripScreen(id) {
  const trip = getTrip(id);
  const back = h('a', { class: 'nav-back', href: '#/', 'aria-label': 'Back to Trips', focus: 'back' }, icon('chevronLeft'), h('span', { text: 'Trips' }));
  const frag = document.createDocumentFragment();
  if (!trip) {
    document.title = 'Trip – travel-planner';
    frag.append(navbar({ title: '', left: back }));
    const main = h('main', { class: 'content column', id: 'main' });
    if (state.loadError) main.append(loadError());
    else if (!state.trips) main.append(tripSkeleton());
    else {
      main.append(h('div', { class: 'not-found', role: 'alert' },
        h('p', { text: "This trip isn't here anymore." }),
        h('a', { class: 'btn-primary', href: '#/', focus: 'back2' }, 'Back to Trips')));
    }
    frag.append(main);
    return frag;
  }
  document.title = `${trip.destination} – travel-planner`;
  const len = D.tripLength(trip.start, trip.end);
  const ti = D.todayIndex(trip, state.today);
  const addFromBar = () => openActivitySheet(trip.id, { day: ti >= 0 ? ti : nearestDay() });
  frag.append(navbar({
    title: trip.destination,
    left: back,
    right: [textButton('Edit', () => openTripSheet(trip), 'edit'),
      h('button', { class: 'btn-primary btn-small nav-add', type: 'button', focus: 'navadd', onclick: addFromBar }, 'Add Activity')],
  }));
  const anim = appearOnce(`trip:${trip.id}`);
  const days = h('div', { class: 'days' },
    trip.photo ? tripBanner(trip) : null,
    h('div', { class: `title-block accent-${trip.accent ?? 0}` },
      h('h1', { class: 'large-title', text: trip.destination }),
      h('p', { class: 'subhead' }, unbreakable(D.tripSubtitle(trip)))));
  for (let day = 0; day < len; day++) days.append(anim(daySection(trip, day, ti), day));
  const index = h('nav', { class: `day-index accent-${trip.accent ?? 0}`, 'aria-label': 'Days' },
    h('ul', { class: 'group' }, Array.from({ length: len }, (_, day) => indexRow(trip, day, ti))));
  frag.append(h('main', { class: 'content column', id: 'main' }, h('div', { class: 'trip-layout' }, index, days)),
    bottomBar(h('button', { class: 'btn-primary', type: 'button', focus: 'addpinned', onclick: addFromBar }, 'Add Activity')));
  return frag;
}

function tripSkeleton() {
  return h('div', { 'aria-hidden': 'true' },
    h('div', { class: 'skel', style: { width: '60%', height: '34px', margin: '8px 0 12px' } }),
    [0, 1, 2].map(() => h('section', { class: 'section' },
      h('div', { class: 'skel', style: { width: '120px', height: '12px', margin: '0 16px 8px' } }),
      h('ul', { class: 'group' }, skeletonRow(), skeletonRow()))));
}

function todayCapsule(trip, day) {
  const allDone = D.isDayAllDone(trip.activities, day);
  return h('span', { class: `capsule today${state.bounceDay === day ? ' bounce' : ''}`, text: allDone ? 'All done' : 'Today' });
}

function daySection(trip, day, ti) {
  const acts = D.activitiesForDay(trip.activities, day);
  const key = `${trip.id}:${day}`;
  const reorder = state.reorderKey === key && acts.length >= 2;
  const header = h('div', { class: 'section-header day-header' },
    h('h2', { id: `day-${day}-title` },
      h('span', { class: 'day-num', text: `Day ${day + 1}` }),
      h('span', { class: 'day-date', text: ` · ${D.dayDateLabel(trip.start, day)}` })),
    day === ti ? todayCapsule(trip, day) : null,
    acts.length >= 2 ? textButton(reorder ? 'Done' : 'Reorder', () => {
      state.reorderKey = reorder ? null : key;
      render();
    }, `reorder:${day}`, 'small') : null);
  const rows = acts.map((a, i) => activityRow(trip, a, { reorder, first: i === 0, last: i === acts.length - 1 }));
  rows.push(h('li', null, h('button', {
    class: 'row add-row', type: 'button', focus: `add:${day}`, 'aria-label': `Add Activity to Day ${day + 1}`,
    onclick: () => openActivitySheet(trip.id, { day }),
  }, icon('plus'), h('span', { text: 'Add Activity' }))));
  return h('section', { class: 'section day', id: `day-${day}`, 'data-day': day, 'aria-labelledby': `day-${day}-title` },
    header, h('ul', { class: 'group' }, rows));
}

function activityRow(trip, a, { reorder, first, last }) {
  const li = h('li', { class: `act${a.done ? ' done' : ''}${state.popId === a.id ? ' pop' : ''}${reorder ? ' reordering' : ''}`, 'data-id': a.id });
  if (!reorder) {
    li.append(h('button', {
      class: 'check', type: 'button', focus: `check:${a.id}`,
      'aria-label': a.done ? `Mark “${a.title}” not done` : `Mark “${a.title}” done`,
      onclick: () => toggleDone(trip.id, a.id),
    }, h('span', { class: 'check-circle' }, icon('check'))));
  }
  li.append(h('button', { class: 'act-main', type: 'button', focus: `act:${a.id}`, onclick: () => openActivitySheet(trip.id, { activity: a }) },
    a.time ? h('span', { class: 'act-time', text: a.time }) : null,
    h('span', { class: 'act-title', text: a.title }),
    a.notes.trim() ? h('span', { class: 'act-notes', text: a.notes.trim().split('\n')[0] }) : null));
  if (reorder) {
    li.append(h('div', { class: 'move' },
      h('button', { class: 'icon-btn', type: 'button', focus: `up:${a.id}`, 'aria-label': `Move “${a.title}” up`, disabled: first, onclick: () => moveAct(trip.id, a.id, 'up') }, icon('arrowUp')),
      h('button', { class: 'icon-btn', type: 'button', focus: `down:${a.id}`, 'aria-label': `Move “${a.title}” down`, disabled: last, onclick: () => moveAct(trip.id, a.id, 'down') }, icon('arrowDown'))));
  } else {
    if (a.photo) {
      const alt = `Photo of ${a.title}`;
      const thumb = h('button', { class: 'act-photo', type: 'button', focus: `photo:${a.id}`, 'aria-label': `Open ${alt}`, onclick: () => openPhotoViewer(a.photo, alt, a.title) });
      thumb.append(photoImg(a.photo, '', 'thumb', () => thumb.remove()));
      li.append(thumb);
    }
    li.append(icon('chevronRight', 'chev'));
  }
  return li;
}

function indexRow(trip, day, ti) {
  const count = D.activitiesForDay(trip.activities, day).length;
  // Every row starts with the full label; fitDayIndex() shortens all rows together only if one overflows.
  const full = D.dayShortLabel(trip.start, day);
  return h('li', null, h('button', {
    class: 'row', type: 'button', focus: `index:${day}`, 'data-index-day': day,
    onclick: () => {
      const section = document.getElementById(`day-${day}`);
      if (section) section.scrollIntoView({ block: 'start', behavior: motionOK() ? 'smooth' : 'instant' });
      const add = $app.querySelector(`[data-focus="add:${day}"]`);
      if (add) add.focus({ preventScroll: true });
    },
  }, h('span', { class: 'row-text' }, h('span', { class: 'one-line', 'data-full': full, 'data-compact': D.dayCompactLabel(trip.start, day), text: full })),
  day === ti ? h('span', { class: 'capsule today', text: 'Today' }) : null,
  count ? h('span', { class: 'badge', 'aria-label': D.plural(count, 'activity', 'activities'), text: String(count) }) : null));
}

// Day index rows read "Day 1 · Mon 28 Dec"; if any row truly overflows its column, all rows drop
// the weekday together so the list stays consistent.
function fitDayIndex() {
  const index = $app.querySelector('.day-index');
  if (!index || !index.offsetParent) return;
  const labels = [...index.querySelectorAll('.one-line[data-full]')];
  for (const el of labels) el.textContent = el.dataset.full;
  if (labels.some((el) => el.scrollWidth > el.clientWidth)) {
    for (const el of labels) el.textContent = el.dataset.compact;
  }
}
addEventListener('resize', fitDayIndex);

// Marks the day at the top of the view in the wide-screen day index.
function markDayInView() {
  const index = $app.querySelector('.day-index');
  if (!index || !index.offsetParent) return;
  const current = String(nearestDay());
  for (const b of index.querySelectorAll('[data-index-day]')) {
    const on = b.dataset.indexDay === current;
    b.classList.toggle('in-view', on);
    if (on) b.setAttribute('aria-current', 'location'); else b.removeAttribute('aria-current');
  }
}

function nearestDay() {
  const nav = document.getElementById('navbar');
  const top = nav ? nav.getBoundingClientRect().bottom : 0;
  for (const s of $app.querySelectorAll('.day')) if (s.getBoundingClientRect().bottom > top + 60) return Number(s.dataset.day);
  return 0;
}

// ---------------------------------------------------------------- changes that save in the background
function commit(trip) {
  replaceTrip(trip);
  render();
  persist(trip);
}
let retryTimer = null;
let retryDelay = 2000;
function persist(trip) {
  api.queueSave(trip).then(saved, unsaved);
}
// After a save, the trip on screen moves on to the server's new rev, so the next change is not taken for a stale one.
api.onTripStored((stored, baseRev) => {
  const shown = getTrip(stored.id);
  if (shown && shown.rev === baseRev) shown.rev = stored.rev;
});
function retrySaving() {
  clearTimeout(retryTimer);
  api.flush().then(saved, unsaved);
}
function saved() {
  if (api.pendingCount()) return;
  clearTimeout(retryTimer);
  retryDelay = 2000;
  hideToast('save');
}
function unsaved(err) {
  for (const id of (err && err.conflicts) || []) resolveInBackground(id);
  if (err && err.retry === false) { clearTimeout(retryTimer); retryDelay = 2000; hideToast('save'); return; }
  showToast({ kind: 'save', message: "Couldn't save your change. Retrying…", action: 'Try Again', onAction: retrySaving });
  clearTimeout(retryTimer);
  retryTimer = setTimeout(retrySaving, retryDelay);
  retryDelay = Math.min(retryDelay * 2, 30000);
}

// ---------------------------------------------------------------- the same trip changed on another device
function askConflict(mine, current) {
  const name = `“${(current || mine).destination}”`;
  return confirmDialog({
    title: 'Changed on Another Device',
    body: current
      ? `${name} was changed on another device before this change was saved. Keep Mine replaces those changes; Use Latest drops this one.`
      : `${name} was deleted on another device before this change was saved. Keep Mine brings the trip back; Use Latest leaves it deleted.`,
    okLabel: 'Keep Mine',
    cancelLabel: 'Use Latest',
  });
}
function showLatest(id, current) {
  if (current) replaceTrip(current); else state.trips = (state.trips || []).filter((t) => t.id !== id);
  render();
}
const asking = new Set();
async function resolveInBackground(id) {
  const found = api.conflictFor(id);
  if (!found || asking.has(id)) return;
  asking.add(id);
  const keep = await askConflict(found.mine, found.current);
  asking.delete(id);
  if (keep) {
    const trip = api.keepMine(id);
    if (trip) { replaceTrip(trip); render(); }
    retrySaving();
  } else {
    showLatest(id, api.useLatest(id));
    saved();
  }
}
// Sheets wait for the answer: the stored trip, or null when the person chose the latest version instead.
async function saveOrAsk(trip) {
  try {
    return await api.saveTrip(trip);
  } catch (err) {
    if (!err.conflict) throw err;
    if (await askConflict(trip, err.current)) return saveOrAsk({ ...trip, rev: err.current ? err.current.rev : null });
    showLatest(trip.id, err.current);
    return null;
  }
}
const SHOWING_LATEST = 'This trip was changed on another device, so you now see the latest version. Save again to add your change to it.';

function toggleDone(tripId, actId) {
  const trip = getTrip(tripId);
  const act = trip && trip.activities.find((a) => a.id === actId);
  if (!act) return;
  const ti = D.todayIndex(trip, state.today);
  const activities = trip.activities.map((a) => (a.id === actId ? { ...a, done: !a.done } : a));
  if (!act.done) state.popId = actId;
  if (ti >= 0 && act.day === ti && !act.done && D.isDayAllDone(activities, ti)) state.bounceDay = ti;
  commit({ ...trip, activities });
}

function moveAct(tripId, actId, dir) {
  const trip = getTrip(tripId);
  if (!trip) return;
  state.flip = true;
  commit({ ...trip, activities: D.moveActivity(trip.activities, actId, dir) });
}

// ---------------------------------------------------------------- layers: sheets and alerts
const layerStack = [];
function pushLayer(overlay) {
  const opener = document.activeElement;
  const entry = { overlay, opener, openerKey: opener && opener.dataset ? opener.dataset.focus : null };
  for (const l of layerStack) l.overlay.inert = true;
  $app.inert = true;
  layerStack.push(entry);
  $layers.append(overlay);
  document.body.classList.add('modal-open');
  // Start the slide-in now (after a style flush) rather than a couple of frames later, so the sheet
  // never sits still at its starting place where a quick tap would miss what it is about to show.
  void overlay.offsetHeight;
  overlay.classList.add('open');
  return entry;
}
function popLayer(entry, { restoreFocus = true } = {}) {
  const i = layerStack.indexOf(entry);
  if (i < 0) return;
  layerStack.splice(i, 1);
  entry.overlay.classList.remove('open');
  entry.overlay.inert = true;
  setTimeout(() => entry.overlay.remove(), motionOK() ? 320 : 160);
  const top = layerStack[layerStack.length - 1];
  if (top) top.overlay.inert = false;
  else { $app.inert = false; document.body.classList.remove('modal-open'); }
  if (!restoreFocus) return;
  let target = entry.opener && entry.opener.isConnected ? entry.opener : null;
  if (!target && entry.openerKey) target = document.querySelector(`[data-focus="${CSS.escape(entry.openerKey)}"]`);
  if (target) target.focus({ preventScroll: true });
}
function trapFocus(event, container) {
  const items = [...container.querySelectorAll('button:not(:disabled), input, select, textarea, a[href]')]
    .filter((el) => el.offsetParent !== null);
  if (!items.length) return;
  const first = items[0];
  const last = items[items.length - 1];
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
}
let sheetSeq = 0;
function openSheet({ title, left, right, content, primaryLabel, onPrimary, onDismiss }) {
  const titleId = `sheet-title-${++sheetSeq}`;
  const primary = primaryLabel ? h('button', { class: 'btn-primary', type: 'button', disabled: true }, primaryLabel) : null;
  const sheet = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId },
    h('div', { class: 'grabber', 'aria-hidden': 'true' }),
    h('div', { class: 'sheet-header' }, h('div', null, left), h('h2', { class: 'sheet-title', id: titleId, text: title }), h('div', null, right)),
    h('div', { class: 'sheet-body' }, content),
    primary ? h('div', { class: 'sheet-footer' }, primary) : null);
  const overlay = h('div', { class: 'overlay' }, h('div', { class: 'backdrop', onclick: () => onDismiss('backdrop') }), sheet);
  overlay.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); onDismiss('esc'); } else if (e.key === 'Tab') trapFocus(e, sheet);
  });
  let busy = false;
  if (primary) {
    primary.addEventListener('click', async () => {
      if (busy || primary.disabled) return;
      busy = true;
      try { await onPrimary(); } finally { busy = false; }
    });
  }
  const entry = pushLayer(overlay);
  const auto = sheet.querySelector('[autofocus]') || sheet.querySelector('button, input');
  if (auto) auto.focus({ preventScroll: true });
  return { sheet, primary, close: (opts) => popLayer(entry, opts) };
}

function confirmDialog({ title, body, okLabel, cancelLabel = 'Cancel', danger = true }) {
  return new Promise((resolve) => {
    const titleId = `alert-title-${++sheetSeq}`;
    let entry = null;
    const finish = (value) => { popLayer(entry); resolve(value); };
    const cancel = h('button', { type: 'button', onclick: () => finish(false) }, cancelLabel);
    const ok = h('button', { type: 'button', class: danger ? 'danger' : '', onclick: () => finish(true) }, okLabel);
    const alert = h('div', { class: 'alert', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': titleId },
      h('div', { class: 'alert-text' }, h('h2', { id: titleId, text: title }), body ? h('p', { text: body }) : null),
      h('div', { class: 'alert-buttons' }, cancel, ok));
    const overlay = h('div', { class: 'overlay alert-overlay' }, h('div', { class: 'backdrop' }), alert);
    overlay.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); finish(false); } else if (e.key === 'Tab') trapFocus(e, alert);
    });
    entry = pushLayer(overlay);
    cancel.focus();
  });
}

function closeAllLayers() {
  for (const entry of [...layerStack].reverse()) popLayer(entry, { restoreFocus: false });
}

function group(...rows) { return h('ul', { class: 'group' }, rows.map((r) => h('li', null, r))); }
function section(headerText, headerFor, ...children) {
  return h('div', { class: 'section' },
    headerText ? h('div', { class: 'section-header' }, headerFor ? h('label', { for: headerFor, text: headerText }) : h('span', { text: headerText })) : null,
    children);
}

// ---------------------------------------------------------------- New / Edit Trip sheet
function openTripSheet(trip) {
  const editing = !!trip;
  const key = draftKey(editing ? `trip:${trip.id}` : 'trip:new');
  const initial = editing ? { destination: trip.destination, start: trip.start, end: trip.end } : { destination: '', start: '', end: '' };
  const draft = local.get(key);
  const values = { ...initial };
  if (draft && typeof draft === 'object') {
    for (const k of Object.keys(values)) if (typeof draft[k] === 'string') values[k] = draft[k];
  }
  let touched = values.destination.trim() !== '';

  const dest = h('input', {
    id: 'f-dest', class: 'field', type: 'text', autocomplete: 'off', autocapitalize: 'words', enterkeyhint: 'next',
    placeholder: 'City or place, e.g. Lisbon', maxlength: D.MAX_DESTINATION, autofocus: true, 'aria-describedby': 'f-dest-msg',
  });
  const start = h('input', { id: 'f-start', type: 'date', 'aria-describedby': 'f-dates-msg' });
  const end = h('input', { id: 'f-end', type: 'date', 'aria-describedby': 'f-dates-msg' });
  dest.value = values.destination;
  start.value = values.start;
  end.value = values.end;
  const destMsg = h('p', { class: 'group-footer error', id: 'f-dest-msg', 'aria-live': 'polite' });
  const datesMsg = h('p', { class: 'group-footer', id: 'f-dates-msg', 'aria-live': 'polite' });
  const saveMsg = h('p', { class: 'group-footer error', role: 'alert' });
  const photo = photoField({
    photo: editing ? trip.photo : null, credit: editing ? trip.photoCredit : '',
    place: () => dest.value.trim(), altFor: () => `Photo of ${dest.value.trim() || 'this trip'}`,
  });

  const content = [
    section('Destination', 'f-dest', h('div', { class: 'group' }, dest), destMsg),
    section(null, null,
      group(h('div', { class: 'form-row' }, h('label', { for: 'f-start', text: 'Starts' }), start),
        h('div', { class: 'form-row' }, h('label', { for: 'f-end', text: 'Ends' }), end)),
      datesMsg),
    photo.el,
    saveMsg,
  ];
  if (editing) content.push(section(null, null, group(h('button', { class: 'row destructive', type: 'button', onclick: () => remove() }, 'Delete Trip'))));

  const ui = openSheet({
    title: editing ? 'Edit Trip' : 'New Trip',
    left: textButton('Cancel', () => { local.remove(key); ui.close(); }),
    content,
    primaryLabel: editing ? 'Save' : 'Create Trip',
    onPrimary: () => save(),
    onDismiss: () => ui.close(), // backdrop or Esc: the typed draft stays for next time
  });

  function sync(changed) {
    if (changed) {
      const adjusted = D.adjustDates(start.value, end.value, changed);
      start.value = adjusted.start;
      end.value = adjusted.end;
    }
    values.destination = dest.value;
    values.start = start.value;
    values.end = end.value;
    photo.refresh();
    end.min = start.value || '';
    if (values.destination.trim()) touched = true;
    const check = D.checkTripDraft(values);
    destMsg.replaceChildren(touched && check.errors.destination ? errorLine(check.errors.destination) : '');
    datesMsg.classList.toggle('error', !!check.errors.dates);
    datesMsg.replaceChildren(check.errors.dates ? errorLine(check.errors.dates) : (check.days ? D.formatLength(check.days) : ''));
    ui.primary.disabled = !check.ok;
    const same = Object.keys(initial).every((k) => initial[k] === values[k]);
    if (same) local.remove(key); else local.set(key, values);
  }
  dest.addEventListener('input', () => sync());
  dest.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); start.focus(); } });
  start.addEventListener('change', () => sync('start'));
  end.addEventListener('change', () => sync('end'));
  sync();

  async function save() {
    const check = D.checkTripDraft(values);
    if (!check.ok) return;
    const base = editing ? getTrip(trip.id) : null;
    if (editing && !base) { saveMsg.replaceChildren(errorLine("This trip isn't here anymore.")); return; }
    let activities = base ? base.activities : [];
    if (base) {
      const info = D.daysToRemove(base, check.days);
      if (info.activityCount) {
        const words = D.removeDaysWording(info);
        if (!await confirmDialog({ title: words.title, body: words.body, okLabel: 'Remove Days' })) return;
        activities = D.moveActivitiesIntoTrip(activities, check.days);
      }
    }
    const next = {
      id: base ? base.id : D.newId(),
      destination: values.destination.trim(),
      start: values.start,
      end: values.end,
      accent: base ? base.accent : null,
      photo: photo.value().photo,
      photoCredit: photo.value().credit,
      rev: base ? base.rev : null,
      activities,
    };
    saveMsg.replaceChildren();
    try {
      const stored = await saveOrAsk(next);
      if (!stored) { saveMsg.replaceChildren(errorLine(SHOWING_LATEST)); return; }
      replaceTrip(stored);
      local.remove(key);
      if (editing) {
        ui.close();
        render();
      } else {
        ui.close({ restoreFocus: false });
        state.justCreated = stored.id;
        location.hash = `#/trip/${stored.id}`;
      }
    } catch {
      saveMsg.replaceChildren(errorLine(SAVE_FAILED));
    }
  }

  async function remove() {
    const base = getTrip(trip.id);
    if (!base) return;
    const words = D.deleteTripWording(base);
    if (!await confirmDialog({ title: words.title, body: words.body, okLabel: 'Delete Trip' })) return;
    try {
      await api.deleteTrip(base.id);
    } catch {
      saveMsg.replaceChildren(errorLine(SAVE_FAILED));
      return;
    }
    state.trips = state.trips.filter((t) => t.id !== base.id);
    local.remove(key);
    ui.close({ restoreFocus: false });
    if (location.hash === '#/' || location.hash === '') render(); else location.hash = '#/';
    showToast({
      kind: 'undo', message: 'Trip deleted', action: 'Undo', duration: 5000,
      onAction: () => { if (!getTrip(base.id)) commit({ ...base, rev: null }); }, // it is gone on purpose: recreate it
    });
  }
}

// ---------------------------------------------------------------- Activity sheet
function openActivitySheet(tripId, { activity = null, day = 0 }) {
  const trip = getTrip(tripId);
  if (!trip) return;
  const len = D.tripLength(trip.start, trip.end);
  const key = draftKey(`act:${tripId}:${activity ? activity.id : 'new'}`);
  const initial = activity
    ? { title: activity.title, day: activity.day, time: activity.time, notes: activity.notes }
    : { title: '', day: Math.min(Math.max(day, 0), len - 1), time: '', notes: '' };
  const values = { ...initial };
  const draft = local.get(key);
  if (draft && typeof draft === 'object') {
    for (const k of ['title', 'time', 'notes']) if (typeof draft[k] === 'string') values[k] = draft[k];
    if (Number.isInteger(draft.day) && draft.day >= 0 && draft.day < len) values.day = draft.day;
  }
  let touched = values.title.trim() !== '';

  const title = h('input', {
    id: 'f-what', class: 'field', type: 'text', autocomplete: 'off', enterkeyhint: 'done', required: true,
    placeholder: 'e.g. Tram 28 to Alfama', maxlength: D.MAX_TITLE, autofocus: true, 'aria-describedby': 'f-what-msg',
  });
  title.value = values.title;
  const titleCell = h('div', { class: 'group' }, title);
  const titleMsg = h('p', { class: 'group-footer', id: 'f-what-msg', 'aria-live': 'polite' });
  const daySelect = h('select', { id: 'f-day' },
    Array.from({ length: len }, (_, i) => h('option', { value: i, text: D.dayLabel(trip.start, i) })));
  daySelect.value = String(values.day);
  const time = h('input', { id: 'f-time', type: 'time', 'aria-describedby': 'f-time-msg' });
  time.value = values.time;
  const clear = textButton('Clear', () => { time.value = ''; sync(); time.focus(); }, null, 'small clear-time');
  const notes = h('textarea', { id: 'f-notes', class: 'field', rows: 4, maxlength: D.MAX_NOTES, placeholder: 'Address, booking number, tips…' });
  notes.value = values.notes;
  const saveMsg = h('p', { class: 'group-footer error', role: 'alert' });
  const photo = photoField({
    photo: activity ? activity.photo || null : null, credit: '',
    altFor: () => `Photo of ${title.value.trim() || 'this activity'}`, onChange: () => sync(),
  });

  const content = [
    section('What', 'f-what', titleCell, titleMsg),
    section(null, null,
      group(h('div', { class: 'form-row' }, h('label', { for: 'f-day', text: 'Day' }), daySelect, icon('chevronUpDown', 'chev')),
        h('div', { class: 'form-row' }, h('label', { for: 'f-time', text: 'Time' }), clear, time)),
      h('p', { class: 'group-footer', id: 'f-time-msg', text: 'Optional' })),
    section('Notes', 'f-notes', h('div', { class: 'group' }, notes)),
    photo.el,
    saveMsg,
  ];
  if (activity) content.push(section(null, null, group(h('button', { class: 'row destructive', type: 'button', onclick: () => remove() }, 'Delete Activity'))));

  const dirty = () => Object.keys(initial).some((k) => initial[k] !== values[k]) || photo.changed();
  async function dismiss() {
    if (dirty()) {
      const discard = await confirmDialog({ title: 'Discard changes?', okLabel: 'Discard', cancelLabel: 'Keep Editing' });
      if (!discard) return;
    }
    local.remove(key);
    ui.close();
  }
  const ui = openSheet({
    title: activity ? 'Edit Activity' : 'New Activity',
    left: textButton('Cancel', dismiss),
    content,
    primaryLabel: activity ? 'Save' : 'Add Activity',
    onPrimary: () => save(),
    onDismiss: dismiss,
  });

  function grow() {
    const line = 22;
    notes.style.height = 'auto';
    const max = line * 10 + 22;
    notes.style.height = `${Math.min(Math.max(notes.scrollHeight, line * 4 + 22), max)}px`;
  }
  function sync() {
    values.title = title.value;
    values.day = Number(daySelect.value);
    values.time = time.value;
    values.notes = notes.value;
    if (values.title.trim()) touched = true;
    const check = D.checkActivityDraft(values);
    const showEmpty = touched && check.empty;
    titleCell.classList.toggle('invalid', showEmpty);
    titleMsg.classList.toggle('error', showEmpty);
    if (showEmpty) title.setAttribute('aria-invalid', 'true'); else title.removeAttribute('aria-invalid');
    titleMsg.replaceChildren(showEmpty ? errorLine('Give the activity a name.') : D.titleCounter(values.title));
    clear.hidden = !values.time;
    ui.primary.disabled = !check.ok;
    if (Object.keys(initial).some((k) => initial[k] !== values[k])) local.set(key, values); else local.remove(key);
  }
  title.addEventListener('input', sync);
  title.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); if (!ui.primary.disabled) ui.primary.click(); } });
  daySelect.addEventListener('change', sync);
  time.addEventListener('input', sync);
  time.addEventListener('change', sync);
  notes.addEventListener('input', () => { grow(); sync(); });
  sync();
  grow();

  async function save() {
    if (!D.checkActivityDraft(values).ok) return;
    const base = getTrip(tripId);
    if (!base) { saveMsg.replaceChildren(errorLine("This trip isn't here anymore.")); return; }
    const old = activity && base.activities.find((a) => a.id === activity.id);
    const next = {
      id: activity ? activity.id : D.newId(),
      day: Math.min(values.day, D.tripLength(base.start, base.end) - 1),
      time: values.time,
      title: values.title.trim(),
      notes: values.notes,
      done: old ? old.done : false,
      photo: photo.value().photo,
    };
    const activities = old ? D.updateActivity(base.activities, next) : D.insertActivity(base.activities, next);
    saveMsg.replaceChildren();
    try {
      const stored = await saveOrAsk({ ...base, activities });
      if (!stored) { saveMsg.replaceChildren(errorLine(SHOWING_LATEST)); return; }
      replaceTrip(stored);
      local.remove(key);
      ui.close();
      render();
    } catch {
      saveMsg.replaceChildren(errorLine(SAVE_FAILED));
    }
  }

  function remove() {
    const base = getTrip(tripId);
    if (!base) return;
    const { list, index, removed } = D.removeActivity(base.activities, activity.id);
    local.remove(key);
    ui.close({ restoreFocus: false });
    if (!removed) return;
    commit({ ...base, activities: list });
    const add = $app.querySelector(`[data-focus="add:${removed.day}"]`);
    if (add) add.focus({ preventScroll: true });
    showToast({
      kind: 'undo', message: 'Activity deleted', action: 'Undo', duration: 5000,
      onAction: () => {
        const t = getTrip(tripId);
        if (!t || t.activities.some((a) => a.id === removed.id)) return;
        const restored = { ...removed, day: Math.min(removed.day, D.tripLength(t.start, t.end) - 1) };
        commit({ ...t, activities: D.restoreActivity(t.activities, restored, index) });
      },
    });
  }
}

// ---------------------------------------------------------------- Photos in sheets
// Makes a picture small on this device: at most 1600 px on its longest side and under 300 KB as JPEG.
// createImageBitmap reads the file without a blob: address, which the page's security policy doesn't allow.
const PHOTO_MAX_PX = 1600;
const PHOTO_MAX_BYTES = 300 * 1024;
async function shrinkPhoto(file) {
  let bitmap;
  try { bitmap = await createImageBitmap(file); } catch { throw new Error('not-photo'); }
  try {
    let scale = Math.min(1, PHOTO_MAX_PX / Math.max(bitmap.width, bitmap.height));
    for (let attempt = 0; attempt < 6; attempt++, scale *= 0.75) {
      const w = Math.max(1, Math.round(bitmap.width * scale));
      const ht = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = h('canvas', { width: w, height: ht });
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#FFFFFF'; // a see-through PNG gets a white background, as JPEG has none
      ctx.fillRect(0, 0, w, ht);
      ctx.drawImage(bitmap, 0, 0, w, ht);
      for (const quality of [0.82, 0.7, 0.6]) {
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
        if (blob && blob.size <= PHOTO_MAX_BYTES) return blob;
      }
    }
    throw new Error('too-big');
  } finally {
    if (bitmap.close) bitmap.close();
  }
}

// The Photo part of a sheet: Add Photo (and Find a Photo when `place` is given), then Replace and Remove.
// Nothing is saved until the sheet is; Remove shows Undo until then.
function photoField({ photo, credit, place = null, altFor, onChange = () => {} }) {
  const original = { photo: photo || null, credit: photo ? credit || '' : '' };
  let current = { ...original };
  const picker = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/*', hidden: true, tabindex: -1, 'aria-hidden': 'true' });
  const msg = h('p', { class: 'group-footer', 'aria-live': 'polite' });
  const body = h('div');
  const el = h('div', { class: 'section photo-section' }, h('div', { class: 'section-header' }, h('span', { text: 'Photo' })), body, msg, picker);
  const say = (text, error = false) => { msg.classList.toggle('error', error); msg.replaceChildren(text ? (error ? errorLine(text) : text) : ''); };

  const set = (next) => { current = next; draw(); onChange(); };
  const pick = () => { say(''); picker.value = ''; picker.click(); };
  picker.addEventListener('change', async () => {
    const file = picker.files && picker.files[0];
    if (!file) return;
    showHud('Preparing photo…');
    try {
      const blob = await shrinkPhoto(file);
      set({ photo: await api.uploadPhoto(blob), credit: '' });
    } catch (err) {
      say(err && (err.message === 'not-photo' || err.status === 415) ? NOT_A_PHOTO
        : err && err.message === 'too-big' ? 'That photo is too large. Choose a smaller picture.'
          : "Couldn't add the photo. Check that the app is running and try again.", true);
    } finally {
      hideHud();
    }
  });

  async function find() {
    const name = place();
    if (!name) return;
    say('');
    showHud('Finding photos…');
    let results = [];
    try { results = await api.findPhotos(name); } catch { results = []; } finally { hideHud(); }
    if (!results.length) { say(noPhotosFound(name)); return; }
    const chosen = await openFindSheet(name, results);
    if (chosen) set({ photo: chosen.photo, credit: chosen.credit || '' });
  }

  const actions = (first) => h('div', { class: 'photo-actions' },
    h('button', { class: 'row', type: 'button', focus: 'photo:add', onclick: pick }, icon('photo'), h('span', { text: first })),
    place ? h('button', { class: 'row', type: 'button', focus: 'photo:find', onclick: find, disabled: !place() }, icon('search'), h('span', { text: 'Find a Photo' })) : null);

  function draw() {
    const rows = [];
    if (current.photo) {
      rows.push(h('li', null, h('img', { class: 'photo-preview', src: api.photoUrl(current.photo), alt: altFor() })));
      rows.push(h('li', null, h('div', { class: 'photo-actions' },
        h('button', { class: 'row', type: 'button', focus: 'photo:replace', onclick: pick }, h('span', { text: 'Replace' })),
        h('button', { class: 'row destructive-text', type: 'button', focus: 'photo:remove', onclick: () => { say(''); set({ photo: null, credit: '' }); } }, h('span', { text: 'Remove' })))));
    } else {
      if (original.photo) {
        rows.push(h('li', null, h('div', { class: 'row' },
          h('span', { class: 'row-text', text: 'Photo will be removed when you save.' }),
          textButton('Undo', () => set({ ...original }), 'photo:undo', 'small'))));
      }
      rows.push(h('li', null, actions('Add Photo')));
    }
    const hadFocus = body.contains(document.activeElement);
    body.replaceChildren(h('ul', { class: 'group' }, rows));
    if (current.photo && current.credit) body.append(h('p', { class: 'group-footer credit', text: current.credit }));
    if (hadFocus) { const next = body.querySelector('button:not(:disabled)'); if (next) next.focus(); }
  }
  draw();
  return {
    el,
    value: () => ({ ...current }),
    changed: () => current.photo !== original.photo,
    refresh() { const b = el.querySelector('[data-focus="photo:find"]'); if (b) b.disabled = !place(); },
  };
}

// Up to six photos from Wikimedia Commons with their credit lines. Resolves to {photo, credit}, or null on Cancel.
function openFindSheet(place, results) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (value) => { if (done) return; done = true; ui.close(); resolve(value); };
    const msg = h('p', { class: 'group-footer error', role: 'alert' });
    const cells = results.map((r, i) => {
      const img = h('img', { src: api.foundPreviewUrl(r.id), alt: `Photo ${i + 1} of ${place}`, loading: 'lazy' });
      const cell = h('li', { class: 'found' },
        h('button', { type: 'button', class: 'found-btn', onclick: () => choose(r) }, img),
        h('p', { class: 'credit', text: r.credit }));
      img.addEventListener('error', () => cell.remove(), { once: true });
      return cell;
    });
    async function choose(r) {
      msg.replaceChildren();
      showHud('Saving photo…');
      try {
        const kept = await api.keepFoundPhoto(r.id);
        hideHud();
        finish(kept);
      } catch {
        hideHud();
        msg.replaceChildren(errorLine("Couldn't get that photo. Try another one, or add your own instead."));
      }
    }
    const ui = openSheet({
      title: 'Find a Photo',
      left: textButton('Cancel', () => finish(null)),
      content: [
        h('p', { class: 'find-intro', text: `Photos of ${place} from Wikimedia Commons. Tap one to use it.` }),
        h('ul', { class: 'found-grid' }, cells),
        msg,
      ],
      onDismiss: () => finish(null),
    });
  });
}

function openPhotoViewer(name, alt, title) {
  const ui = openSheet({
    title,
    right: textButton('Done', () => ui.close(), null, 'strong'),
    content: h('img', { class: 'photo-full', src: api.photoUrl(name), alt }),
    onDismiss: () => ui.close(),
  });
}

// ---------------------------------------------------------------- Settings sheet
function openSettings() {
  const choices = [['auto', 'Automatic'], ['light', 'Light'], ['dark', 'Dark']];
  const choose = (value) => {
    const apply = () => window.tpAppearance.set(value);
    if (motionOK() && document.startViewTransition) document.startViewTransition(apply); else apply();
    buttons.forEach((b, i) => {
      const on = choices[i][0] === value;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    });
  };
  const current = window.tpAppearance.get();
  const buttons = choices.map(([value, label]) => h('button', {
    type: 'button', role: 'radio', 'aria-checked': String(current === value), tabindex: current === value ? 0 : -1,
    onclick: () => choose(value),
  }, label));
  const segmented = h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': 'Appearance' }, buttons);
  segmented.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const i = (buttons.indexOf(document.activeElement) + step + buttons.length) % buttons.length;
    choose(choices[i][0]);
    buttons[i].focus();
  });
  const clearMsg = h('p', { class: 'group-footer', text: 'Deletes every trip with its photos, and everything this app remembers on this device.' });
  const clearBtn = h('button', { class: 'row destructive', type: 'button', onclick: () => clearData() }, 'Clear My Data');
  async function clearData() {
    const ok = await confirmDialog({
      title: 'Clear all data?',
      body: "Every trip, unsaved change and setting will be deleted. This can't be undone.",
      okLabel: 'Clear Data',
    });
    if (!ok) return;
    clearBtn.disabled = true;
    try {
      await api.clearAllData();
    } catch {
      // Some trips may already be gone on the server: show what it holds now, so a stale trip
      // can't be opened and saved back. If even that fails, the list says it couldn't load.
      try {
        state.trips = await api.loadTrips();
        state.loadError = false;
      } catch {
        state.trips = null;
        state.loadError = true;
      }
      render();
      clearBtn.disabled = false;
      clearMsg.classList.add('error');
      clearMsg.replaceChildren(errorLine("Couldn't clear your data. Check that the app is running and try again."));
      return;
    }
    clearTimeout(retryTimer);
    retryDelay = 2000;
    hideToast();
    window.tpAppearance.set('auto');
    state.trips = [];
    state.loadError = false;
    state.pastOpen = false;
    ui.close({ restoreFocus: false });
    if (location.hash === '#/' || location.hash === '') render(); else location.hash = '#/';
    showToast({ kind: 'cleared', message: 'All data cleared', duration: 4000 });
  }
  const ui = openSheet({
    title: 'Settings',
    right: textButton('Done', () => ui.close(), null, 'strong'),
    content: [
      section('Appearance', null, segmented),
      section('Data', null, group(clearBtn), clearMsg),
      section('About', null,
        h('ul', { class: 'group' }, h('li', null, h('div', { class: 'row' }, h('span', { text: 'Version' }), h('span', { class: 'value', text: D.VERSION })))),
        h('p', { class: 'group-footer', text: PRIVACY })),
    ],
    onDismiss: () => ui.close(),
  });
}

// ---------------------------------------------------------------- toast and HUD
let toastTimer = null;
let toastKind = null;
function showToast({ kind, message, action, onAction, duration }) {
  if (toastKind === 'save' && kind !== 'save' && api.pendingCount()) return; // unsaved work is the more important news
  clearTimeout(toastTimer);
  toastKind = kind;
  $toast.replaceChildren(h('span', { class: 'toast-msg', text: message }),
    ...(action ? [h('button', { class: 'toast-btn', type: 'button', onclick: () => { hideToast(); onAction(); } }, action)] : []));
  $toast.classList.add('show');
  if (duration) toastTimer = setTimeout(() => hideToast(kind), duration);
}
function hideToast(kind) {
  if (kind && toastKind !== kind) return;
  clearTimeout(toastTimer);
  toastKind = null;
  $toast.classList.remove('show');
}
function showHud(text) {
  $hud.replaceChildren(h('span', { class: 'spinner', 'aria-hidden': 'true' }), h('span', { text }));
  $hud.hidden = false;
}
function hideHud() { $hud.hidden = true; $hud.replaceChildren(); }

// ---------------------------------------------------------------- loading, today and start-up
async function load() {
  state.loadError = false;
  state.trips = null;
  render();
  const hudTimer = setTimeout(() => showHud(route().name === 'trip' ? 'Loading plan…' : 'Loading trips…'), 1000);
  try {
    state.trips = await api.loadTrips();
  } catch {
    state.loadError = true;
  } finally {
    clearTimeout(hudTimer);
    hideHud();
  }
  render({ newScreen: true });
  if (api.pendingCount()) retrySaving();
}

let midnightTimer = null;
function checkToday() {
  const today = D.todayISO();
  if (today !== state.today) {
    state.today = today;
    render();
  }
  clearTimeout(midnightTimer);
  midnightTimer = setTimeout(checkToday, D.msUntilMidnight() + 500);
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  checkToday();
  if (api.pendingCount()) retrySaving();
});
addEventListener('online', () => { if (api.pendingCount()) retrySaving(); });
addEventListener('hashchange', () => {
  closeAllLayers();
  state.reorderKey = null;
  render({ newScreen: true });
});

checkToday();
load();
