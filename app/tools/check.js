// Looking at a frame the way a designer looks at it.
//
// Not a linter for the code: a check on what the thing looks like once it is drawn. Can
// the words be read against what is behind them, is anything cut off at the edge, is
// something too small to tap, did an image fail to arrive. The page is drawn by the same
// browser that drew it on the board, and then measured in place, so what is reported is
// what is there rather than what the markup suggests.

import { withPage, brokenPage } from './chrome.js';

import { AUDIT, refine } from './audit-fn.js';
import { SYSTEM } from './system-check.js';
export { AUDIT };

// The longest one check may take. Checks run one after another, and one page that never
// finished loading used to stop every check queued behind it, so every frame asked about
// afterwards said it was being analysed until the board was restarted.
export const CHECK_LIMIT = 45000;

// On the shared browser rather than one started for each check, which was a second or
// three of every check spent opening Chrome. Its cache is off, so what is measured is the
// page as it is now.
export async function check({ url, width, height, grow, touch, screen, system, limit = CHECK_LIMIT }) {
  return withPage({
    viewport: { width: Math.round(width), height: Math.round(height), deviceScaleFactor: 1 },
    fresh: true,
    limit
  }, async page => {
    const res = await page.goto(url, { waitUntil: 'networkidle2', timeout: Math.max(5000, limit - 5000) });
    // A page that did not compile is the board's error card, and the card itself has
    // nothing wrong with it: measured, it came back as "nothing found" on a frame that
    // showed only an error. It is the one thing wrong with the frame, so it is what is said.
    const broken = await brokenPage(page, res);
    if (broken) {
      return [{
        kind: 'page', severity: 'bad', what: 'The page is not drawn', detail: broken,
        where: '', box: null
      }];
    }
    await page.evaluate(() => (document.fonts ? document.fonts.ready : null)).catch(() => {});
    const issues = await page.evaluate(AUDIT, { width, height, grow: !!grow, touch: !!touch, screen: screen === undefined ? !!grow : !!screen });
    // Contrast is settled from the pixels where the style alone cannot say: a gradient, a
    // photograph or a wash in a layer beside the words.
    const found = await refine(page, issues);
    // Whether it keeps to the project's own colours and faces and to the board's targets
    // (system-check.js). Only for a page the board made: a live page is the project, and
    // whatever it uses is the design system.
    if (!system) return found;
    const against = await page.evaluate(SYSTEM, { ...system, width, height }).catch(() => []);
    return [...found, ...against];
  });
}
