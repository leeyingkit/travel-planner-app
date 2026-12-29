// Storage boundary for the web client: talks to the app's own server (/api) and keeps
// changes that could not be saved yet in an outbox on this device until they are.
// Every saved trip carries `rev`; a change is sent with the rev it was based on, and the server refuses it (409) when
// the trip was changed elsewhere since. Such a change waits here until the person picks which version to keep.

const TIMEOUT_MS = 8000;
const OUTBOX_KEY = 'tp.outbox';

export class SaveError extends Error {
  constructor(message, { status = 0, body = null, retry = true, conflicts = [] } = {}) {
    super(message);
    this.status = status;
    this.body = body;
    this.retry = retry;          // something may still save by trying again
    this.conflicts = conflicts;  // ids of trips changed elsewhere since this device's change
  }
  get conflict() { return this.status === 409; }
  get current() { return this.body && this.body.trip ? this.body.trip : null; }
}

function readOutbox() {
  try {
    const value = JSON.parse(localStorage.getItem(OUTBOX_KEY) || '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}
let outbox = readOutbox();
const conflicts = new Map(); // trip id -> the server's copy (null when deleted there), while the person decides
let onStored = () => {};
function writeOutbox() {
  try {
    if (Object.keys(outbox).length) localStorage.setItem(OUTBOX_KEY, JSON.stringify(outbox));
    else localStorage.removeItem(OUTBOX_KEY);
  } catch { /* storage full or blocked: the change still lives in memory and keeps retrying */ }
}

async function request(method, path, body, { timeout = TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  const isBlob = typeof Blob !== 'undefined' && body instanceof Blob;
  try {
    const res = await fetch(path, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': isBlob ? body.type : 'application/json' },
      body: body === undefined || isBlob ? body : JSON.stringify(body),
      signal: controller.signal,
      cache: 'no-store',
    });
    if (!res.ok) {
      let payload = null;
      if (res.status === 409) { try { payload = await res.json(); } catch { /* no details */ } }
      throw new SaveError(`HTTP ${res.status}`, { status: res.status, body: payload });
    }
    return res.status === 204 ? null : await res.json();
  } catch (err) {
    throw err instanceof SaveError ? err : new SaveError(err && err.message);
  } finally {
    clearTimeout(timer);
  }
}

// All requests run one after another, so an older change never lands after a newer one.
let chain = Promise.resolve();
function serial(task) {
  const run = chain.then(task, task);
  chain = run.catch(() => {});
  return run;
}

// True when the server's copy already holds exactly this change (the fields the server keeps; rev aside).
const text = (v) => (typeof v === 'string' ? v : '');
function sameContent(mine, theirs) {
  if (!mine || !theirs || mine.id !== theirs.id) return false;
  if (text(mine.destination).trim() !== theirs.destination || mine.start !== theirs.start || mine.end !== theirs.end) return false;
  if (mine.accent != null && mine.accent !== theirs.accent) return false; // no accent: the server picked one
  if ((mine.photo || null) !== (theirs.photo || null) || (mine.photo ? text(mine.photoCredit).trim() : '') !== text(theirs.photoCredit)) return false;
  const a = Array.isArray(mine.activities) ? mine.activities : [];
  const b = Array.isArray(theirs.activities) ? theirs.activities : [];
  return a.length === b.length && a.every((x, i) => x && x.id === b[i].id && x.day === b[i].day
    && text(x.time) === b[i].time && text(x.title).trim() === b[i].title && text(x.notes) === b[i].notes
    && (x.done === undefined ? false : x.done) === b[i].done && (x.photo || null) === (b[i].photo || null));
}

// Sends a whole trip; on success, later local changes built on the same copy move on to the new rev.
// A refusal whose current copy already equals this change means an earlier send landed but its answer was lost
// (Wi-Fi drop, timeout): that is a save, not a change from another device.
async function put(trip) {
  const id = trip.id;
  const base = trip.rev;
  let stored;
  try {
    stored = (await request('PUT', `/api/trips/${encodeURIComponent(id)}`, trip)).trip;
  } catch (err) {
    if (!(err.conflict && sameContent(trip, err.current))) throw err;
    stored = err.current;
  }
  const later = outbox[id];
  if (later && later.op === 'put' && later.trip && later.trip !== trip && later.trip.rev === base) {
    later.trip = { ...later.trip, rev: stored.rev }; // same entry, so "is it still the one I sent?" checks hold
    writeOutbox();
  }
  onStored(stored, base);
  return stored;
}

async function flushNow() {
  let failed = false;
  for (const [id, entry] of Object.entries(outbox)) {
    if (conflicts.has(id)) continue;
    try {
      if (entry.op === 'delete') await request('DELETE', `/api/trips/${encodeURIComponent(id)}`);
      else await put(entry.trip);
      if (outbox[id] === entry) { delete outbox[id]; writeOutbox(); }
    } catch (err) {
      if (err.conflict) conflicts.set(id, err.current);
      else failed = true;
    }
  }
  if (failed || conflicts.size) {
    throw new SaveError('some changes are not saved yet', { retry: failed, conflicts: [...conflicts.keys()] });
  }
}

// Called with (stored trip, rev the change was based on) after every accepted save.
export function onTripStored(fn) {
  onStored = typeof fn === 'function' ? fn : () => {};
}

// The waiting change and the server's copy for a trip changed elsewhere, or null.
export function conflictFor(id) {
  if (!conflicts.has(id) || !outbox[id] || !outbox[id].trip) return null;
  return { mine: outbox[id].trip, current: conflicts.get(id) };
}

// The person keeps this device's version: it is sent again on top of the server's copy. Returns that trip.
export function keepMine(id) {
  const found = conflictFor(id);
  conflicts.delete(id);
  if (!found) return null;
  const trip = { ...found.mine, rev: found.current ? found.current.rev : null };
  outbox[id] = { op: 'put', trip };
  writeOutbox();
  return trip;
}

// The person keeps the other device's version: this device's change is dropped. Returns the server's copy.
export function useLatest(id) {
  const current = conflicts.has(id) ? conflicts.get(id) : null;
  conflicts.delete(id);
  delete outbox[id];
  writeOutbox();
  return current;
}

export function pendingCount() {
  return Object.keys(outbox).length;
}

export function flush() {
  return serial(flushNow);
}

// Loads every trip, with this device's not-yet-saved changes laid over the server's copy.
// Unsaved changes are not sent first, so the plan shows at once; the caller retries them after. A change based on an
// older copy than the server's is not laid over it: the newer copy shows, and the retry asks which to keep.
export function loadTrips() {
  return serial(async () => {
    const data = await request('GET', '/api/trips');
    const trips = Array.isArray(data && data.trips) ? data.trips : [];
    const byId = new Map(trips.map((t) => [t.id, t]));
    for (const [id, entry] of Object.entries(outbox)) {
      if (entry.op === 'delete') byId.delete(id);
      else if (!entry.trip) continue;
      else if (entry.trip.rev == null || (byId.has(id) && byId.get(id).rev === entry.trip.rev)) byId.set(id, entry.trip);
    }
    return [...byId.values()];
  });
}

// Saves a trip and waits for the answer (used by sheets, which stay open when it fails).
export function saveTrip(trip) {
  return serial(async () => {
    const before = outbox[trip.id];
    const stored = await put(trip);
    if (outbox[trip.id] === before) { delete outbox[trip.id]; conflicts.delete(trip.id); writeOutbox(); }
    return stored;
  });
}

export function deleteTrip(id) {
  return serial(async () => {
    const before = outbox[id];
    await request('DELETE', `/api/trips/${encodeURIComponent(id)}`);
    if (outbox[id] === before) { delete outbox[id]; conflicts.delete(id); writeOutbox(); }
  });
}

// Clear my data: deletes every trip on the server, then forgets everything this app keeps on
// this device (every tp.* key: outbox, drafts, appearance). If a delete fails nothing local is
// removed, so trying again finishes the job.
export function clearAllData() {
  return serial(async () => {
    const data = await request('GET', '/api/trips');
    const trips = Array.isArray(data && data.trips) ? data.trips : [];
    for (const t of trips) await request('DELETE', `/api/trips/${encodeURIComponent(t.id)}`);
    await request('POST', '/api/photos/unused', {}); // photos of deleted trips are deleted now, not a minute later
    outbox = {};
    try {
      const keys = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith('tp.')) keys.push(k);
      }
      keys.forEach((k) => localStorage.removeItem(k));
    } catch { /* storage blocked: nothing was kept there */ }
  });
}

// Keeps a change on this device and sends it; rejects while it is not saved yet (it stays queued).
export function queueSave(trip) {
  outbox[trip.id] = { op: 'put', trip };
  writeOutbox();
  return flush();
}

// ---------------------------------------------------------------- photos
// Photos are separate files on the server; a trip or activity keeps only the name these return.
// They do not wait in the outbox: the sheet that adds one waits for the answer.
// Static site: photos are kept in this browser; the product's server code serves them (static-server.js).
export const photoUrl = (name) => globalThis.TravelPlannerStatic.photoUrl(name);

// Stores a JPEG (already made small on this device). Resolves to the new photo's name.
export async function uploadPhoto(blob) {
  const data = await request('POST', '/api/photos', blob, { timeout: 30000 });
  return data.photo;
}

// Find a Photo: the server looks up only this place name on Wikimedia Commons. Resolves to [{id, credit}].
export async function findPhotos(place) {
  const data = await request('POST', '/api/find', { place }, { timeout: 20000 });
  return Array.isArray(data && data.results) ? data.results : [];
}
export const foundPreviewUrl = (id) => `/api/find/${encodeURIComponent(id)}/preview`;

// The server downloads the chosen result and keeps it like an upload. Resolves to {photo, credit}.
export function keepFoundPhoto(id) {
  return request('POST', `/api/find/${encodeURIComponent(id)}`, {}, { timeout: 30000 });
}
