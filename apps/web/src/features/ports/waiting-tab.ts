/** A page of the same machine that was open before is there sooner than anybody reads. */
const EXPLAIN_AFTER_MS = 1_000;

/**
 * Says in a new tab what it waits for. It is ours until the page of the port answers, and at a new address
 * that takes some seconds, because the address gets a certificate first.
 */
export function explainWait(tab: Window, port: number): void {
  write(tab, `Opening port ${String(port)}`);
  setTimeout(() => {
    write(
      tab,
      `Opening port ${String(port)}`,
      'A new address gets a certificate of its own first. That takes about ten seconds, and only once.',
    );
  }, EXPLAIN_AFTER_MS);
}

function write(tab: Window, title: string, text?: string): void {
  try {
    const { document } = tab;
    const heading = document.createElement('h1');
    heading.textContent = title;
    heading.style.fontSize = '1.25rem';
    const explanation = document.createElement('p');
    explanation.setAttribute('role', 'status');
    explanation.textContent = text ?? '';
    document.title = title;
    document.documentElement.lang = 'en';
    document.documentElement.style.colorScheme = 'light dark';
    Object.assign(document.body.style, {
      font: '16px/1.5 system-ui, sans-serif',
      maxWidth: '32rem',
      margin: '15vh auto',
      padding: '0 1.5rem',
    });
    document.body.replaceChildren(heading, explanation);
  } catch {
    // The page of the port is there, which nobody else may read.
  }
}
