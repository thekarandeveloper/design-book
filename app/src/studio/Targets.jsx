// What the design on this board is for, chosen rather than typed.
//
// Everything pressed here is saved at once and becomes instructions in the rules file every
// agent reads, a line in every copied prompt, and something the check looks for. So the page
// also shows those instructions as they stand: a target nobody can see the effect of is a
// setting people press once and stop believing in.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { getTargets, putTargets, getSections, onStudioChanged } from './api.js';

const same = (a, b) => JSON.stringify(a || {}) === JSON.stringify(b || {});

export function Targets() {
  const [data, setData] = useState(null);
  const [names, setNames] = useState([]);
  const [section, setSection] = useState('');
  const [error, setError] = useState('');
  const editing = useRef(false);

  const load = useCallback(() => {
    if (editing.current) return;
    getTargets().then(d => { if (d.options) setData(d); }).catch(err => setError(String(err.message || err)));
    getSections().then(s => setNames(s || [])).catch(() => {});
  }, []);
  useEffect(() => { load(); return onStudioChanged(load); }, [load]);

  // One save at a time, in the order they were pressed: two answers crossing on the way
  // would leave the earlier press as the one that was kept.
  const line = useRef(Promise.resolve());
  const here = useRef('');
  here.current = section;
  const save = next => {
    const at = section;
    const clean = Object.fromEntries(Object.entries(next).filter(([, v]) => v && (!Array.isArray(v) || v.length)));
    setData(d => ({ ...d, ...(at ? { sections: { ...d.sections, [at]: clean } } : { targets: clean }) }));
    line.current = line.current.then(() => putTargets(clean, at))
      .then(d => { setError(''); if (d && d.options) setData(was => ({ ...was, says: d.says })); })
      .catch(err => { setError(String(err.message || err)); load(); });
  };

  if (!data) return <div className="st-doc"><div className="st-doc-inner"><p className="st-note-line">{error || 'Reading the targets...'}</p></div></div>;

  const { options } = data;
  const board = data.targets || {};
  const mine = section ? (data.sections || {})[section] || {} : board;
  // What a section does not answer for itself, it takes from the board.
  const seen = { ...board, ...mine };
  const set = (key, value) => {
    const next = { ...mine };
    if (value) next[key] = value; else delete next[key];
    save(next);
  };
  const order = seen.priorities || [];
  const toggle = p => set('priorities', order.includes(p) ? order.filter(o => o !== p) : [...order, p]);
  const words = ({ audience, action, measure, avoid }) => Object.fromEntries(Object.entries({ audience, action, measure, avoid }).filter(([, v]) => v));
  const chosen = section && names.find(s => s.id === section);
  const says = (data.says || {})[section] || (data.says || {})[''] || [];

  return (
    <div className="st-doc">
      <div className="st-doc-inner st-targets">
        <div className="st-targets-form">
          <h2>Design targets</h2>
          <p className="st-note-line">
            What the work on this board has to do. Agents design to these, and the check looks for them.
          </p>
          {error ? <div className="st-banner st-bad">{error}</div> : null}

          {names.length > 1 ? (
            <div className="st-targets-row">
              <label htmlFor="st-target-for">For</label>
              <select id="st-target-for" value={section} onChange={e => setSection(e.target.value)}>
                <option value="">The whole board</option>
                {names.map(s => <option key={s.id} value={s.id}>{s.name}{(data.sections || {})[s.id] ? ' (its own)' : ''}</option>)}
              </select>
              {Object.keys(mine).length ? <button className="st-chipbtn" onClick={() => save({})}>{section ? 'Use the board\u2019s' : 'Clear'}</button> : null}
            </div>
          ) : Object.keys(mine).length ? (
            <div className="st-targets-row"><button className="st-chipbtn" onClick={() => save({})}>Clear</button></div>
          ) : null}

          <h3>Start from</h3>
          <div className="st-targets-presets">
            {Object.entries(options.presets).map(([id, p]) => {
              const { audience, action, measure, avoid, ...rest } = mine;
              return (
                <button key={id} aria-pressed={same(rest, p.set)} title={p.about} onClick={() => save({ ...p.set, ...words(mine) })}>{p.label}</button>
              );
            })}
          </div>

          <h3>It has to</h3>
          <div className="st-targets-cards" role="radiogroup" aria-label="What it has to do">
            {Object.entries(options.goal).map(([id, g]) => (
              <button key={id} role="radio" aria-checked={seen.goal === id} onClick={() => set('goal', mine.goal === id ? '' : id)}>
                <b>{g.label}</b><span>{g.about}</span>
              </button>
            ))}
          </div>

          <h3>What matters most</h3>
          <p className="st-note-line">Press them in order. When two pull apart, the lower number wins.</p>
          <div className="st-targets-cards">
            {Object.entries(options.priorities).map(([id, p]) => (
              <button key={id} aria-pressed={order.includes(id)} onClick={() => toggle(id)}>
                <b>{p.label}{order.includes(id) ? <em>{order.indexOf(id) + 1}</em> : null}</b><span>{p.about}</span>
              </button>
            ))}
          </div>

          <h3>How far to go</h3>
          <div className="st-targets-dials">
            {Object.entries(options.dials).map(([id, d]) => (
              <div key={id}>
                <span id={`st-dial-${id}`}>{d.label}</span>
                <div className="st-segmented" role="radiogroup" aria-labelledby={`st-dial-${id}`}>
                  {Object.entries(d.options).map(([o, says]) => (
                    <button key={o} role="radio" aria-checked={seen[id] === o} className={seen[id] === o ? 'is-on' : ''} title={says.about} onClick={() => set(id, mine[id] === o ? '' : o)}>{says.label}</button>
                  ))}
                </div>
              </div>
            ))}
          </div>

          <h3>In your words</h3>
          <div className="st-targets-words">
            {Object.entries(options.words).map(([id, w]) => (
              <Said key={section + id} label={w.label} hint={section && board[id] ? board[id] : w.hint} value={mine[id] || ''}
                onEditing={on => { editing.current = on; }} onSave={v => set(id, v)} />
            ))}
          </div>
        </div>

        <aside className="st-targets-says" aria-live="polite">
          <h3>What agents are told{chosen ? `, for ${chosen.name}` : ''}</h3>
          {says.length
            ? <ul>{says.map((l, i) => <li key={i}>{l}</li>)}</ul>
            : <p className="st-note-line">Nothing yet. Pick a starting point and it is written here.</p>}
        </aside>
      </div>
    </div>
  );
}

// Saved when you leave the box or press Return, not on every letter.
function Said({ label, hint, value, onSave, onEditing }) {
  const [now, setNow] = useState(value);
  useEffect(() => setNow(value), [value]);
  const done = () => { onEditing(false); if (now.trim() !== value) onSave(now.trim()); };
  return (
    <label>
      <span>{label}</span>
      <input value={now} placeholder={hint} maxLength={300} onFocus={() => onEditing(true)} onBlur={done}
        onChange={e => setNow(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') e.target.blur(); }} />
    </label>
  );
}
