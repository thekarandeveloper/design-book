// What the design on this board is for.
//
// "Make it good" gives a different page every time, because good at what is never said. A
// target says it once: what the page has to make happen, what matters most while it does,
// and how far to go with motion, density and new ideas. It is kept in the board file, so it
// is the same for everybody and for every agent, and it is written into the rules file, the
// brief and every copied prompt as instructions rather than as adjectives.
//
// Every option here ends in things to do. An option that only names a mood ("premium") does
// not get in: two people would draw two different things from it and both would be right.

export const GOALS = {
  marketing: { label: 'Get sign ups', about: 'Marketing and landing pages', recipe: 'landing', do: [
    'The first screenful says the result somebody gets, for whom, and has one filled button. Everything else on it is quieter than that button.',
    'The same action, in the same words, at the top and at the end. No second offer.',
    'Show the real product within the first two screenfuls. Answer the doubt that stops people before they reach the last button.'
  ] },
  sell: { label: 'Sell', about: 'Pricing, shops and paywalls', recipe: 'pricing', do: [
    'The price, how often, and what happens next are in plain view beside the button that buys.',
    'One choice is recommended and only that one has the filled button.',
    'Put the answer to "what if I do not like it" next to the price, not in the small print.'
  ] },
  use: { label: 'Get work done', about: 'Tools, dashboards and daily screens', recipe: 'dashboard', do: [
    'The thing people open this screen for is first and takes the most room. No welcome banner, no hero.',
    'The commonest action is one press away and stays in the same place on every screen.',
    'Design the empty, loading and error states with the screen, not after it.'
  ] },
  start: { label: 'Get people started', about: 'Onboarding, sign in and first use', recipe: 'ios-welcome', do: [
    'One question or one idea to a screen, and the button says what the next screen is.',
    'Ask only for what the next step cannot happen without. Everything else waits.',
    'Get them to one real result before asking for an account, a permission or money where the product allows it.'
  ] },
  keep: { label: 'Bring people back', about: 'Habits, progress and reminders', recipe: 'ios-home', do: [
    'Lead with what changed since last time and the one next thing to do.',
    'Show progress in their own numbers. A missed day is stated plainly and never as a failure.',
    'No guilt, no countdown that is not real, no badge that means nothing.'
  ] },
  trust: { label: 'Earn trust', about: 'Money, health, privacy and safety', recipe: 'landing', do: [
    'Say what happens to their money or data next to where they give it, in one sentence.',
    'Only claims with a source. Real names, real numbers, real pictures, or leave the section out.',
    'Calm: no urgency, no exclamation marks, and destructive actions name what they destroy.'
  ] },
  explain: { label: 'Explain', about: 'Docs, help and how it works', recipe: 'landing', do: [
    'The answer comes first, then the detail. A heading says what is under it, not what kind of thing it is.',
    'Lines of 45 to 80 characters, and a picture or an example wherever a step is described.',
    'Somebody who lands in the middle can tell where they are and get to the start.'
  ] },
  attention: { label: 'Get noticed', about: 'Posts, posters and launches', recipe: 'post', do: [
    'One idea, readable at the size of a thumb, in under ten words.',
    'One thing is much bigger than everything else. If two things compete, remove one.',
    'It says who it is from and what to do next, once each.'
  ] }
};

export const PRIORITIES = {
  usability: { label: 'Easy to use', about: 'Clear, obvious, few steps', do: [
    'Every control says what it does in the words of the person using it. Nothing important is only an icon.',
    'Count the presses to the main result and take out any that ask for something already known.' ] },
  cost: { label: 'Cheap to build', about: 'Less work, faster to ship', do: [
    'Use the project\'s own components and the kit as they are. A new component needs a reason said in your reply.',
    'No layout, picture or interaction that needs a new dependency, a new service or custom artwork.',
    'End your reply with what is new to build and what was reused.' ] },
  conversion: { label: 'Conversion', about: 'More people finish', do: [
    'One filled button in view at a time. Take out links that lead away from it.',
    'Under the button, the one line that takes away the last doubt, and only if it is true.' ] },
  access: { label: 'Everyone can use it', about: 'Contrast, size, reading order', do: [
    'Text at 4.5 to 1 or better, controls at 44 by 44 or more, nothing said by colour alone.',
    'Body text at 16 or above. The page still holds together with text one and a half times the size.' ] },
  speed: { label: 'Loads fast', about: 'Slow phones and slow networks', do: [
    'The first screenful works with no picture loaded: words, colour and layout carry it.',
    'Two font files at most, no video behind text, no picture wider than it is shown.' ] },
  brand: { label: 'Looks like us', about: 'Own identity, not a template', do: [
    'The project\'s own display face and colour carry the page. Put the action colour on one thing at a time so that it means something.',
    'One layout decision on the page that would not be on a competitor\'s.' ] },
  craft: { label: 'Finish', about: 'Alignment, spacing, detail', do: [
    'Every edge lines up with another edge. Space comes from the project\'s scale and grows with how separate two things are.',
    'Three sizes of type on a screen, four at most. Numbers in columns line up.' ] },
  words: { label: 'Clear words', about: 'Copy that earns its place', do: [
    'Short words, real names and real figures. Cut any line that would be true of every product.',
    'The headline still makes sense with everything else covered.' ] }
};

export const DIALS = {
  motion: { label: 'Motion', options: {
    none: ['None', 'Nothing moves. No entrance, no transition longer than a colour change on hover.'],
    subtle: ['Subtle', 'Motion only answers something the person did, under 250ms, on the project\'s own curve. Nothing loops.'],
    rich: ['Rich', 'One moment on the page is worth watching: use `base/Reveal` with a stagger, or the app\'s own springs (`@kit/base/spring.ts`). One moment, not every section. Everything has a still state for people who ask for less motion.'] } },
  density: { label: 'Density', options: {
    airy: ['Airy', 'One idea to a screenful, and room around it.'],
    balanced: ['Balanced', 'Enough on screen to compare, and enough room to find it.'],
    dense: ['Dense', 'For people who live in it: rows of 40, small gaps, as much as fits while every number can still be read.'] } },
  daring: { label: 'New ideas', options: {
    safe: ['Familiar', 'The layout people already know for this kind of page. Be better at it, not different from it.'],
    fresh: ['Fresh', 'A known structure with one thing about it people have not seen here before. Say which in your reply.'],
    bold: ['Bold', 'Start from the content, not from a known layout. The first arrangement that comes to mind is the one everybody has: do the next one.'] } },
  voice: { label: 'Voice', options: {
    plain: ['Plain', 'Says it and stops.'],
    warm: ['Warm', 'Talks like a person who has done this before. No jokes at their expense.'],
    formal: ['Formal', 'Complete sentences, no contractions, no slang.'],
    lively: ['Lively', 'Quick and a little playful, never in an error or near money.'] } }
};

// Whole sets, for somebody who knows what they are making and not yet what to press.
export const PRESETS = {
  launch: { label: 'Marketing site', about: 'A page that gets sign ups', set: { goal: 'marketing', priorities: ['conversion', 'brand', 'words'], motion: 'rich', density: 'airy', daring: 'fresh', voice: 'warm' } },
  lean: { label: 'Low cost', about: 'Good, quickly, from what is already built', set: { goal: 'use', priorities: ['cost', 'usability', 'speed'], motion: 'none', density: 'balanced', daring: 'safe', voice: 'plain' } },
  product: { label: 'Product UI', about: 'Screens people use every day', set: { goal: 'use', priorities: ['usability', 'craft', 'access'], motion: 'subtle', density: 'balanced', daring: 'safe', voice: 'plain' } },
  tool: { label: 'Dashboard', about: 'A lot of numbers, read fast', set: { goal: 'use', priorities: ['usability', 'speed', 'craft'], motion: 'none', density: 'dense', daring: 'safe', voice: 'plain' } },
  shop: { label: 'Pricing and paywall', about: 'Choosing and paying', set: { goal: 'sell', priorities: ['conversion', 'words', 'usability'], motion: 'subtle', density: 'balanced', daring: 'safe', voice: 'plain' } },
  first: { label: 'Onboarding', about: 'From install to a first result', set: { goal: 'start', priorities: ['usability', 'words', 'craft'], motion: 'subtle', density: 'airy', daring: 'fresh', voice: 'warm' } },
  careful: { label: 'Money or health', about: 'Where being wrong costs somebody', set: { goal: 'trust', priorities: ['access', 'words', 'usability'], motion: 'subtle', density: 'balanced', daring: 'safe', voice: 'formal' } },
  show: { label: 'Showpiece', about: 'Animation and new ideas first', set: { goal: 'attention', priorities: ['brand', 'craft', 'words'], motion: 'rich', density: 'airy', daring: 'bold', voice: 'lively' } }
};

export const WORDS = {
  audience: { label: 'Who it is for', hint: 'Shop owners in small towns, on a cheap Android phone' },
  action: { label: 'The one thing they should do', hint: 'Start the free week' },
  measure: { label: 'How we know it worked', hint: 'More people finish sign up' },
  avoid: { label: 'What to stay away from', hint: 'Stock photographs, fear, the word seamless' }
};

const has = (map, key) => Object.prototype.hasOwnProperty.call(map, key);

// Whatever came in, as only what is known, with everything wrong said by name.
export function cleanTargets(given) {
  const out = {};
  const wrong = [];
  for (const [key, value] of Object.entries(given || {})) {
    if (value === null || value === '' || value === undefined) continue;
    if (key === 'goal') {
      if (has(GOALS, value)) out.goal = value; else wrong.push(`goal is one of ${Object.keys(GOALS).join(', ')}`);
    } else if (key === 'priorities') {
      const list = Array.isArray(value) ? [...new Set(value)] : [];
      const bad = list.filter(p => !has(PRIORITIES, p));
      if (bad.length || !Array.isArray(value)) wrong.push(`priorities is a list, most important first, from ${Object.keys(PRIORITIES).join(', ')}`);
      else if (list.length) out.priorities = list;
    } else if (has(DIALS, key)) {
      if (has(DIALS[key].options, value)) out[key] = value; else wrong.push(`${key} is one of ${Object.keys(DIALS[key].options).join(', ')}`);
    } else if (has(WORDS, key)) {
      const said = String(value).replace(/\s+/g, ' ').trim().slice(0, 300);
      if (said) out[key] = said;
    } else wrong.push(`no target called ${key}`);
  }
  return { targets: out, wrong };
}

// What a section is designed to: its own answers over the board's.
export const targetsFor = (doc, sectionId) => {
  const board = cleanTargets(doc && doc.targets).targets;
  const own = sectionId && doc && doc.sectionTargets ? cleanTargets(doc.sectionTargets[sectionId]).targets : {};
  return { ...board, ...own };
};

// One line, for a prompt and for the board.
export function targetsLine(t) {
  if (!t || !Object.keys(t).length) return '';
  return [
    t.goal && GOALS[t.goal].label,
    (t.priorities || []).length && (t.priorities || []).map(p => PRIORITIES[p].label.toLowerCase()).join(' then '),
    ...Object.keys(DIALS).filter(d => t[d]).map(d => `${DIALS[d].label.toLowerCase()} ${DIALS[d].options[t[d]][0].toLowerCase()}`),
    t.audience && `for ${t.audience}`,
    t.action && `the one action is "${t.action}"`,
    t.avoid && `avoid ${t.avoid}`
  ].filter(Boolean).join('; ');
}

export function targetLines(t) {
  const L = [];
  if (t.goal) L.push(`**It has to: ${GOALS[t.goal].label.toLowerCase()}.**`);
  if (t.audience) L.push(`For: ${t.audience}.`);
  if (t.action) L.push(`The one action: ${t.action}. It is the only filled button in view.`);
  if (t.measure) L.push(`It worked if: ${t.measure}.`);
  if (t.avoid) L.push(`Stay away from: ${t.avoid}.`);
  if (L.length) L.push('');
  for (const line of t.goal ? GOALS[t.goal].do : []) L.push(`- ${line}`);
  (t.priorities || []).forEach((p, i) => {
    L.push(`- ${t.priorities.length > 1 ? `${i + 1}. ` : ''}${PRIORITIES[p].label}: ${PRIORITIES[p].do.join(' ')}`);
  });
  for (const d of Object.keys(DIALS)) if (t[d]) L.push(`- ${DIALS[d].label}, ${DIALS[d].options[t[d]][0].toLowerCase()}: ${DIALS[d].options[t[d]][1]}`);
  if ((t.priorities || []).length > 1) L.push('- Where two of these pull apart, the one with the lower number wins. Say so in your reply when it happens.');
  return L;
}

// What the options are, for the board and for an agent asking.
export const targetOptions = () => ({
  goal: Object.fromEntries(Object.entries(GOALS).map(([k, v]) => [k, { label: v.label, about: v.about, recipe: v.recipe }])),
  priorities: Object.fromEntries(Object.entries(PRIORITIES).map(([k, v]) => [k, { label: v.label, about: v.about }])),
  dials: Object.fromEntries(Object.entries(DIALS).map(([k, v]) => [k, { label: v.label, options: Object.fromEntries(Object.entries(v.options).map(([o, [label, about]]) => [o, { label, about: about.replace(/`/g, '') }])) }])),
  presets: PRESETS,
  words: WORDS
});
