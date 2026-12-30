import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createQueryClient } from './api/queries.ts';
import { App } from './app.tsx';
import { createAppRouter } from './router.tsx';
import { createServices } from './services.tsx';
import './styles.css';

// vite.config.ts replaces the variable at build time, so a build without the flag does not even
// contain the demo.
const services =
  import.meta.env.VITE_DEMO === '1'
    ? (await import('./demo/demo-services.ts')).createDemoServices()
    : createServices();

const root = document.getElementById('root');
if (!root) throw new Error('#root is missing from index.html');
const router = createAppRouter();
// The first render takes the loading symbol of index.html away, so it waits until there is a page.
await router.load();
createRoot(root).render(
  <StrictMode>
    <App services={services} queryClient={createQueryClient()} router={router} />
  </StrictMode>,
);
