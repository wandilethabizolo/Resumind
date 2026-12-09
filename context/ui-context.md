# UI Context

## Theme

Dual light and dark institutional theme driven by Tailwind CSS v4 (`@custom-variant dark (&:where(.dark, .dark *));` in `src/index.css`), persisted in `localStorage` (`resumind_theme`) with `prefers-color-scheme` fallback. Surfaces use clean white cards and crisp slate borders on neutral slate canvas backgrounds (`#f8fafc` light / `#090e1a` dark) with subtle ambient radial accents and unified Eswatini emerald-teal (`#0F5C4D`) primary CTAs.

## Colors

| Role | Token / Class Usage | Value |
| --- | --- | --- |
| Page background (light) | `.resumind-bg` (`--bg-base`) | `#f8fafc` |
| Page background (dark) | `.dark .resumind-bg` (`--bg-base`) | `#090e1a` |
| Surface card (light / dark) | `bg-white` / `dark:bg-slate-900` | `#ffffff` / `#0f172a` |
| Primary text | `text-slate-900` / `dark:text-slate-100` | `#0f172a` / `#f8fafc` |
| Muted text | `text-slate-600` / `dark:text-slate-400` | `#64748b` / `#94a3b8` |
| Primary CTA accent | `bg-[#0F5C4D]` / hover `bg-[#0c4a3e]` | `#0f5c4d` / `#0c4a3e` |
| Brand gradient / banner | `.resumind-cover-banner` | `#0b3b32` -> `#0f5c4d` -> `#134e6f` |
| Deep slate-emerald hero | Landing hero & brand accent | `#062a22` -> `#0f5c4d` |
| Border default | `border-slate-200` / `dark:border-slate-800` | `#e2e8f0` / `#1e293b` |
| Error / alert | `text-red-700` / `bg-red-50` (`dark:bg-red-950/60`) | `#b91c1c` / `#fef2f2` |
| Success / confirmation | `text-emerald-800` / `bg-emerald-50` | `#065f46` / `#ecfdf5` |

## Typography

| Role | Font | CSS Variable |
| --- | --- | --- |
| Display / Headings | `Plus Jakarta Sans` | `--font-display` |
| UI Body Copy | `Public Sans` | `--font-body` |
| Code / Mono / Numerics | `JetBrains Mono` (`tabular-nums`) | `--font-mono` |

## Border Radius

| Context | Class |
| --- | --- |
| Buttons, inputs, inline badges | `rounded-lg` |
| Content cards, banners, dropdowns | `rounded-xl` |
| Modals, elevated dialog panels | `rounded-2xl` |
| Avatars, status dots, icon pills | `rounded-full` |

## Component Library

Custom modular React 19 functional components styled directly with Tailwind CSS v4 utility classes (`src/components/*.tsx`) alongside a global `ToastProvider` (`src/context/ToastContext.tsx`). No runtime external UI kit or CSS-in-JS dependencies; all views load cleanly via React `lazy()` + `Suspense` from `src/App.tsx`.

## Layout Patterns

- **Authenticated Shell (`src/App.tsx`)**: Sticky top navbar (`backdrop-blur-sm`) housing brand logo, expandable global search (People / Jobs / Companies + trending keywords), primary tab bar with URL hash routing (`#home`, `#network`, `#jobs`, `#coach`, `#messages`, `#notifications`, `#employers`, `#profile?user=<id>`), theme toggle, mobile Alerts bell utility trigger, user menu, and a clean 5-item mobile bottom navigation bar (`min-h-[44px]`).
- **Landing Page (`src/components/LandingView.tsx`)**: Clean top bar + 12-column desktop split hero (`lg:col-span-6` value proposition + Google OAuth + toggleable Email/Password/Reset form alongside `lg:col-span-6` cover banner).
- **Onboarding & Feedback**: Non-blocking inline `HomeFeed` setup checklist with an on-demand Quick Setup modal trigger, optimistic bookmark/reaction updates with rollback + toast alerts (`useToast()`), and geometry-matching loading skeletons across feed, jobs, network, notifications, messages, profile, career coach, and employer views.
- **Responsive Workspaces & Modals**: Horizontally scrollable sub-tab bars on `< lg` viewports (`CareerCoachView`, `EmployerWorkspaceView`), responsive chat viewport height (`MessagesView`), and centered overlay dialogs (`PostModal`, `PostAnalyticsModal`, `ReportModal`, `ProfileView` edit dialog, `EmployerWorkspaceView` candidate detail modal) with keyboard Escape and backdrop dismissal.

## Icons

`lucide-react` stroke icons exclusively (`h-3.5 w-3.5` compact inline/badges, `h-4 w-4` buttons and form actions, `h-5 w-5` navigation and header controls).
