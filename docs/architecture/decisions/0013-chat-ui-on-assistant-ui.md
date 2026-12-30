# 0013 · Chat surface built on assistant-ui primitives, styled with our tokens

**Status:** accepted · 2026-12-29 · see also [0014](0014-ui-on-radix-tailwind.md), which lifts the no-library constraint

**Context.** Two instructions apply to the interface. The development brief says to build a custom, reusable component system and not to use shadcn/ui or other prebuilt UI component libraries. `AGENTS.md` (added the same day) says the web chat UI, the main way to use a session, must be a proper, fully functional chat built on a popular, good-looking UI library instead of from scratch, with the implementing agents choosing the library.

A chat surface is where from-scratch work is most expensive and least differentiating: streaming text without layout jumps, auto-scroll that respects the reader, message branching and editing, tool-call rendering, composer behaviour, attachment handling, keyboard and screen-reader support.

**Decision.** Read the two instructions as complementary:

- The **design system** (tokens, buttons, inputs, dialogs, menus, tables, navigation, layout) is the product's own, in `packages/ui`, per ADR 0009.
- The **chat surface** is built on **assistant-ui** (`@assistant-ui/react`), a widely used React library for AI chat. Its primitives are unstyled and composable, so the chat is styled entirely with our theme tokens and looks like the rest of the product. Its external-store runtime lets our own session event stream drive it, so the library does not dictate the backend protocol.

Tool calls, approvals, machine status and connector denials are rendered by our components plugged into the library's message-part slots.

**Alternatives.** Build chat from scratch: contradicts `AGENTS.md`. Use a fully styled kit (chatscope, a shadcn-based AI kit, MUI chat): fastest, but imports a second visual language and, for shadcn-based kits, the library the brief excludes. Vercel AI SDK UI hooks alone: state management only, leaves the hard rendering work to us and assumes its own stream protocol.

**Consequences.** One external UI dependency, confined to `apps/web/src/features/chat`. Its styled example components are not used. The owner later confirmed that popular libraries may be used freely, so the library's styled building blocks may be used where they save work, themed with our tokens.
