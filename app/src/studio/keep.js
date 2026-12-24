// The new answer, with every part that did not change still the old object.
//
// The board asks the server for the whole studio whenever anything in the project moves,
// and the answer is always brand new objects, so to React every page had changed every
// time: one saved file re-rendered eighty frames, and a frame that re-renders with a new
// page object runs every effect that depends on it. Kept here, a page that is the same as
// it was is the same object it was, and nothing that depends on it does anything at all.
//
// Lists of things with an id are matched by id, so a frame added at the front does not
// make every frame after it look new.
export function keep(was, now) {
  if (Object.is(was, now)) return was;
  if (!was || !now || typeof was !== 'object' || typeof now !== 'object') return now;
  if (Array.isArray(was) !== Array.isArray(now)) return now;

  if (Array.isArray(now)) {
    const byId = now.length && now.every(x => x && typeof x === 'object' && 'id' in x)
      ? new Map(was.filter(x => x && typeof x === 'object').map(x => [x.id, x]))
      : null;
    let same = was.length === now.length;
    const out = now.map((item, i) => {
      const old = byId ? byId.get(item.id) : was[i];
      const kept = old === undefined ? item : keep(old, item);
      if (kept !== was[i]) same = false;
      return kept;
    });
    return same ? was : out;
  }

  const keys = Object.keys(now);
  let same = keys.length === Object.keys(was).length;
  const out = {};
  for (const key of keys) {
    const kept = key in was ? keep(was[key], now[key]) : now[key];
    if (kept !== was[key]) same = false;
    out[key] = kept;
  }
  return same ? was : out;
}

// The same thing for a value built on every render: the old one back while its inputs are
// the same ones, compared one by one.
export function sameInputs(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
  return true;
}
