# Board Vault design system

This is the public visual and interaction contract for Board Vault. It keeps
the interface calm and legible while the product is still evolving. The
system is intentionally expressed through Tailwind utility classes and shared
components; add a token or component before inventing a one-off treatment.

## Product direction: the game-night table

Board Vault should feel like the table where a group plans, chooses, plays,
and remembers games together:

- **Warm and practical:** the content and the next decision lead. Decorative
  surfaces should support orientation, not compete with the game information.
- **Shared, with clear boundaries:** group context is collaborative, while a
  personal shelf, wishlist, and account settings remain visibly private.
- **Explainable:** recommendations, acquisition intent, attendance, and
  destructive actions should state what the system knows and what will happen.
- **Quiet under pressure:** loading, empty, error, permission, and partial
  states should be useful and actionable rather than theatrical.

## Colour: the "Ciruela" palette

Plum is the primary colour, Sunglow the accent, and the backgrounds are lilac
(light) or plum charcoal (dark). The tokens are CSS variables in
[`styles.css`](../frontend/src/styles.css) and Tailwind colours named
`bv-*`. Each class switches with the theme on its own, so write `bg-bv-surface`,
not `bg-white dark:bg-zinc-900`. **Do not use Tailwind's palette colours
(`zinc`, `indigo`, `red`, …) in templates.**

People choose a **color scheme** (System, the default, following the device;
Light; or Dark) and a **theme** (below) in **Settings → Appearance**. To show
the light tokens inside a dark page (as the Appearance previews do), wrap the
element in `class="theme-light"`; `class="dark"` does the opposite.

| Token | Tailwind class example | Use | Light | Dark |
| --- | --- | --- | --- | --- |
| `--bv-bg` | `bg-bv-bg` | App background | `#F3EDF9` | `#201C20` |
| `--bv-surface` | `bg-bv-surface` | Cards, panels, dialogs | `#FFFFFF` | `#292429` |
| `--bv-surface-2` | `bg-bv-surface-2` | Chips, rows, fields, hover | `#ECE2F4` | `#352D34` |
| `--bv-border` | `border-bv-border` | Borders and dividers | `#DCCDE8` | `#483E46` |
| `--bv-text` | `text-bv-text` | Main text | `#24121E` | `#F6EEF3` |
| `--bv-text-muted` | `text-bv-text-muted` | Secondary text, metadata | `#66505E` | `#BFA9B8` |
| `--bv-primary` | `bg-bv-primary`, `text-bv-primary` | Main action, links, active state | `#8A2C7A` | `#E58AD0` |
| `--bv-on-primary` | `text-bv-on-primary` | Text on primary | `#FFFFFF` | `#3A0B30` |
| `--bv-primary-soft` | `bg-bv-primary-soft` | Labels and soft backgrounds | `#F7E3F1` | `#3D1E36` |
| `--bv-on-primary-soft` | `text-bv-on-primary-soft` | Text on primary-soft | `#6B1B5D` | `#F4B8E4` |
| `--bv-accent` | `bg-bv-accent` | Sunglow: favourites, winners, highlights | `#FFD166` | `#FFD166` |
| `--bv-on-accent` | `text-bv-on-accent` | Text on accent | `#3A0B30` | `#3A0B30` |
| `--bv-success` | `text-bv-success` | Confirmed, reasons for | `#2A7A4B` | `#63C993` |
| `--bv-warning` | `text-bv-warning` | Maybe, warnings | `#8C5A08` | `#F0B65E` |
| `--bv-danger` | `text-bv-danger` | Can't come, errors, destructive actions | `#B3262E` | `#FF7F86` |

`--bv-on-success`, `--bv-on-warning`, and `--bv-on-danger` are our additions
(white in light mode, dark plum in dark mode) for text on a filled status
colour, such as the danger button.

### Themes

Ciruela is the Board Vault palette and the default. For people who would
rather not look at plum all day, three more themes change the neutrals
(background, surfaces, border, text), the primary family, and the shadow, in
light and dark. Sunglow, the status colours, and the player colours stay the
same in every theme, so a player's colour never changes meaning.

| Theme | Feel | Light bg / primary | Dark bg / primary |
| --- | --- | --- | --- |
| Ciruela | Plum and lilac (default) | `#F3EDF9` / `#8A2C7A` | `#201C20` / `#E58AD0` |
| Felt | The green of a card table | `#E8F1ED` / `#0F6E62` | `#161F1C` / `#6FD3BF` |
| Harbor | Deep sea blue | `#EAF0F7` / `#1F5FA8` | `#171C23` / `#8DBDF2` |
| Graphite | Quiet grays | `#EEEFF1` / `#3A4250` | `#1A1B1E` / `#C9D2DF` |

Felt, Harbor, and Graphite are proposals awaiting the designer's review.

- A theme is `data-theme="felt"` on `<html>`, set by
  [`ThemeService`](../frontend/src/app/core/services/theme.service.ts) and,
  before Angular starts, by the script in `index.html`. Its blocks in
  `styles.css` follow Ciruela's (`[data-theme="felt"]` for light,
  `[data-theme="felt"].dark` for dark); equal specificity, so source order
  wins. To preview a theme anywhere, put `data-theme` on the element together
  with `theme-light` or `dark`.
- Adding a theme: a light and a dark block that set the same tokens as Felt,
  the browser bar colours in `index.html` and `THEME_COLORS` in
  `theme.service.ts` (equal to its `--bv-bg`), an option on the Appearance
  page, and a passing `npm run check:contrast`.
- Write components with `bv-*` tokens and they work in every theme. A
  hard-coded plum (in an SVG, a gradient, Clerk) will look wrong in Felt.

### Text size and high contrast

- **Text size** (Default, Large 112.5%, Larger 125%) sets the root font size
  through `data-text-size` on `<html>`. Tailwind sizes in `rem`, so text,
  spacing, and buttons grow together. Size things in Tailwind units or `rem`,
  not `px`, or they will not grow. `<app-icon [size]="18">` takes pixels at
  the default size and renders them in `rem`.
- **High contrast** follows the device (`prefers-contrast: more`) with no
  setting of its own: muted text and borders move toward the main text
  colour in every theme.

### Rules

- **Primary** only for the main action of a screen and for the active state
  (current tab, selected chip). Other buttons are outlined: `appButton
  variant="secondary"`.
- **Sunglow (accent)** in light mode is always a fill with `on-accent` on top
  (chips, winner badges, the Reviews tile). Never use it as text or a lone
  icon on a light background: it fails contrast (1.4:1). In dark mode it may
  be an icon colour, so rating stars are `text-bv-warning
  dark:text-bv-accent`.
- **primary-soft with on-primary-soft** for informative labels ("In the
  group", "92% match", counts on cards): `<app-badge>`.
- **success, warning, danger** for attendance states and recommendation
  reasons, always with text or an icon, never colour alone. For a tinted
  background use opacity: `bg-bv-danger/10 border-bv-danger/30
  text-bv-danger`. Otherwise don't use them as decoration. The designer
  approved two exceptions: section colours on hub cards (below) and the
  wishlist heart, which is `text-bv-danger`.
- **Hub cards** (`/collection`, `/play`) each get a `tone`. The icon tile
  uses the full colour and the card a faint tint of it, mixed into the
  surface so it stays opaque: My Games `primary`, Browse `success`, Reviews
  `warning`, Wishlist `danger`; Upcoming `primary`, What to play `accent`,
  History `success`, Record a session `warning`. Their count badges use the
  same tone.
- **Player colours** always with the initial or the name visible.
- On a primary fill, secondary text uses `text-bv-on-primary/80`, not a soft
  token.
- Modal backdrops are `bg-black/50` in both themes.
- Tinting a component: `<app-badge>` and `<app-card-section>` take a `tone`
  (`primary`, `accent`, `success`, `warning`, `danger`, `neutral`;
  `types/tone.type.ts`).
- Never pair a `bv-*` colour with `dark:`. The tokens already switch with the
  theme, so `dark:bg-bv-surface` alone leaves the light theme with no
  background (a see-through field). Write `bg-bv-surface`. Use `dark:` only
  to pick a *different* token in dark mode, as the rating stars do.

### Player colours

Eight colours identify players (avatars, owners, winners). Avatars store the
light hex; [`playerColour.ts`](../frontend/src/app/core/utils/playerColour.ts)
renders it through `--bv-player-N` so it follows the theme, and maps colours
from the earlier avatar palette onto the nearest player colour.

| Token | Light | Dark |
| --- | --- | --- |
| `--bv-player-1` | `#C0392B` | `#FF9C8F` |
| `--bv-player-2` | `#B45309` | `#FDBA74` |
| `--bv-player-3` | `#4D7C0F` | `#BEF264` |
| `--bv-player-4` | `#047857` | `#6EE7B7` |
| `--bv-player-5` | `#0E7490` | `#67E8F9` |
| `--bv-player-6` | `#1D4ED8` | `#93C5FD` |
| `--bv-player-7` | `#7E22CE` | `#D8B4FE` |
| `--bv-player-8` | `#BE185D` | `#F9A8D4` |
| `--bv-on-player` | `#FFFFFF` | `#14101A` |

### Contrast (WCAG AA)

Text needs 4.5:1, large text and icons 3:1.
[`scripts/check-theme-contrast.mjs`](../scripts/check-theme-contrast.mjs)
(`npm run check:contrast`, run in CI) checks every theme in light and dark:
text, muted text, and primary on the bg and both surfaces; status colours on
the bg and surface; each `on-*` colour on its fill; and rating stars at 3:1.
Two known exceptions: Sunglow as an icon on a light surface (1.4:1), which
the rules above forbid, and status text on surface-2 (4.2:1 in Ciruela
light), so keep success, warning, and danger text off surface-2. Notices
tinted `bg-bv-warning/10` on the page are checked for text, muted text, and
the warning icon. Add new
pairs to the script before using them.

Use Lucide icons through `<app-icon name="…">` alongside text; icons are
supporting language, not the only label for an action. `IconComponent` draws
them from the `lucide` package's data in one template (#110): to add one,
import it by name from `lucide` and add it to `ICON_EXPORTS`. An icon is hidden
from screen readers unless it has a `label`.

## Type and spacing

- Use the application sans-serif stack already defined by the frontend.
- Use one clear page heading, then short section headings. Do not encode
  hierarchy with color alone.
- Prefer Tailwind's regular spacing scale (`p-4`, `gap-4`, `space-y-6`, and
  their responsive variants). Keep related controls close and separate major
  decisions with generous vertical rhythm.
- Use `text-sm` for supporting metadata, `text-base` for controls and body
  copy, and `text-xl`/`text-2xl` for page and section headings. Increase size
  for hierarchy, not decoration.
- Keep line length comfortable on reading surfaces. Long names, notes, and
  translated titles must wrap rather than force horizontal scrolling.
- A title kept to one line beside controls (a game in a row with its stars)
  uses `truncate`, and every flex item between the row and the text needs
  `min-w-0`: a flex item is otherwise as wide as its longest line, so the
  title never cuts and pushes the controls out of the card (#380). The
  element with `truncate` needs nothing more when it is itself the flex item:
  its `overflow: hidden` already lets it shrink. Give the
  item that holds the title `flex-1` and the controls `shrink-0`, and the
  full title in `title` for hovering. Game titles are not cut in code; people and group names are,
  once, when they arrive (`shortName`), with `truncate` as the safety net.

## Shape, elevation, and interaction

- Use rounded corners consistently: `rounded` for fields and compact
  controls, `rounded-lg` for cards and panels, and `rounded-xl` only for a
  meaningful hero or dialog surface.
- Keep shadows restrained (`shadow-sm` for surfaces, stronger elevation only
  for an open dialog or important floating control).
- Every interactive element needs a visible `focus-visible` ring, a usable
  label, and a disabled state that remains readable.
- Keep touch targets at least approximately 44px high where practical. Do
  not make icon-only controls carry essential meaning without an accessible
  name and a nearby visible explanation when the action is unfamiliar.
- Respect `prefers-reduced-motion`; motion must not be required to understand
  state or complete a task.

### Shared controls

- **Game artwork:** `<image-background [src]="game.imageUrl" [title]="title"
  [seed]="game.id" [alt]="…" />` shows a game's picture everywhere. A game
  without artwork gets a title tile instead (#387). The tile shows the title,
  or its initials on a thumbnail narrower than 7rem, on one of three
  contrast-checked pairs: primary-soft, primary, or surface-2. The game's id
  picks the pair, so a game looks the same everywhere. Never Sunglow or a
  player colour, which carry meaning. The tile is generated, not stored, and
  is never AI art (ADR-0015). Always pass `title` and `seed`; without a title
  it falls back to a faint dice mark. An empty `alt` marks the picture as
  decorative and hides it from screen readers.
- **Explaining a feature:** `<app-info-popover label="About …">` renders a
  (?) button; put the explanation in its content. A mouse opens it on hover,
  and a click or tap pins it open (touch screens have no hover). Escape or a
  click outside closes it. Say what the feature records, for how long, and
  who can see it.
- **Wishlist:** `<app-wishlist-toggle [game]="game" />` is the heart on a
  game cover (game page, Browse, Wishlist). Position it from the parent
  (`class="absolute right-2 top-2"`). It reads and updates
  `DataService.userWishlist`, slides open to name its action with a mouse or
  keyboard focus, and its toast offers Undo. Hide it once the game is owned.
- **Rating a game:** `<app-star-rating [value]="review" [label]="title"
  (rated)="save($event)" />` is five stars on the 0–10 review scale (each
  star is 2). Reviews and the after-the-night ratings on a session use it.
- **On/off settings:** `<app-switch [checked]="on" labelledBy="id-of-its-label"
  (toggled)="save($event)" />` is a `role="switch"` button. Its name is the
  text next to it, so give that text an id. It only asks: `toggled` emits the
  new value and the parent saves it and updates `checked`.
- **Toggle chips:** `<button type="button" class="app-chip"
  [attr.aria-pressed]="isChosen">` for filters and choices (group, people,
  durations, players). The chosen chip takes the primary fill. Wrap a set in
  a `<fieldset class="min-w-0">` with a `<legend>`: without `min-w-0` a
  fieldset cannot shrink below its widest chip and a long name widens the
  page on phones.
- **Text fields:** `class="app-input"` on inputs, selects and textareas. A
  `<textarea class="app-input">` sizes itself (`styles.css`): it grows with
  what is written from about three lines to about nine, then scrolls, and a
  drag only makes it taller or shorter within those limits, never wider. Leave
  out `rows` and height utilities (`min-h-*`, `h-*`, `resize-*`) so every
  text box behaves the same; a utility would win over the shared rule.
- **Who, at a glance:** `<app-people-faces [people]="faces" [label]="…" />`
  is a row of overlapping faces with "+N" for the rest: who came, who played,
  who did something. `highlight` marks a winner with an award, `muted` someone
  who left. The faces are decoration; `label` is what screen readers hear
  (the names when left out). Prefer it to a list of names wherever a row of
  people fits.
- **Session timing:** `core/utils/sessionTiming.ts` says whether a scheduled
  or started session is `planned`, `live`, or waiting for results (`wrap-up`,
  12 hours after the date of a planned night, 24 hours after the date of a
  started one), and formats date blocks and "in 6 days" labels. Home, Play,
  Upcoming, the group page and the game night page all use it: a `wrap-up` night asks
  for results (Record results, or Finish if it was started) instead of answers
  and Start, and is never "Live now".
- **The way back:** `<a appBackLink [routerLink]="…">Back to the group</a>`
  (`components/ui/back-link/`) is an arrow and where it goes, in muted text,
  above the page heading. Every focused page (`LayoutBasicComponent`, which
  has no navigation) starts with one, so there is always a way out that
  looks the same. Inside `<app-page-header>` it goes in the slot above the
  title. Go back to the page it belongs to (the group, Home for a new group,
  Browse), and keep what the person had there (Propose a game goes back to
  Browse with the same search).
- **Board Vault unreachable:** `<app-connectivity-banner>` is the one notice
  for it, shown by both layouts (see
  [architecture](architecture.md#slow-and-failed-requests)). Do not toast a
  failed load while `ConnectivityService.isDegraded()` is true. Say in place
  what is missing, and keep reporting failed saves.
- **Saving:** show the stored value until the save succeeds, lock the control
  and mark its button busy (`[loading]`) while it saves, and say a failure
  next to the control (`role="alert"`, `text-bv-danger`), keeping what the
  person typed or picked so trying again is one click. A toast alone is not
  enough: it fades while the wrong value stays (see
  [architecture](architecture.md#slow-and-failed-requests)).
- **Loading, failed, empty (#256):** render a piece of loaded data through
  its one state, `ResourceState<T>` (`core/async/resource-state.ts`):
  `loading` (nothing loaded yet), `refreshing` (a newer copy is on its way,
  the old one stays), `error` (with what loaded before, if anything) or
  `ready`. `DataService` gives one per list (`userGroupsState`, …), loaded
  once the page names it with `dataService.use([...])` (#263), and
  `ResourceSignal` or `toResourceState(observable$)` makes one elsewhere.
  Show it with `<app-async [state]="state()" loadingLabel="Loading your
  groups" errorMessage="Your groups could not be loaded." (retry)="…">` and
  `<ng-template>` slots: `appAsyncLoading` (the skeleton, in the shape of
  what comes), `appAsyncEmpty`, `appAsyncError` (optional; the default is
  the message with Retry) and `appAsyncReady let-value`. It shows nothing
  for the first 150 ms, then the skeleton for at least 300 ms, so nothing
  flashes; after 8 s it says the load is taking longer than usual and offers
  Retry. A refresh keeps the content, with a small "Refreshing…"; a failed
  refresh keeps it too, with "This may be out of date." and Retry. It sets
  `aria-busy` while loading and a screen-reader label in a `role="status"`,
  and skeletons pulse only under `motion-safe:`. The empty state appears only
  after a successful load: never say "0", "nothing yet" or "nobody" while a
  list loads or after it failed. A count that has not loaded reads
  "Loading…" or "Unavailable". `mapState` derives one state from another
  (the games waiting for your rating come from your groups and the nights you played),
  `settledValue` reads a value only once it is loaded and current, and a
  page-wide skeleton waits on `isFirstLoad(state)`, not `isPending`, so a
  refresh never takes the content away.
- **Page skeletons (#260):** a page that loads in parts shows each part as
  soon as it can, and a skeleton in its place until then, in the grid, sizes
  and spacing of the real markup so nothing moves when it comes. They live in
  `components/skeletons/`: `app-skeleton-session-page`,
  `app-skeleton-group-page` and `app-skeleton-history` for a whole page, and
  per section `app-skeleton-session-body`, `-session-actions`,
  `-played-games`, `-recent-sessions`, `-standings` and `-library`. A
  recorded night is `app-skeleton-history-entry`, the card of
  `app-history-entry`, shared by History and the group page. Shape one from what is
  already known: a game night's body has as many rows as the night lists
  games and people (up to a few), and a planned night with nothing played
  shows no played section. A count whose label is known shows the label with
  a placeholder for the number (`app-session-summary [statsLoading]`). A
  skeleton inside another passes `[nested]="true"`, so only the outer one
  pulses, and every skeleton is `aria-hidden` next to its own screen-reader
  label. A section that is left out when it is empty (the group's standings)
  keeps its skeleton while it loads and is hidden only once it is known to be
  empty. A section with markup of its own (the shortlist of games to buy, the
  people, the history of changes) draws its skeleton inline, with a
  `data-testid` ending in `-skeleton`. For a part with content after it, use
  `<app-async holdSpace>`: during the first 150 ms it keeps the skeleton's
  space, invisible, so the sections under it do not jump down when it shows.
  A count that varies (the recent nights) cannot be known before it loads, so
  its skeleton holds the most the page shows. History does the same once its
  nights are in: while the totals load, each number shows its label and a bar,
  and the Game and Group filters stay, disabled, until there is something to
  choose. A history with one game, or with nights but no games played, then
  loses that filter or the "Most played" line: a small move, and rare.
- **More skeletons (#261):** Home waits for your groups, invitations and
  nights together (`isLoadingHome`), so it shows one skeleton for the whole
  page, its header buttons included, instead of filling in part by part. The
  game page uses `app-skeleton-game-page`, and a list of people to pick (plan
  a night, record a session) uses `app-skeleton-people-grid [count]`, sized
  from the group's people. A hub tile whose count is still loading passes
  `[loading]="true"` to `app-badge`, which keeps the pill's size and reads the
  label to screen readers. A number that is loading (the night's counts, your
  proposal stats) shows a bar its size, and a switch whose value is loading
  (the privacy choice) shows a pill instead of a wrong position.
- **Undo:** for a quick, reversible action, act at once and pass an action
  to the toast instead of asking for confirmation first:
  `toastService.success('Removed from your wishlist', { label: 'Undo', run: () => … })`.
  Destructive or shared changes still confirm first.
- **Floating at the bottom:** add `var(--bottom-bar)` to the `bottom` of anything
  fixed there, as toasts do, so it stays above the phones' tab bar. It is `0px`
  on pages without the bar and on wide screens.

### Buttons and links

Pick the element by what it does, then the look:

| It… | Element | Looks like a button? |
| --- | --- | --- |
| Runs an action (save, delete, open a modal) | `<button>` | Add `appButton` |
| Goes to another page or URL | `<a routerLink>` or `<a href>` | Add `appButton` if it is a call to action; otherwise a plain styled link |

Navigation is always an `<a>`, even when it looks like a button, so new tab,
middle-click, and "copy link address" work and screen readers announce a link.
Never navigate from a `<button (click)>`.

`appButton` (`components/ui/button/`) is a component that attaches to the
native element, so every attribute and directive (`routerLink`,
`queryParams`, `aria-*`, `form`, `target`) works on it directly:

```html
<button appButton (click)="save()">Save</button>
<button appButton variant="danger" icon="trash" [loading]="isDeleting()">Delete group</button>
<button appButton type="submit" [disabled]="form.invalid" [wide]="true">Create group</button>
<a appButton variant="secondary" routerLink="/collection/browse" icon="plus-lg">Add games</a>
```

- Inputs: `variant` (`primary`, `secondary`, `danger`, `success`, `accent`), `size`
  (`small`, `medium`, `large`), `icon`, `loading`, `disabled`, `wide`, and
  `type` on buttons.
- `type` defaults to `button`; set `type="submit"` for the form's submit
  button.
- `loading` disables the button and swaps the icon for a spinner; the label
  stays.
- `disabled` on a link removes it from the tab order and blocks clicks.
- Import `ButtonComponent` in the component that uses it. Without the import,
  Angular ignores the `appButton` attribute silently and the element renders
  unstyled.
- Do not use the `app-btn-*` classes in templates or rebuild a button from
  colour utilities; they are the component's internals in `styles.css`.
- `accent` is Sunglow with `on-accent` text, only for a call to action on a
  primary band (the landing page's closing card), where a primary button
  would disappear.
- Coloured buttons keep white text in both themes; buttons shrink by 5% while
  pressed. Toggle chips, tabs, menu items, and icon-only controls are not
  buttons in this sense and keep their own styles.

## Logo and app icons

The mark, "Round", is four rounded pieces turning around an empty square: a
pinwheel. Everyone takes a side and the middle is shared, like a group around
the table. It is abstract and one flat colour. Geometry, on a 64×64 viewBox:
four 28×16 pieces with corner radius 3 and 2-unit gaps, filling 9 to 55 (9 of
padding on every side), around a 12×12 empty centre. Keep the proportions;
no strokes or effects.

| File | Use |
| --- | --- |
| `components/ui/logo` (`<app-logo>`) | The mark inline in the app, in `currentColor`: header, footer, landing. |
| `public/images/logo.svg` | The mark as a file, fixed plum, for anything outside the app. |
| `public/favicon.svg` | Browser tab: plum on light, `#E58AD0` on dark (`prefers-color-scheme`). |
| `public/favicon.ico` | Older browsers: 16, 32, and 48 px, plum mark on a lilac square. |
| `public/icons/icon-192.png`, `icon-512.png` | Web manifest icons, plum mark on lilac; `icon-512.png` is the large app icon. Link previews use localized wide cards in `public/images/game-night-*.png`. Regenerate from `frontend/` with `node scripts/render-share-cards.mjs`. |
| `public/icons/icon-maskable-512.png` | Android adaptive icon: full-bleed plum with the white mark at 60%, inside the safe zone. |
| `public/icons/apple-touch-icon.png` | iOS home screen (180 px, square; iOS rounds it). |

- **Colour:** plum (`text-bv-primary`) by default. In the app, write
  `<app-logo class="text-bv-primary" />`; the token switches to `#E58AD0` in
  dark mode on its own. On plum or dark fills use white, or Sunglow on the
  plum charcoal. Monochrome: `text-bv-text`, or pure black or white.
- **One mark at every size:** it stays readable down to 16 px, so there is no
  small-size variant.
- **Lockup:** the mark sits left of "Board Vault" in the app's sans-serif,
  bold. The gap is about 0.3× the mark's height and the mark about 1.3× the
  text's cap height (header: 28 px mark, `text-2xl`, `gap-2`). Never put text
  inside the mark.
- [`manifest.webmanifest`](../frontend/public/manifest.webmanifest) makes the
  app installable (standalone, starts at `/dashboard`). There is no service
  worker: nothing is cached offline, so signed-in data is never stale.

## Layout patterns

- **App shell:** one landmark, one page heading, responsive navigation, and a
  current-group context when group-scoped content is shown.
- **Decision surface:** explain the decision first, then expose secondary
  details such as scores, history, or technical metadata.
- **Collection surface:** distinguish private shelf, personal wishlist, and
  group acquisition intent in both copy and visual grouping.
- **Session surface:** show lifecycle state, attendance, games, and the next
  action together. Destructive completion or cancellation requires an
  explicit confirmation.
- **Product samples (landing page):** small samples of the app, never
  screenshots, filled from `pages/landing/landing.fixtures.ts` (the example
  group "Friday Crew") and set in plain surface cards. Reuse a real
  component where it fits (`app-recommendation-card`, `review-display`,
  `app-image-profile`); the rest is light markup. The games are real and
  well known, but only our own artwork from `public/images/landing/`
  appears: flat covers in the Board Vault style, never publisher box art.
  Each cover is an SVG shown with `<img>`, which cannot load web fonts, so
  its title text carries a subset of Nunito (OFL) embedded as `@font-face`
  (or is converted to outlines). The hero shows who can bring a game for four or six players. Both How it works links focus this example. Under the hero, every cover drifts past in
  a slow loop (the list rendered twice, moved by half its width); with
  reduced motion the row stands still. The samples further down use eight
  of the games, mixed, so the page doesn't read as the cover set in order.
  A sample shows no controls that do nothing: either it works (the shelf
  filter chips) or it is plain text. A card that floats above the page uses
  `shadow-bv-lift`.
- **State surface:** loading, empty, error, permission, and partial-failure
  messages belong near the affected content and should include the safest
  useful next action.

## Review checklist for new UI

- Does the page tell a member what this surface is and what to do next?
- Is the privacy boundary visible before a user changes shared data?
- Does the light and dark theme keep text, icons, controls, borders, and
  focus states readable?
- Are text labels, keyboard behavior, error recovery, and reduced motion
  covered?
- Can long names, notes, empty values, and translated copy wrap safely?
- Is the treatment reusable, or should it become a shared component/token?
