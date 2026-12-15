# Design system — Quillion Agents

Direction: calm, trustworthy B2B support tool. Quiet surfaces, one accent,
real typography, generous whitespace. No gradients, no decorative noise.

## Typography

Self-hosted via `@fontsource-variable/*` (bundled by Next.js — no external
requests, no trackers):

- **Display / headings**: Fraunces Variable (serif), weight 600, applied to
  `h1`/`h2` globally; `font-display` utility available for one-off uses.
- **Body / UI**: Inter Variable, weights 400–700; `font-sans` is the default.
- Scale (Tailwind defaults, rem): 12 caption / 14 body-sm / 16 body /
  18 lead / 20–30 section / 36 page titles. Page titles use `text-2xl`–`text-3xl`.
- Line height 1.5 for body, 1.2 for headings. `-0.01em` tracking on headings.

## Color tokens (`globals.css`, dark via `prefers-color-scheme`)

| Token | Light | Dark | Use |
|---|---|---|---|
| `--bg` | `#f4f5f7` | `#0f1115` | page background |
| `--card` | `#ffffff` | `#171a21` | cards, panels |
| `--fg` | `#111827` | `#e5e7eb` | primary text |
| `--muted` | `#6b7280` | `#9ca3af` | secondary text |
| `--border` (`--line`) | `#e5e7eb` | `#2a2f3a` | hairlines, inputs |
| `--accent` | `#4f46e5` (indigo) | `#818cf8` | primary actions, active nav |
| `--accent-fg` | `#ffffff` | `#0f1115` | text on accent |
| `--danger` / `--success` / `--warn` | `#dc2626` / `#16a34a` / `#d97706` | lighter variants | status |

One accent only (indigo). Status colors are semantic, never decorative.
All pairings meet WCAG AA (muted-on-bg ~4.6:1 light, ~5.9:1 dark).

## Spacing, radius, elevation

- 4px base scale (Tailwind). Cards: `p-5`/`p-6`, `gap-4`/`gap-6` sections.
- Radius: `rounded-lg` (8px) cards/inputs, `rounded-md` (6px) buttons,
  `rounded-full` only for badges/pills.
- Elevation: single soft shadow on cards (`shadow-sm` equivalent via
  `shadow-[0_1px_2px_rgba(16,24,40,0.06)]`), no heavy drop shadows.
- Layout: sidebar 16rem on `lg+`, collapses to top bar under 768px;
  content `max-w-6xl`.

## Components

- **Buttons**: primary = accent bg + accent-fg text; secondary = card bg +
  border; danger = danger text/border. `rounded-md`, `px-3.5 py-2`, 14px
  medium. One primary action per view.
- **Cards**: white/`--card`, 1px `--border`, `rounded-lg`, soft shadow.
  Used for stat cards, forms, tables.
- **Tables**: header row `text-xs uppercase tracking-wide text-muted`,
  row hover `bg` tint, dividers `--border`. Empty states: muted icon +
  one-line explanation + primary next-step button.
- **Badges/status**: `rounded-full px-2 py-0.5 text-xs` tinted by status
  (open=accent, answered=success, handed_off=warn, resolved=muted).
- **Forms**: label above input, `rounded-md border --border bg-card`,
  focus ring accent (`focus:ring-2`), error text `--danger` below field,
  helper text `--muted`.
- **Nav**: sidebar with logo mark + PRODUCT_NAME, active item = accent
  tint + accent text, pending-count badge on Access requests.
- **Widget** (customer-facing): compact bottom-right bubble, 22rem panel,
  rounded-2xl, avatar + name header, plain-text messages, typing dots,
  handoff notice styled as system message.

## Accessibility & responsiveness

- Semantic landmarks (`nav`, `main`), labelled inputs, visible focus rings,
  `prefers-reduced-motion` respected (no autoplay animation anywhere).
- Keyboard: all controls reachable, Esc closes widget panel, Enter sends.
- Responsive from 360px: tables scroll horizontally, sidebar becomes a
  top bar, stat cards stack 2→1 columns.
- Customer text renders as plain text only (no raw HTML); CSP restricts
  script/style/img/connect origins.

## Microcopy

Plain language, second person for customers ("Your ticket"), sentence
case. Empty states always say what to do next. No developer jargon
("handed off" → "A teammate will take a look").
