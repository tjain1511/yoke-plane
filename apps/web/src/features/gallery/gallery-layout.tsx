import { Link, Outlet } from '@tanstack/react-router';
import { AppShell, BrandLogo, NavItem, Sidebar, ThemeToggle, TopBar } from '@yoke/ui';
import { House, Layers, Shapes, SwatchBook } from 'lucide-react';

/** The shell without an account, so the gallery works without the API. */
export function GalleryLayout() {
  return (
    <AppShell
      sidebar={
        <Sidebar brand={<BrandLogo />}>
          <NavItem asChild icon={House}>
            <Link to="/" activeOptions={{ exact: true }}>
              Home
            </Link>
          </NavItem>
          <NavItem asChild icon={SwatchBook}>
            <Link to="/gallery" activeOptions={{ exact: true }}>
              Gallery
            </Link>
          </NavItem>
          <NavItem asChild icon={Layers}>
            <Link to="/gallery/motion">Elevation and motion</Link>
          </NavItem>
          <NavItem asChild icon={Shapes}>
            <Link to="/gallery/brand">Brand</Link>
          </NavItem>
        </Sidebar>
      }
      topBar={<TopBar actions={<ThemeToggle />} />}
    >
      <div className="mx-auto w-full max-w-5xl">
        <Outlet />
      </div>
    </AppShell>
  );
}
