# 0009 · A custom component system on CSS variables

**Status:** superseded by [0014](0014-ui-on-radix-tailwind.md) · 2026-12-29

**Context.** The interface must be polished and consistent, take its visual direction from shadcn/ui, support light, dark and system themes, and must not use shadcn/ui or another prebuilt component library.

**Decision.** `packages/ui` holds the product's own components, written in React with plain CSS (one stylesheet per component, class names prefixed `yk-`). All colour, type, spacing, radius, shadow and motion values are CSS custom properties defined once as theme tokens, with a second set under `[data-theme="dark"]`; "system" follows `prefers-color-scheme` and the choice is persisted. Behaviour that is hard to get right accessibly (focus trapping, roving focus, dismissal) is implemented once in small hooks and reused. No utility-CSS framework.

**Alternatives.** shadcn/ui, Radix, MUI and similar: excluded by the requirement. Tailwind with hand-built components: allowed by the letter of the requirement, but tokens as CSS variables with plain CSS keep the design system readable in one place and avoid a build dependency. CSS-in-JS: runtime cost and no benefit here.

**Consequences.** Full control of look and behaviour, and more work per component. Accessibility has to be tested deliberately (keyboard paths, focus visibility, labels, contrast in both themes). A component gallery page in the app serves as the visual reference and test surface.
