// Whether the caret of the message box is where its text seems to be. The characters on the screen are those
// of a layer below the field, so the field is asked which of its characters is where the layer shows one.
/* global document, NodeFilter */

/** Types into the message box as a person does: with the keys of a code block, and lines that wrap. */
export async function typeMarkdown(page) {
  await page.getByRole('textbox', { name: 'Message' }).focus();
  await page.keyboard.type('Why does `npm test` fail here? **Only** look at _this_ part:');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('```ts');
  await page.keyboard.press('Enter');
  await page.keyboard.type('async function load() {');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await page.keyboard.type(
    'return fetch("/api/v1/sessions?limit=50&owner=me&status=active&project=website");',
  );
  await page.keyboard.press('Enter');
  await page.keyboard.type('}');
  await page.keyboard.press('Enter');
  await page.keyboard.type('```');
  return page.locator('[data-token=fence]');
}

/** Every place that differs, in words. Empty when both agree. */
export const caretDrift = (page) =>
  page.getByRole('textbox', { name: 'Message' }).evaluate((field) => {
    const layer = field.parentElement.querySelector('[data-layer]');
    const found = [];
    const heights = [field.scrollHeight, field.clientHeight, layer.offsetHeight];
    if (new Set(heights).size > 1) found.push(`heights: ${heights.join(', ')}`);
    const view = field.parentElement.parentElement.getBoundingClientRect();
    const texts = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
    let start = 0;
    let checked = 0;
    for (let node = texts.nextNode(); node; node = texts.nextNode()) {
      for (let at = 0; at < node.length; at += 1) {
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + 1);
        const box = range.getBoundingClientRect();
        // Line breaks and spaces at the end of a line have no place of their own.
        const isShown = box.width > 2 && box.top >= view.top && box.bottom <= view.bottom;
        if (!isShown || /\s|\u200b/.test(node.data[at])) continue;
        const place = document.caretPositionFromPoint(box.left + 1, (box.top + box.bottom) / 2);
        checked += 1;
        if (place?.offsetNode !== field || place.offset !== start + at) {
          found.push(`"${node.data[at]}" at ${start + at} is ${place?.offset} in the field`);
        }
      }
      start += node.length;
    }
    if (checked === 0) found.push('nothing was compared');
    return found.slice(0, 5);
  });
