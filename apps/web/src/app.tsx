import { type QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { ThemeProvider, Toaster } from '@yoke/ui';
import type { createAppRouter } from './router.tsx';
import { type Services, ServicesProvider } from './services.tsx';

export interface AppProps {
  services: Services;
  queryClient: QueryClient;
  router: ReturnType<typeof createAppRouter>;
}

export function App({ services, queryClient, router }: AppProps) {
  return (
    <ThemeProvider>
      <ServicesProvider services={services}>
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </ServicesProvider>
      <Toaster />
    </ThemeProvider>
  );
}
