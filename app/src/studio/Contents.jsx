import React, { useEffect, useMemo, useRef, useState } from 'react';
import { find } from './api.js';

// What is on this board, as a list: the sections in their order, and the frames in each
// one in theirs.
//
// A board is a place, and a place can be walked. But eighty screens laid out across a
// wall is a place you have to remember your way around, and the one you want is often
// off the edge of the window with nothing to say where. So the same board is also a
// table of contents, in the corner, and pressing a line in it takes the board there.
//
// Typing in it is the same list, narrowed: by name first, because that is what anybody
// remembers, and then by what is written inside the frames, because a word from a
// headline is often all you have. The second half is the server's answer, not ours: it
// reads the pages.
export function Contents({ bands, frames, selected, onPick, onPickSection }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [found, setFound] = useState(null);
  const box = useRef(null);
  const asked = useRef(0);
  const word = q.trim();

  // One ask per pause, not one per letter: a board of eighty frames is eighty files.
  useEffect(() => {
    if (word.length < 2) { setFound(null); return; }
    const mine = ++asked.current;
    const id = setTimeout(() => {
      find(word)
        .then(answer => { if (mine === asked.current) setFound(answer); })
        .catch(() => { if (mine === asked.current) setFound(null); });
    }, 140);
    return () => clearTimeout(id);
  }, [word]);

  // A press anywhere else shuts it, the board included: it is a panel over the work, and
  // the way back to the work is to touch the work. What was typed in it stays, so opening
  // it again is where you left off.
  useEffect(() => {
    if (!open) return;
    const away = ev => {
      if (box.current && box.current.contains(ev.target)) return;
      setOpen(false);
    };
    window.addEventListener('pointerdown', away, true);
    return () => window.removeEventListener('pointerdown', away, true);
  }, [open, word]);

  const byId = useMemo(() => Object.fromEntries(frames.map(f => [f.id, f])), [frames]);
  const sectionOf = useMemo(() => {
    const out = {};
    for (const band of bands) out[band.id] = band.name;
    return out;
  }, [bands]);

  // The board itself, in order: every section, and the frames in it.
  const walk = useMemo(() => bands.map(band => ({
    band,
    rows: frames.filter(f => f.section === band.id)
  })), [bands, frames]);

  const has = text => String(text || '').toLowerCase().includes(word.toLowerCase());

  // Narrowed by what is typed. A frame whose name matches comes first and keeps its
  // section; a frame that only says the word inside is listed under what it says, with
  // the line that said it.
  const named = word.length > 1 ? frames.filter(f => has(f.title)) : [];
  const inside = word.length > 1 && found
    ? (found.inside || [])
      .filter(hit => !named.some(f => f.id === hit.id))
      .map(hit => ({ ...hit, line: hit.hits && hit.hits[0] ? hit.hits[0].text : '' }))
    : [];

  const take = id => {
    if (!byId[id] && !frames.some(f => f.id === id)) return;
    onPick(id);
  };

  // The panel is a rail down the left edge of the board rather than a card that grows
  // out of its button: one shape, one height, whether it is holding eighty names or
  // three answers to a search. A list that changes size under the hand it is being read
  // with is a list you lose your place in.
  return (
    <div className="st-contents" ref={box} onPointerDown={e => e.stopPropagation()}>
      {open ? (
        <div className="st-contents-panel">
          <div className="st-contents-find">
            <input
              className="st-contents-box"
              placeholder="Search this board"
              value={q}
              autoFocus
              onChange={e => setQ(e.target.value)}
              onKeyDown={e => {
                if (e.key !== 'Escape') return;
                if (q) setQ('');
                else setOpen(false);
              }}
            />
            {q ? (
              <button className="st-contents-clear" title="Clear" onClick={() => setQ('')}>&times;</button>
            ) : null}
          </div>

          {/* `st-scrolls` is how the board knows to leave the wheel alone here: this
              list scrolls, and the board must not move under it. */}
          <div className="st-contents-list st-scrolls">
            {word.length > 1 ? (
              <>
                {!named.length && !inside.length ? (
                  <p className="st-contents-none">
                    {found ? 'Nothing by that name, and nothing says it.' : 'Looking...'}
                  </p>
                ) : null}

                {named.length ? <p className="st-contents-what">Frames</p> : null}
                {named.map(f => (
                  <button
                    key={'name:' + f.id}
                    className={'st-contents-row' + (f.id === selected ? ' is-at' : '')}
                    onClick={() => take(f.id)}
                  >
                    <b>{f.title}</b>
                    <span>{sectionOf[f.section] || ''}</span>
                  </button>
                ))}

                {inside.length ? <p className="st-contents-what">Inside frames</p> : null}
                {inside.map(hit => (
                  <button
                    key={'inside:' + hit.id}
                    className={'st-contents-row' + (hit.id === selected ? ' is-at' : '')}
                    onClick={() => take(hit.id)}
                  >
                    <b>{hit.title}</b>
                    <span>{hit.line || sectionOf[(byId[hit.id] || {}).section] || ''}</span>
                  </button>
                ))}
              </>
            ) : (
              walk.map(({ band, rows }) => (
                <div className="st-contents-part" key={band.id}>
                  <button
                    className="st-contents-head"
                    title="Bring this whole section into the window"
                    onClick={() => onPickSection && onPickSection(band.id)}
                  >
                    <b>{band.name}</b>
                    <span>{rows.length}</span>
                  </button>
                  {rows.map(f => (
                    <button
                      key={f.id}
                      className={'st-contents-row' + (f.id === selected ? ' is-at' : '')}
                      onClick={() => take(f.id)}
                    >
                      <b>{f.title}</b>
                    </button>
                  ))}
                  {!rows.length ? <p className="st-contents-empty">Nothing in it yet</p> : null}
                </div>
              ))
            )}
          </div>
        </div>
      ) : null}

      <button
        className={'st-fit st-contents-open' + (open ? ' is-open' : '')}
        title="What is on this board"
        aria-label="What is on this board"
        onClick={() => setOpen(v => !v)}
      >
        <ListIcon />
      </button>
    </div>
  );
}

function ListIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 15 15" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
      <path d="M2 4h11M2 7.5h11M2 11h7" />
    </svg>
  );
}
