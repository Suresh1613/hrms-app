---
name: halcyon-ui
description: The CGS HRMS "Halcyon" design system (replaced claymorphism on 2026-12-16) - warm-neutral light / true-neutral dark tokens, one orange accent, primitives, shell, command palette, chart palette and page layout rules, built from 21st.dev components. Use when building, restyling or reviewing any page in employee\frontend or admin\frontend.
---

# Halcyon UI (CGS HRMS)

Sources (21st.dev, adapted - structure kept, tokens are ours):
- Dashboard Shell by isaiahbjork - https://21st.dev/@isaiahbjork/components/app-dashboard-shell (layout, sidebar, KPI card, segmented control, table look)
- Command Palette by vovalopuh13 - https://21st.dev/@vovalopuh13/components/command-palette (Ctrl+K palette: fuzzy search, grouped results, preview pane)
- Split Sign In Form by diarmuradi - https://21st.dev/@diarmuradi/components/sign-in-3 (login layout)

## Tokens (`src/index.css`, shadcn names so 21st components map 1:1)
| Token | Light (default) | Dark (`[data-theme=dark]`) |
|---|---|---|
| `background` | `#f7f3ea` | `#111111` |
| `card` | `#fffcf6` | `#141414` |
| `panel` (sidebar, table head) | `#f8f2e7` | `#0d0d0d` |
| `border` / `border-strong` | `#eee6db` / `#e1d7c8` | `#252525` / `#363636` |
| `foreground` / `muted-foreground` / `soft` | `#171717` / 56% / 46% | `#ededed` / 58% / 40% |
| `primary` (only accent) | `#ec7d43` | `#ec5c13` |
| status | success `#2f9e6b`, warning `#c98a1b`, danger `#d4553a`, info `#3b7fc4`, violet `#8b6fd6` | brighter variants |
Radii: cards 16px, controls 9px, chips 6px. Shadows: `--shadow-surface`, `--shadow-soft`, `--shadow-inset`, `--shadow-menu` (subtle inset depth, never heavy drop shadows).
Utility classes: `surface` (card), `surface-sm`, `panel-inset` (wells), `field` (all inputs/selects/textareas), `num` (mono tabular figures), `eyebrow`, `skeleton`, `scrollbar-thin`.

## Primitives (`src/components/ui.tsx`)
`PageHeader` (every page starts with it: title, one-line description, actions), `Card` (title, description, action), `Kpi` (label, mono value, delta chip, sparkline), `Sparkline`, `Tabs`/`Segmented` (sliding thumb), `Button` (primary | ghost | outline | subtle | success | danger; sizes sm/md), `IconButton` (always with label), `Badge` + `StatusBadge` (dot + sentence-case label), `Table` (hairline, uppercase 11px head, 44px rows), `Pager`, `Field`, `Progress`, `Avatar`, `Modal`, `Empty`, `ErrorNote`, `AiBadge`, `toast`.
Tones: `primary | info | success | warning | danger | violet | neutral` (old clay names are aliases only - do not use them).

## Shell & AI surfaces
- `Shell.tsx`: collapsible sidebar (icon rail at 64px, drawer under lg), mono section labels, active item = card chip + 3px accent bar; header = breadcrumb (section / page), search trigger (Ctrl K), mic, Copilot, live notifications, theme, role badge.
- `CommandPalette.tsx`: pages + Copilot suggestions + "Ask: <free text>" + preferences.
- `Copilot.tsx`: right-side panel, composer with mic / send, confirmation cards (Confirm & Execute / Cancel) for every state-changing AI action.
- `AccountSecurity.tsx`: password change, MFA enrolment, forced gates.

## Rules
1. One accent. Orange marks the primary action, active nav and focus only; data hues come from `PALETTE` in `lib/theme.ts`.
2. No gradients on buttons/cards, no glass, no decorative 3D blobs or neumorphic/clay shadows. Real HR data in every visual.
3. Numbers use `num` (mono, tabular); money via `inr()`; IST via `fmtDate/fmtTime`.
4. Density: 13-13.5px body, 22px page titles, 12-16px gaps. Prefer tables + segmented filters over card mosaics.
5. Accessibility: labelled icon buttons, `Field` labels, visible focus ring (`--ring`), reduced-motion respected, keyboard paths for palette/dialogs.
6. Charts: Recharts with `axisStyle`, `gridStroke`, `tooltipStyle`; ECharts via `<EChart>` (theme-aware).
