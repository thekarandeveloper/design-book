import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Render } from '@puckeditor/core';
import { puckConfig } from 'virtual:studio-catalog';
import { Board } from './Board.jsx';
import { useTier } from './awake.js';
import { getPage, putPositions, putSections, putArrange, isReady, measurePage, onMeasure, ensurePoster, onPoster, renameFrame, deleteFrame, checkFrame, getStudio, onStudioChanged } from './api.js';
import { ExportDialog, SectionExportDialog } from './ExportDialog.jsx';
import { Setup } from './Setup.jsx';

// Every screen on one board.
//
// A live route is an iframe pointed straight at the project's own dev server, so its hot
// reload keeps working and what you see is the real page. A screen the board owns is
// rendered into the board directly, so a component edit redraws all of them at once.
//
// Which section a frame is in, where it sits in that section's line, and how big it is
// are the board's business and are kept in the `.designbook` file beside the folder, so the
// board is the same board on any machine that opens it.

const GAP = 132;     // between frames in a line
// What a section's box leaves around the frames inside it, on all four sides. A box that
// touches the work reads as a crop of it rather than as something holding it, and a row
// of screens with no air round them reads as one wall rather than as five screens.
const PAD = 120;
// The narrowest a box is drawn, however little is in it. An empty section is still
// somewhere a frame can be dropped, so it has to be a target you can aim at.
const MIN_SECTION = 760;
// Air between one section's box and the next, where the next one's name sits. A name is
// drawn on screen rather than in the world, so the gap has to be wide enough that there
// is still a name's worth of it at the zoom a whole board is read at.
const BETWEEN = 320;

// A frame is left alone for this long after it has been measured, even if its own file
// is saved again: a spell of work on a page is many saves, and measuring is a real page
// load that moves every frame under it.
const SETTLE = 20000;

// Whether a measurement is different enough from the height the frame already has to be
// worth writing down.
//
// A page with an animation on it, or a font that lands late, measures a few pixels
// differently every time, and a board whose frames all move by four pixels is a board
// that shuffles. So the difference has to be one somebody could see: 24 pixels, or one
// per cent of a long page.
const worth = (height, was) => {
  const had = Number(was) || 0;
  return !had || Math.abs(height - had) >= Math.max(24, Math.round(had * 0.01));
};

const ask = message => window.parent.postMessage(message, '*');

// Alt-click inside a frame: the page says which file and line it came from, and the
// board hands that to the editor. The frame is another origin, so this is the only way
// anything inside it can speak, and it is the whole conversation.
if (typeof window !== 'undefined' && !window.__canvasSourceListener) {
  window.__canvasSourceListener = true;
  window.addEventListener('message', ev => {
    const m = ev.data;
    if (!m || m.type !== 'canvas:source' || !m.file) return;
    const line = Number(String(m.loc || '').split(':')[0]) || 0;
    ask({ type: 'openRepoFile', file: m.file, line });
  });
}

export function PagesBoard({ studio: initial, onSelect, onSection, focus }) {
  const [studio, setStudio] = useState(initial);
  const [docs, setDocs] = useState({});
  const [edits, setEdits] = useState({});
  const [bands, setBands] = useState(initial?.sections || []);
  const [arrange, setArrange] = useState(initial?.arrange || 'across');
  useEffect(() => { if (studio?.arrange) setArrange(studio.arrange); }, [studio?.arrange]);
  const onArrange = useCallback(next => {
    setArrange(next);
    putArrange(next).catch(() => {});
  }, []);
  const [measuring, setMeasuring] = useState(null);
  // Which frames scroll sideways, and by how much. A screen scrolls down and that is what
  // it is for; a screen that scrolls across has something wider than the screen, and that
  // is a mistake whatever the device. It is found when the frame is measured, so it is
  // known without anybody asking.
  const [sideways, setSideways] = useState({});
  // How tall each page really is, as measured. A frame whose page is no taller than it
  // has nothing to scroll, and a frame with nothing to scroll must not take the wheel.
  const [natural, setNatural] = useState({});
  // How many times something in the project changed. A frame that was running while it
  // did has a picture that is out of date, and says so when it stops running.
  const [epoch, setEpoch] = useState(0);
  // Which frame is chosen.
  const [chosen, setChosen] = useState('');
  // How many times each frame has been asked to load its page again. The number is the
  // ask: a frame throws away what it has and starts over when its number changes.
  const [reloads, setReloads] = useState({});
  const onReload = useCallback(id => {
    setReloads(was => ({ ...was, [id]: (was[id] || 0) + 1 }));
  }, []);
  const [note, setNote] = useState({});
  const [exporting, setExporting] = useState(null);
  const [exportingSection, setExportingSection] = useState(null); // { section, kind }
  const saveTimer = useRef(null);

  // A word on the frame itself, so an action that happened somewhere else says so where
  // it was asked for.
  const say = useCallback((id, text) => {
    setNote(n => ({ ...n, [id]: text }));
    setTimeout(() => setNote(n => { const next = { ...n }; delete next[id]; return next; }), 2400);
  }, []);

  // The frame's name, which is what you say when you talk about it. Its whole path is on
  // the button as a tooltip, for when that is what you need instead.
  //
  // Copying goes through the editor's own clipboard, which is allowed everywhere; the
  // page's own is tried too, for a board opened in a browser.
  const copyName = useCallback(page => {
    // With a line break after it, so pasting leaves the cursor on its own line.
    const text = page.title + '\n';
    ask({ type: 'copy', text });
    try { navigator.clipboard && navigator.clipboard.writeText(text); } catch (_) {}
    say(page.id, 'name copied');
  }, [say]);

  useEffect(() => { setStudio(initial); }, [initial]);
  // The server owns the section list; a drag shows its result at once and then saves it.
  useEffect(() => { setBands(initial?.sections || []); }, [initial]);
  useEffect(() => { if (studio?.sections) setBands(studio.sections); }, [studio?.sections]);

  const reload = useCallback(() => getStudio().then(setStudio).catch(() => {}), []);

  // When the board last heard that something in the project changed. That is the one
  // reason a frame which fits its content measures itself again, so it is kept rather
  // than acted on: a measurement must never be the thing that starts the next one.
  const heard = useRef(0);

  // A route added or removed anywhere lands on the board without a refresh.
  useEffect(() => onStudioChanged(() => { heard.current = Date.now(); setEpoch(n => n + 1); reload(); }), [reload]);

  const puckIds = (studio?.pages || []).filter(p => p.kind === 'puck').map(p => p.id);

  useEffect(() => {
    let alive = true;
    Promise.all(puckIds.map(id => getPage(id).then(doc => [id, doc], () => null)))
      .then(pairs => { if (alive) setDocs(Object.fromEntries(pairs.filter(Boolean))); });
    return () => { alive = false; };
  }, [puckIds.join(',')]);

  // A project's dev server takes a few seconds, and its routes only exist on the board
  // once it has answered. Ask again until it has, then stop.
  useEffect(() => {
    if (!studio?.live?.configured || studio.live.status === 'running') return;
    const id = setInterval(() => {
      getStudio().then(next => {
        setStudio(next);
        if (next?.live?.status === 'running') clearInterval(id);
      }).catch(() => {});
    }, 2000);
    return () => clearInterval(id);
  }, [studio?.live?.configured, studio?.live?.status]);

  const save = useCallback((id, patch) => {
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      putPositions({ [id]: patch }).catch(() => {});
    }, 250);
  }, []);

  // What a frame looks like here until the server is asked again.
  //
  // It has to be held, not just sent: the board server does not hand its own saves back
  // any more, because hearing one was what sent a frame off to measure itself again.
  const onResize = useCallback((id, width, height, done, fit) => {
    // `fit` says what this height means: true for one the frame measured off its own
    // content, false for one somebody chose, and nothing at all to leave that as it is.
    const choice = typeof fit === 'boolean' ? { fit } : null;
    setEdits(e => ({ ...e, [id]: { ...e[id], width, height, ...choice } }));
    if (done) save(id, { width, height, ...choice });
  }, [save]);

  // The natural height of what a frame is showing.
  //
  // A live frame is another origin and cannot be measured from here, so the same page is
  // fetched once through this server and measured there. The frame you are looking at is
  // untouched, which is why its hot reload still works.
  // The device drawn round a frame, on or off, one frame at a time.
  //
  // It is a property of the frame and not of the page, so it is saved to the board file
  // beside the frame's size and the page is never edited: two frames of the same page can
  // be shown differently, and a board opened on another machine looks the same. The server
  // takes the band off the frame's size and asks for the page without the device, so the
  // list has to come back before the frame is redrawn.
  const onBezel = useCallback((id, next) => {
    putPositions({ [id]: { bezel: next } }).then(reload).catch(() => {});
  }, [reload]);

  // Every frame in one go, which is how a device is chosen: a section is shown on one
  // device or it is a section of mixed-up frames.
  const onDevice = useCallback((ids, device) => {
    if (!ids.length) return;
    const patch = {};
    for (const id of ids) patch[id] = { device };
    putPositions(patch).then(reload).catch(() => {});
  }, [reload]);

  const onFit = useCallback(frame => {
    const page = (studio?.pages || []).find(p => p.id === frame.id);
    if (!page) return;
    if (!page.url) {
      // A screen the board renders itself is in this document already.
      const node = document.querySelector(`[data-frame="${CSS.escape(page.id)}"] > *`);
      if (node) onResize(page.id, frame.width, Math.ceil(node.scrollHeight) + 2, true, true);
      return;
    }
    // The choice is saved as it is made, not when the height lands: fitting is a
    // standing choice, and a page that is already the right height measures the same
    // and writes nothing at all.
    setEdits(e => ({ ...e, [page.id]: { ...e[page.id], fit: true } }));
    save(page.id, { fit: true });
    setMeasuring({ id: page.id, url: page.url, width: frame.width, fit: true, viewport: viewportFor(frame.height), was: frame.height });
  }, [studio, onResize, save]);

  // A frame whose height nobody has chosen measures itself once, so a page taller than
  // the default is not cut off before you have touched anything.
  //
  // Only the ones you are looking at, though, and one at a time. Measuring is a real
  // page load, and measuring every frame on the board at once was both the slowest thing
  // here and the reason the board would not sit still: each height that landed moved
  // every frame under it, for a minute, while nothing was being looked at.
  //
  // When each frame was last measured, which is what makes it stop. A frame measures
  // itself because there is a reason to and never because of a measurement: the reason
  // is the board hearing that the project changed since this frame was last measured,
  // and even then not for another half minute, so a page being worked on is re-measured
  // once for the spell of work rather than once per file the dev server touches.
  const measured = useRef(new Map());
  const due = page => {
    const last = measured.current.get(page.id);
    if (!last) return true;                       // never measured: it has no height yet
    // Its own file changed since, and a moment has passed. Nothing else counts: a page
    // that animates measures a little differently every time, and measuring it because
    // some other file was saved is how a board starts shuffling on its own.
    if (!page.changed || page.changed <= last.file) return false;
    return Date.now() - last.at > SETTLE;
  };
  const [near, setNear] = useState(() => new Set());
  const sawNear = useCallback(id => {
    setNear(seen => (seen.has(id) ? seen : new Set(seen).add(id)));
  }, []);

  useEffect(() => {
    if (measuring) return;
    // A frame whose height somebody chose is measured as well, for its width only: the
    // height stays theirs, but a screen that scrolls sideways is something to be told.
    const next = (studio?.pages || [])
      .find(p => p.url && near.has(p.id) && due(p));
    if (!next) return;
    measured.current.set(next.id, { at: Date.now(), file: next.changed || 0 });
    const e = edits[next.id] || {};
    // A frame set to fit keeps fitting; one being measured for the first time is not
    // being set to anything, it just has no height yet.
    setMeasuring({
      id: next.id,
      url: next.url,
      width: e.width || next.frame.width,
      fit: next.fit || undefined,
      keepHeight: !!next.sized,
      viewport: viewportFor(e.height || next.frame.height),
      was: e.height || next.frame.height
    });
  }, [studio, measuring, edits, near]);

  // One measurement at a time, asked of the server.
  //
  // The server draws the page in the same headless browser that checks and exports a
  // frame, so the answer is the height a person would scroll through. A dev server that
  // has never served that page can take most of a minute to answer, which is why this
  // waits rather than giving up: the height is the point.
  useEffect(() => {
    if (!measuring) return;
    let alive = true;
    // The frame grows while the page loads: each taller height the server reaches is
    // shown at once, unsaved, and only the last one is written down. A frame whose
    // height somebody chose is left alone.
    let shown = measuring.was || 0;
    const off = measuring.keepHeight ? () => {} : onMeasure(({ id, height }) => {
      if (!alive || id !== measuring.id) return;
      const next = Math.ceil(height) + 8;
      if (next <= shown) return;
      shown = next;
      onResize(measuring.id, measuring.width, next, false, measuring.fit);
    });
    measurePage(measuring.url, measuring.width, measuring.viewport, measuring.id)
      .then(answer => {
        if (!alive || !answer || !answer.height) return;
        setSideways(was => {
          const by = answer.wide || 0;
          const had = was[measuring.id];
          if (!by && !had) return was;
          if (by && had && had.by === by && had.clipped === !!answer.clipped) return was;
          const next = { ...was };
          if (by) next[measuring.id] = { by, clipped: !!answer.clipped }; else delete next[measuring.id];
          return next;
        });
        setNatural(was => (was[measuring.id] === answer.height ? was : { ...was, [measuring.id]: answer.height }));
        // A height somebody chose stays theirs.
        if (measuring.keepHeight) return;
        // A little over, never a little under: a frame a pixel short of its page grows a
        // scrollbar, and a scrollbar changes the width, and the width changes the height.
        const height = Math.ceil(answer.height) + 8;
        // All but the same height as last time is nothing to write down: the frame is
        // already that tall to look at, and writing it would move every frame under it
        // for nothing.
        if (!worth(height, measuring.was)) {
          // Grown on the way past a height that turned out to be no different: back.
          if (shown !== (measuring.was || 0)) onResize(measuring.id, measuring.width, measuring.was, false, measuring.fit);
          return;
        }
        onResize(measuring.id, measuring.width, height, true, measuring.fit);
      })
      .catch(() => {})
      .finally(() => {
        // From when it finished, not from when it started: the half minute is quiet
        // time for the board, and a cold page can take most of a minute to answer.
        measured.current.set(measuring.id, { at: Date.now(), file: measured.current.get(measuring.id)?.file || 0 });
        off();
        if (alive) setMeasuring(null);
      });
    return () => { alive = false; off(); };
  }, [measuring, onResize]);

  const pages = (studio?.pages || []).map(p => {
    const e = edits[p.id] || {};
    return {
      ...p,
      fit: typeof e.fit === 'boolean' ? e.fit : !!p.fit,
      frame: { width: e.width || p.frame.width, height: e.height || p.frame.height }
    };
  });

  const byId = Object.fromEntries(pages.map(p => [p.id, p]));
  // Frames somebody is working on right now, said by whoever is doing the work.
  const busyIds = new Set(studio?.working || []);
  // Frames the board is looking over right now, and what it found last time.
  const scanIds = new Set(studio?.checking || []);
  const checks = studio?.checks || {};

  // When a check finishes, the board goes back to that frame and fits it in the window.
  const [afterCheck, setAfterCheck] = useState('');
  const wasScanning = useRef([]);
  useEffect(() => {
    const now = studio?.checking || [];
    const done = wasScanning.current.filter(id => !now.includes(id));
    if (done.length) setAfterCheck(done[done.length - 1]);
    wasScanning.current = now;
  }, [studio?.checking]);

  const onCheck = useCallback(async id => {
    say(id, 'analysing...');
    try {
      await checkFrame(id);
      await reload();
    } catch (_) {
      say(id, 'could not check it');
    }
  }, [say, reload]);

  // One save for every change to the section list, and the server hands back the list it
  // actually wrote, so an auto-placed frame becomes a placed one the moment it is moved.
  const saveBands = next => {
    setBands(next);
    putSections(next.map(({ id, name, frames }) => ({ id, name, frames })))
      .then(res => { if (res?.sections) setBands(res.sections); })
      .catch(() => {});
  };

  const onDrop = (id, sectionId, index) => {
    const next = bands.map(b => ({ ...b, frames: b.frames.filter(f => f !== id) }));
    const band = next.find(b => b.id === sectionId) || next[0];
    if (!band) return;
    band.frames.splice(Math.max(0, Math.min(index, band.frames.length)), 0, id);
    saveBands(next);
  };

  // The new section's id goes back to the board, which puts the cursor in its name: a
  // section is a thing you called something, not "Section 2".
  const onAddSection = () => {
    const taken = new Set(bands.map(b => b.name));
    let n = bands.length + 1;
    while (taken.has(`Section ${n}`)) n++;
    const id = `section-${n}`;
    saveBands([...bands, { id, name: `Section ${n}`, frames: [] }]);
    return id;
  };

  const onRenameSection = (id, name) => {
    const clean = String(name || '').trim();
    if (!clean) return;
    saveBands(bands.map(b => (b.id === id ? { ...b, name: clean } : b)));
  };

  // Sections are a list, so their order is something a person decides. One step at a
  // time, up or down, with whatever is in the section going with it: the order on the
  // board is the order in the .designbook file, and that is the order it is read in.
  const onMoveSection = (id, step) => {
    const i = bands.findIndex(b => b.id === id);
    const to = i + step;
    if (i < 0 || to < 0 || to >= bands.length) return;
    const next = [...bands];
    const [moved] = next.splice(i, 1);
    next.splice(to, 0, moved);
    saveBands(next);
  };

  // A section is a grouping, never a container that can take frames with it: whatever is
  // in it moves to the section above, or to the one below when it was the first.
  const onRemoveSection = id => {
    if (bands.length < 2) return;
    const i = bands.findIndex(b => b.id === id);
    if (i < 0) return;
    const keep = bands[i].frames;
    const next = bands.filter(b => b.id !== id);
    const into = next[Math.max(0, i - 1)];
    into.frames = [...into.frames, ...keep];
    saveBands(next);
  };

  // A frame made here can be called something else. A page of the project cannot: its
  // name is the route, and that is decided in the project.
  const onRename = useCallback(async (id, title) => {
    const page = (studio?.pages || []).find(p => p.id === id);
    if (!page || page.source !== 'canvas') return;
    try {
      await renameFrame(id, title);
      await reload();
    } catch (_) {
      say(id, 'could not rename');
    }
  }, [studio, say]);

  // Delete throws a frame made here away. A page of the project stays: its file is the
  // project's, and deleting it here would delete the real page.
  const onDelete = useCallback(async id => {
    const page = (studio?.pages || []).find(p => p.id === id);
    if (!page) return;
    if (page.source !== 'canvas') {
      say(id, 'a page of the project');
      return;
    }
    try {
      const res = await deleteFrame(id);
      await reload();
      ask({ type: 'say', text: `${page.title} moved to ${res.trashed}` });
    } catch (_) {
      say(id, 'could not delete');
    }
  }, [studio, say, reload]);

  const placed = layout(bands, byId, arrange);

  const frames = placed.frames.map(({ page, section, x, y }) => ({
    section,
    id: page.id,
    title: page.title,
    subtitle: page.source === 'live' ? page.file : page.source === 'repo' ? dirOf(page.file) : '',
    width: page.frame.width,
    height: page.frame.height,
    // As tall as what is in it, rather than a height somebody chose.
    fit: !!page.fit,
    // How much of the frame is the device drawn round it, and whether it is drawn at all.
    // A page whose band is 0 has no device to show, so it gets no switch.
    band: page.band || 0,
    bezel: page.bezel === false ? false : true,
    // Being measured right now. A page its dev server has not served before can take a
    // while, and a size selector that says nothing looks broken.
    measuring: measuring?.id === page.id,
    x,
    y,
    note: note[page.id] || '',
    canRename: page.source === 'canvas',
    canDelete: page.source === 'canvas',
    check: checks[page.id] || null,
    sideways: sideways[page.id] || null,
    // The code this page was drawn from has changed since the page was written.
    stale: page.stale || null,
    // Has its own scrolling: a page in an iframe that is taller than the frame. Not known
    // yet counts as yes, so a frame is never locked out of its wheel by a measurement that
    // has not come back.
    // A page inside a device is a window onto something longer, so it always takes the
    // wheel: the frame cannot grow to show the rest, which is the whole point of a device.
    scrolls: !!page.url && (page.rolls
      || (!page.fit && (natural[page.id] === undefined || natural[page.id] > page.frame.height + 2))),
    // Changes when the frame loads its page again, which puts it back at the top.
    nonce: reloads[page.id] || 0,
    // Changes whenever the frame's file or anything else in the project did, which is when
    // what is chosen inside it has to be read again.
    stamp: `${page.changed || 0}:${epoch}`,
    // Drawn by an iframe, which is what can be run, and what can be a picture instead.
    running: !!page.url,
    // Its page is the board's own, on this origin: it can be read in place.
    local: !!page.url && page.url.startsWith('/'),
    path: page.path || '',
    // The same file said short. `path` is absolute, which is this machine's business;
    // what goes on the clipboard should be the path inside the board folder.
    file: page.file || '',
    // Nothing but the name until the name is hovered. A row of buttons over every frame
    // is a row of buttons you read past, and the board is for looking at the work.
    actions: [
      { label: 'Copy name', title: page.path || 'Copy this frame’s name', onClick: () => copyName(page) },
      ...(page.url ? [{ label: 'Export', title: 'Export this frame as a file', onClick: () => setExporting(page) }] : [])
    ],
    body: (
      <Frame
        page={page}
        width={page.frame.width}
        height={page.frame.height}
        working={busyIds.has(page.id)}
        scanning={scanIds.has(page.id)}
        reload={reloads[page.id] || 0}
        epoch={epoch}
        onNear={sawNear}
      >
        {docs[page.id] ? <Render config={puckConfig} data={docs[page.id].data} /> : null}
      </Frame>
    )
  }));

  return (
    <>
      <Board
        frames={frames}
        bands={placed.bands}
        arrange={arrange}
        onArrange={onArrange}
        onPosters={ids => ids.forEach(id => ensurePoster(id, true).catch(() => {}))}
        onDrop={onDrop}
        onAddSection={onAddSection}
        onRenameSection={onRenameSection}
        onMoveSection={onMoveSection}
        onRemoveSection={onRemoveSection}
        onResize={onResize}
        onFit={onFit}
        onBezel={onBezel}
        onDevice={onDevice}
        onReload={onReload}
        onSelect={id => { setChosen(id); if (onSelect) onSelect(id); }}
        onSection={onSection}
        onRename={onRename}
        onDelete={onDelete}
        onExportSection={(section, kind) => setExportingSection({ section, kind })}
        onCheck={onCheck}
        onSay={say}
        onCopy={(id, text) => {
          ask({ type: 'copy', text });
          try { navigator.clipboard && navigator.clipboard.writeText(text); } catch (_) {}
          say(id, 'copied for Claude');
        }}
        focus={afterCheck || focus}
        storageKey={`pages:${studio?.root || ''}`}
        empty={
          // A repo with no board file has nothing on it yet and one thing to do, so that
          // one thing is what an empty board shows.
          studio?.setup?.needed
            ? <Setup studio={studio} />
            : studio?.live?.configured && studio.live.status !== 'running'
              ? `Starting the project's dev server (${studio.live.status})...`
              : 'No screens yet. Press "New frame", or point this board at a project with a live block in its .designbook file.'
        }
      />
      {exporting ? (
        <ExportDialog
          page={exporting}
          onClose={() => setExporting(null)}
          onDone={res => { ask({ type: 'reveal', file: res.file }); say(exporting.id, 'exported'); }}
        />
      ) : null}
      {exportingSection ? (
        <SectionExportDialog
          section={exportingSection.section}
          kind={exportingSection.kind}
          count={(placed.bands.find(b => b.id === exportingSection.section.id) || {}).count || 0}
          onClose={() => setExportingSection(null)}
          onDone={res => ask({ type: 'reveal', file: res.file })}
        />
      ) : null}

    </>
  );
}

// The window a screen is measured in. Its own height when that is a window's worth, and
// a plain desktop window otherwise: a frame already stretched to ten thousand pixels
// would otherwise measure itself against ten thousand pixels of viewport units.
const viewportFor = height => Math.min(1200, Math.max(600, Number(height) || 900));

const dirOf = file => {
  const parts = file.split('/');
  parts.pop();
  return parts.join('/');
};

// Sections down the board, frames in a line across each one.
//
// A section is laid out, not drawn: its frames are placed left to right in the order the
// .designbook file lists them, and the box is whatever size that comes to. So there is one
// place a frame can be, the order is a list a person can read, and nothing drifts into a
// corner of an infinite plane where it is never seen again.
//
// The box wraps its own frames and nothing else. It used to be a band the full width of
// the board, which meant every section was the same width as the widest one and the
// board read as a stack of stripes rather than as a few pieces of work with names on
// them.
function layout(bands, byId, arrange = 'across') {
  const lines = bands.map(band => {
    const pages = (band.frames || []).map(id => byId[id]).filter(Boolean);
    let x = 0;
    let tall = 0;
    const placed = pages.map(page => {
      const at = x;
      x += page.frame.width + GAP;
      // The frame's own label sits above it, in the section's strip, so it is not part
      // of the frame's height any more.
      tall = Math.max(tall, page.frame.height);
      return { page, x: at };
    });
    return { band, placed, content: Math.max(0, x - GAP), tall: Math.max(tall, 200) };
  });

  // A board nobody has split is not drawn as a section. One box with a title around
  // everything would be a frame around the whole wall, which says nothing.
  const chrome = lines.length > 1;
  const pad = chrome ? PAD : 0;
  const out = { bands: [], frames: [] };
  // Side by side: every box starts at the same top, so the names run along one line.
  // One under another: every box starts at the same left edge.
  const across = arrange !== 'down';
  let y = 0;
  let left = 0;
  for (const line of lines) {
    const top = y + pad;
    const width = Math.max(chrome ? MIN_SECTION : 0, line.content + pad * 2);
    for (const { page, x } of line.placed) out.frames.push({ page, section: line.band.id, x: left + x + pad, y: top });
    out.bands.push({
      id: line.band.id,
      name: line.band.name,
      count: line.placed.length,
      chrome,
      // What the box leaves around its frames, so the board can draw a drop slot where
      // a frame would really sit rather than where the box begins.
      inset: pad,
      // Every box starts at the same left edge, so the names run down one line and the
      // board reads as a column of sections however wide each one happens to be.
      x: left,
      y,
      width,
      height: line.tall + pad * 2
    });
    if (across) left += width + BETWEEN;
    else y += line.tall + pad * 2 + BETWEEN;
  }
  return out;
}

// What a frame shows, and what it shows while it has nothing to show.
//
// What it is depends on its tier, which the board works out from where it is looking (see
// awake.js): running, a picture of itself, or nothing at all. And it never shows a
// framework's error page. That page is the dev server talking to a developer about its own
// internals, and on a board it reads as though the design itself is broken. So the board
// asks whether the page is really being served, shows that it is coming until it is, and
// keeps asking.

const WAIT = [1500, 3000, 6000, 10000];

function Frame({ page, width, height, working, scanning, reload, epoch, onNear, children }) {
  const ref = useRef(null);
  const tier = useTier(page.id);
  const near = tier !== 'asleep';          // in view, or about to be
  const running = tier === 'live';         // the real page is running in it
  const [served, setServed] = useState(!page.url);  // the server says the page is there
  const [drawn, setDrawn] = useState(!page.url);    // the frame has finished loading it
  const [why, setWhy] = useState('');
  const [slow, setSlow] = useState(false);
  const [again, setAgain] = useState(0);
  // Its picture: whether there is one, and a number that changes when there is a new one.
  const [pic, setPic] = useState(page.poster ? 'unknown' : 'no');
  const [picture, setPicture] = useState(0);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    // The board is told once, the first time this frame is reached, so it knows which
    // ones are worth measuring.
    if (near && onNear) onNear(page.id);
  }, [near, onNear, page.id]);

  // A frame that starts running starts from nothing: its page is not drawn until it says
  // so, and a picture covers the gap.
  useEffect(() => { if (running && page.url) setDrawn(false); }, [running, page.url]);

  // Asked to load the page again: throw away what is there and start over, the same as
  // the one button the waiting card offers.
  const asked = useRef(reload);
  useEffect(() => {
    if (reload === asked.current) return;
    asked.current = reload;
    setSlow(false);
    setServed(!page.url);
    setDrawn(!page.url);
    setAgain(n => n + 1);
  }, [reload, page.url]);

  // Asked while the frame is already loading it, not before. A page this dev server has
  // not drawn before can take most of a minute, and asking first and loading after made
  // every frame cost that twice. Only a running frame asks: a picture is drawn by the
  // server, which asks for itself.
  useEffect(() => {
    if (!running || !page.url) return;
    let alive = true;
    let tries = 0;
    let timer;
    const look = async () => {
      let answer;
      try {
        answer = await isReady(page.id);
      } catch (_) {
        answer = { ok: false, why: 'the board server is not answering' };
      }
      if (!alive) return;
      if (answer.ok) return setServed(true);
      setWhy(answer.why || '');
      setSlow(tries >= 1);
      timer = setTimeout(look, WAIT[Math.min(tries++, WAIT.length - 1)]);
    };
    look();
    return () => { alive = false; clearTimeout(timer); };
  }, [running, page.id, page.url, again]);

  // When the work finishes, the frame loads again: what it is showing is now old.
  const wasWorking = useRef(working);
  useEffect(() => {
    if (wasWorking.current && !working) {
      setServed(!page.url);
      setDrawn(!page.url);
      setAgain(n => n + 1);
      setPic('unknown');
      setPicture(n => n + 1);
    }
    wasWorking.current = working;
  }, [working, page.url]);

  const loaded = !page.url || (running && served && drawn);   // the real page is there
  const wantPicture = near && !!page.url && !working && !loaded;

  // The server says when a picture was drawn: one that turns up is fetched, and none is
  // asked for until it is known there is none, so nothing is requested that is not there.
  //
  // Three ways it moves, and only the first was handled. A picture appears, so fetch it.
  // Its time changes, meaning it was drawn again, so fetch it again rather than keep
  // showing the one already in the img. Or it goes, because the server threw it away when
  // the page behind it changed, and then this frame has to go back to asking for a new
  // one: without that last line the frame kept its old picture for as long as the board
  // stayed open, which is KNOWN-ISSUES 7 from the other end.
  const drawnAt = useRef(page.poster);
  useEffect(() => {
    if (page.poster && pic === 'no') { setPic('unknown'); setPicture(n => n + 1); }
    else if (page.poster && page.poster !== drawnAt.current) setPicture(n => n + 1);
    else if (!page.poster && pic !== 'no') setPic('no');
    drawnAt.current = page.poster;
  }, [page.poster]);

  // A frame that has no picture asks for one, and fetches it when it is drawn. The server
  // draws them one at a time, so the ones in front of you come first. A page that is not
  // being served yet is asked about again in a few seconds.
  useEffect(() => {
    if (!wantPicture || pic !== 'no') return;
    let alive = true;
    let timer;
    const later = () => { timer = setTimeout(() => alive && setRetry(n => n + 1), 8000); };
    ensurePoster(page.id).then(answer => {
      if (!alive) return;
      // Already drawn; otherwise it is drawn in its turn and the socket says so.
      if (answer && answer.ok) { setPic('unknown'); setPicture(n => n + 1); }
      else if (!answer || (!answer.queued && !answer.ok)) later();
    }).catch(() => { if (alive) later(); });
    return () => { alive = false; clearTimeout(timer); };
  }, [wantPicture, pic, page.id, retry]);

  // The picture was drawn, or the page was not being served yet and it is asked for again.
  useEffect(() => onPoster(event => {
    if (event.id !== page.id) return;
    if (event.ok) { setPic('unknown'); setPicture(n => n + 1); }
    else setTimeout(() => setRetry(n => n + 1), 8000);
  }), [page.id]);

  // It was running, the project changed meanwhile, and now it stops: the picture it has
  // is of how it used to look, so it is drawn again.
  const epochNow = useRef(epoch);
  epochNow.current = epoch;
  useEffect(() => {
    if (!running || !page.url) return;
    const was = epochNow.current;
    return () => {
      if (epochNow.current === was) return;
      ensurePoster(page.id, true).then(() => setPicture(n => n + 1)).catch(() => {});
    };
  }, [running, page.id, page.url]);

  // What there is to show while the real page is not there: its picture if it has one,
  // and a card that says what is happening if it does not.
  const pictured = pic === 'yes';
  const card = near && (working || (!loaded && !pictured));
  // The last look of this frame, from before the page changed. Shown under the waiting
  // state so the board keeps its designs while they are drawn again, instead of a wall of
  // empty cards on every zoom out.
  const [lastOk, setLastOk] = useState(true);
  const showLast = card && !working && !!page.lastLook && lastOk;
  // No picture at all, not even an old one: the page itself, running, until its picture
  // is drawn. A frame always shows the real work, never a stand-in for it. Only frames in
  // view do this, and only until their picture lands.
  const [previewed, setPreviewed] = useState(false);
  const wantsPreview = card && !working && !running && !!page.url && !showLast && pic === 'no';
  // Two at a time. Each one is the whole live app running in a frame, and a board of
  // frames with no pictures yet started all of them at once and froze while they loaded.
  // The rest wait their turn, and a turn ends when the picture lands.
  const preview = usePreviewTurn(page.id, wantsPreview && near);

  return (
    <div ref={ref} className="st-screen" data-frame={page.id} style={{ width, height }}>
      {!near ? <div className="st-frame-pending" /> : null}
      {running && page.url
        ? <iframe
            key={again}
            src={page.url}
            title={page.title}
            loading="lazy"
            // A frame showing its full content is as tall as its page, so there is
            // nothing to scroll, and a scrollbar that comes and goes is a frame that
            // jumps. One that is not has its own scrolling, once you are inside it.
            scrolling={page.fit ? 'no' : undefined}
            onLoad={() => setDrawn(true)}
          />
        : null}
      {preview
        ? <iframe
            className="st-preview"
            src={page.url}
            title={page.title}
            tabIndex={-1}
            scrolling="no"
            onLoad={() => setPreviewed(true)}
          />
        : null}
      {near && !page.url ? children : null}
      {wantPicture && pic !== 'no'
        ? <img
            className={'st-poster' + (pictured ? ' is-ready' : '')}
            src={`/__api/poster?page=${encodeURIComponent(page.id)}&v=${picture}`}
            alt=""
            draggable={false}
            decoding="async"
            onLoad={() => setPic('yes')}
            onError={() => setPic('no')}
          />
        : null}
      {showLast
        ? <img
            className="st-poster st-poster--last"
            src={`/__api/poster?page=${encodeURIComponent(page.id)}&stale=1&v=${page.lastLook}`}
            alt=""
            draggable={false}
            decoding="async"
            onError={() => setLastOk(false)}
          />
        : null}
      {scanning ? <Scanning /> : null}
      {card ? (
        <Coming
          over={showLast || (preview && previewed)}
          title={page.title}
          working={working}
          picture={!running && !working}
          slow={!working && running && slow}
          why={why}
          onAgain={() => { setSlow(false); setServed(false); setDrawn(false); setAgain(n => n + 1); }}
        />
      ) : null}
    </div>
  );
}

// Whose turn it is to run its page as a stand-in. Shared by every frame on the board.
const TURNS = { max: 2, running: new Set(), queue: [], wake: new Map() };
function nextTurns() {
  while (TURNS.running.size < TURNS.max && TURNS.queue.length) {
    const id = TURNS.queue.shift();
    TURNS.running.add(id);
    const wake = TURNS.wake.get(id);
    if (wake) wake();
  }
}
function usePreviewTurn(id, want) {
  const [mine, setMine] = useState(false);
  useEffect(() => {
    if (!want) return;
    TURNS.wake.set(id, () => setMine(true));
    if (!TURNS.running.has(id) && !TURNS.queue.includes(id)) TURNS.queue.push(id);
    nextTurns();
    return () => {
      TURNS.wake.delete(id);
      TURNS.queue = TURNS.queue.filter(x => x !== id);
      if (TURNS.running.delete(id)) nextTurns();
      setMine(false);
    };
  }, [id, want]);
  return want && mine;
}

// Being looked over: the design stays visible under a line sweeping down it, because
// what is being checked is the thing you are looking at.
function Scanning() {
  return (
    <div className="st-scan">
      <span className="st-scan-line" />
      <span className="st-scan-word">Analysing</span>
    </div>
  );
}

// The waiting state. It is the shape of the thing that is coming, in the board's own
// colours, and it says what is happening in one line rather than showing a stack trace.
function Coming({ title, working, picture, slow, why, onAgain, over }) {
  // Over the real design, its last look or the page itself: nothing on top of it but a
  // thin line running along the top edge, so the work stays fully visible and it is still
  // plain that a newer version is on its way.
  if (over && !slow) {
    return (
      <div className="st-coming is-over" aria-label={`${title}: updating`}>
        <span className="st-updating" />
      </div>
    );
  }
  // The page is on its way and there is nothing of it yet: the frame's own colour and the
  // same line, for the second or two before it paints.
  if (!working && !slow) {
    return (
      <div className="st-coming is-quiet" aria-label={`${title}: ${picture ? 'drawing' : 'rendering'}`}>
        <span className="st-updating" />
      </div>
    );
  }
  return (
    <div className={'st-coming' + (working ? ' is-working' : '')}>
      <div className="st-coming-inner">
        <b>{title}</b>
        <div className="st-progress"><span /></div>
        <p>
          {working
            ? 'Being designed...'
            : picture
              ? 'Drawing a picture...'
              : slow
                ? (why ? `Still waiting: ${why}.` : 'Still waiting for the dev server.')
                : 'Rendering...'}
        </p>
        {!working && slow ? <button className="st-btn" onClick={onAgain}>Try again</button> : null}
      </div>
    </div>
  );
}
