import { render } from '@testing-library/react';
import { ThemeProvider } from '@yoke/ui';
import { axeViolations } from '@yoke/ui/testing';
import { expect, it } from 'vitest';
import { BrandPage } from './brand-page.tsx';
import { GALLERY_SECTIONS } from './gallery-page.tsx';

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

it('the page about the brand has no accessibility violations', async () => {
  const { container } = render(
    <ThemeProvider>
      <main>
        <BrandPage />
      </main>
    </ThemeProvider>,
  );
  expect(await axeViolations(container)).toEqual([]);
});
