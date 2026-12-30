# 0014 · UI built on Radix primitives, Tailwind and our theme tokens

**Status:** accepted · 2026-12-29 · supersedes [0009](0009-own-ui-system.md)

**Context.** ADR 0009 chose hand-written components on plain CSS because the brief excluded prebuilt component libraries. The owner then clarified that popular, robust libraries may be used wherever suitable, with no hard limit. Hand-building accessible dialogs, menus, selects and focus management is slow and easy to get subtly wrong.

**Decision.**

- **Behaviour:** Radix UI primitives for anything with non-trivial accessibility (dialog, dropdown menu, select, tabs, tooltip, popover, toast, switch, checkbox).
- **Styling:** Tailwind CSS v4, driven by our theme tokens defined as CSS custom properties (`--color-*`, `--radius-*`, spacing and type scales) with light and dark sets; "system" follows the OS and the choice is persisted. Variants with `class-variance-authority`.
- **Ownership:** components live in `packages/ui` as our code, in the shadcn style of owning the source, so the design system stays centralized and reviewable. The visual direction follows ui.shadcn.com.
- **Data and forms:** TanStack Query for server state, TanStack Router for typed routing, react-hook-form with zod resolvers using the shared contracts.
- **Chat:** assistant-ui, per [0013](0013-chat-ui-on-assistant-ui.md); its styled building blocks may be used and themed with the same tokens.
- **Icons:** lucide-react.

**Alternatives.** Stay with ADR 0009: no longer required and slower. A fully styled suite (MUI, Mantine, Ant): fastest start, but a heavier visual identity to override and less control over tokens.

**Consequences.** Accessibility behaviour comes from maintained libraries; our work is tokens, composition and states. Tailwind becomes a build dependency of `apps/web` and `packages/ui`. The token file remains the single place to change the look.
