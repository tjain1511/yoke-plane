import { render } from '@testing-library/react';
import { ThemeProvider } from '@yoke/ui';
import { axeViolations } from '@yoke/ui/testing';
import { expect, it } from 'vitest';
import { BrandPage } from './brand-page.tsx';
import { GALLERY_SECTIONS } from './gallery-page.tsx';
import { MotionPage } from './motion-page.tsx';

it.each(GALLERY_SECTIONS)('$title has no accessibility violations', async ({ title, Section }) => {
  const { container } = render(
    <ThemeProvider>
      <main>
        <h1>Gallery</h1>
        <h2>{title}</h2>
        <Section />
      </main>
    </ThemeProvider>,
  );
  expect(await axeViolations(container)).toEqual([]);
});

it.each([
  ['the brand', BrandPage],
  ['elevation and motion', MotionPage],
])('the page about %s has no accessibility violations', async (_name, Page) => {
  const { container } = render(
    <ThemeProvider>
      <main>
        <Page />
      </main>
    </ThemeProvider>,
  );
  expect(await axeViolations(container)).toEqual([]);
});
