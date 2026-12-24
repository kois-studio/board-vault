# Core user flows

The primary product loop is:

1. create or join an invite-only group;
2. add private games and shared group context;
3. select participants and receive explainable recommendations;
4. plan or record a session;
5. preserve the session and play history for later decisions.

Every flow should define loading, empty, error, retry, permission, refresh, and
mobile states. Invitation and participant-claim flows must distinguish a real
account from a group-scoped placeholder and must not expose another account's
private collection.

Answering a game night should never need a detour: wherever a night is
listed for someone it invites (Home, Upcoming), `<app-session-answer>` shows
their answer and lets them change it while the night is scheduled or live.
The session list (`GET /play/users/:userId/meets`) carries the caller's own
`myRsvpStatus` for that. It holds every open night, the last 30 days, and each
group's last completed night; older nights are read from History a page at a
time ([API](api.md#history)). When you record a night older than that, the
session wizard asks the server for the group's nights around that day, so it
still warns about one already recorded.

People hear about a game night in their inbox: when it is planned (everyone
invited), started or finished (everyone who did not decline), or cancelled
(everyone invited). Members hear when someone joins their group, and when
someone changes a game or preference they entered for a group person. The
person who acted is never notified. Each notification links to the night or
group.

Settings → **Privacy** has one switch, "Help improve Board Vault", on by
default: usage statistics of our own ([ADR-0021](adr/0021-own-usage-analytics.md)).
While the choice is unanswered, a compact notice sits in normal flow above
the signed-in content. It never overlays the RSVP or setup controls. It explains
pseudonymous counts, links to Privacy and offers the switch and "Got it".
Either action answers it for good. Turning it off gets "No problem, thanks for playing
anyway!".
While signed in, each page shown is counted with the page before it, and
actions (adding a game, rating, planning or finishing a night, …) with the
screen they came from. Nothing is stored in the browser. Turning it off stops
counting at once and deletes the account's recent events. Admins read the
results in Administration → **Usage**: people and events per day, pages and
ways in, actions and where they come from, funnels, and monthly totals.
Getting started counts a game and a group in either order before the first
subsequent planned or recorded night. Group-first and shelf-first cohorts,
the historical ordered funnel, invitations and direct recordings are separate.
These count people within the 30-day window, not nights or group retention.

The group page opens with the next game night, allowing the date and time to wrap (a calendar tile,
its date and time, and Open; or "No game night planned · Plan one") and the
group pulse as one band: people, games, nights, approximate worth and the
faces of who brings what. There is no group switcher: Home lists the groups.
Recent sessions use the same card as History: a calendar tile, the date
without the time (recorded nights default to noon), and faces for who came
and who played each game, winners marked with an award. Standings name the
wins in their line; "On the shelf, never played" lists covers with the group
members' average rating, best rated first and unrated last. Each person's
card has their face and a tag only for the exceptions (No account yet, Left
the group, Archived); a quiet pencil **Edit** opens their games and
preferences, and a member's game that someone else added (not on their own
shelf) is outlined. Rows of faces are `<app-people-faces>` (#390).

Every group page ends with **What changed**, the group history
([ADR-0020](adr/0020-group-history.md)): who planned, started or cancelled a
night, changed its invitations, shortlist, bringers, games played or results,
answered it, added or changed a group person and their games, joined, left or
was removed. Newest first, ten at a time with "Show older changes", each with
the face of who did it and a link to its night when it has one; lines about a
night name its date ("recorded the game night of 28 Nov"). Entries can't be edited: a mistake is
fixed by changing it back, and both changes stay. People show under their
current name, "Name (left)" or "Deleted account". Any member can edit a group
person's games and preferences; creating, renaming and archiving people stays
with the owner. A member with an account whose games or preferences someone
else changes is told ("Ana says you have Catan").

The What to play filters can be collapsed without resetting selections.
The time limit is a ceiling. A 45-minute game and a 90-minute game get the
same duration score under a two-hour limit. “Prefer games closer to the time
limit” turns the proximity bonus back on. No limit clears this preference.
With a time limit, suggestions with unknown duration follow known matches
and are excluded from the count of games that fit. The next longer preset is
offered on an empty result. Why this pick? opens the score and reasons.

A scheduled night is where the group decides what to play. Its games on
offer are the games of the people coming: invited and not declined.
Suggestions state confirmed and pending counts. Declining takes your games off the night; they stay listed as "nobody coming
owns it". The night shows the four best suggestions for the people coming,
which refresh as answers and invites change. Anyone coming can add one to the
shortlist (it starts with their vote) and vote for shortlisted games; the
shortlist puts the most wanted first. What to play offers "Add to <next
night>" for the group's next planned night you are coming to.

Each shortlisted game says who brings it. Someone coming who owns it taps
"I'll bring it"; the organizer can name a person without an account who owns
it. A game nobody coming owns is flagged, and one with owners but no bringer
says so. Declining a night clears what you were bringing. Home shows "You're
bringing: …" on each night.

A completed night that had no shortlist (one recorded afterwards) shows no
Shortlist section and no Shortlisted count, and counts who attended rather
than who was invited. Right after recording a night, "Saved to the group's
history" opens the page, with links to record who won and to rate what you
played.

On a finished night, a played game nobody in the group has (on a member's
shelf, or recorded for a group person) asks "Nobody here has this. Is it
yours?" under it (#382). Only the people who were there see it: the players
of ADR-0019. "It's mine" puts it on your shelf, asking which language your copy
is in when it has several; "Not ours" (a café's game, a borrowed one) stops the question for
that game on that night, for everyone, with Undo. Once someone in the group
owns the game, the question goes for everyone. Planned and live nights never
ask, and neither does Home.

The group owner invites from one field on Manage group, by username only
(#277): the invitation reaches the person's inbox in the app. An email
address is refused with a note to use their username; Board Vault never
handles anyone else's email. The invitation can name a person without an
account; once in the group, that person is shown first as "Is this you?".
Each such person on the group page has an "Invite" link that opens Manage
group with them chosen (`?person=<id>`).

Someone who joins a group with people without an account, and isn't one of
its people yet, picks who they are (#278, ADR-0027). Accepting the invitation
opens "Who are you in this group?": those people with their games and game
nights, the suggested one first, each with "This is me", and "I'm new here".
"This is me" opens the review page, where they keep or drop each game and
preference before taking the person over. The group page offers the same
choice until they make it. For 30 days anyone in the group can undo a wrong
pick from that member's page ("Undo takeover…", linked from the history
entry): the person gets their name, games and earlier nights back, and the
member stays as a new person with the nights since.

History, unfiltered, lists the nights you came to or played in. Filtered to
one group it is that group's history: every completed night, and the ones you
neither came to nor played in say "You weren’t there", so a night you recorded
for others or missed can still be found and corrected (#373). Its totals count
the same nights; `/you`, a game's plays and standings stay with the nights you
were at.
A Game filter (`?gameId=`), next to the group one, keeps only the nights
that played that game; it lists the games you played, and the group page's
library links each game's "N played" to History filtered by the group and
that game (#392).

The group page's library shows each game as a compact card, three across on
wide screens: cover, title, rating, length and players, the ratings and
times played, and the faces of who owns it (their names on hover and for
screen readers). When it was last played is in History, not on the card.

History keeps everyone who played. Someone who left the group shows as
"Name (left)" with a muted avatar; a deleted account shows as "Deleted
account" with a grey avatar (ADR-0018). Neither changes a session's counts.

## Home

Record a session (primary when no night is pending) and Plan a game night remain visible on desktop
and phones, whether or not history exists. Upcoming/live nights retain RSVP,
shortlists and bringers, without a repeated planning empty-state prompt.
Pending invitations remain prominent. Accounts without a group retain the
first-group setup path. An empty shelf also offers a direct route to Browse.
Owners can add friends by name from a small group’s Home card or Manage group.
The People link focuses the name field, while username invitations stay in
Manage group. Owners can copy onboarding instructions and members can copy
their username from Your page. Neither action sends a message.

Each group shows its full card: identity, people, the invite nudge, and What
to play, Library and History. Several groups stack one card per group, each
with a chip under its name for the night under way, the next one or the last
one played; one group has no chip, since the next night above already says
it. The header's Record and Plan are the only recording entries on Home.
Every group-specific recording entry elsewhere keeps its group selected.

With several groups, each card has a small pin in its corner. On a pointer
device it appears on hover or keyboard focus; on touch it stays faintly
visible. Pinned groups lead in the order they were pinned, then live, next
and past nights as before, with stable name/id ties. There is no sort
control. Pins belong to the account, follow it across devices and never
change other people's Home. Failing to load preferences leaves the groups
usable.

Under each Recently played night, Home offers a compact rating line for up to
two games the account played that night and has not rated, each dismissible.
Existing ratings are reused. Membership and collection maintenance stay
within their contexts. Fully customizable Home is deferred to discovery
issue #164.

## Your page

`/you` is the signed-in person's own page across all their groups, opened
from their name in the account menu and, on desktop, from the card under
Recently played on Home. Only they see it, so it has no privacy settings;
there is no public profile (ADR-0001 keeps the group the product centre).
It shows nights, games played and wins summed from each group's standings,
so they match the group pages; games owned, with what they entered as paid;
one line per group linking to their page there, which is how that group sees
them; the games they played most on finished nights; and their highest
ratings.

## Record or correct a session

Recording has three steps: who and when, games and their players, note and
review. Today/Yesterday supplement the date picker; the selected full date
appears in the final summary. Same-day sessions in the selected group are
suggested without preventing a separate gathering.

Who came? is everyone who came at any point of the night, which the form says
under it; who played each game is the next step (#374). The form also offers
starting the night live for nights where people come and go. When the
signed-in person is not among who came, the last step says the night won't be
in their own history, only in the group's, and that they can go back and add
themselves. Saving still works: recording a night for others is allowed.

Attendees' games are the initial offer. One search box filters them and, from
two letters, lists matching catalogue games under Other games, which can be
added without first recording ownership. Every selected game starts with all
attendees as players, individually removable. Played it again adds a separate
play with its own players. Winners and scores are recorded afterwards on the
session page, per play.

The night keeps the order its games were played in (#379). In the form, games
go in the order they are ticked; with two or more, Order played lists them
after the game lists (so ticking never moves the list under your finger) with
a number and buttons to move each one earlier or later, and the review step
lists the plays in that order. A game unticked and ticked again goes last. A
game played again stays under its game, which takes the place of its first
play. On a night going on now, a game marked played goes last, and Played
tonight says so and points to Edit games and players to change the order.
The night page and History list the games in that order, without numbers,
and correcting the night loads them in it. Nights recorded before keep
the order they were shown in. A save is one
transaction. Failed saves retain choices. Completed recordings open the saved
session with a one-time "Saved" confirmation linking to the personal ratings,
and, that once only, an optional ownership entry naming My Games or a
particular person without an account. The ratings section lists every game
the account played there, with its current stars.

An organizer, group owner or invited non-declined player can open Correct
session on a completed night, or Edit games and players while active. The
same form loads the recording, preserves separate plays/results and the
session's group/status, and writes a new group-history entry. A game taken out
of a correction is removed, unless it was shortlisted, voted on or brought,
in which case it stays as not played. On a completed night, people taken out
stay on record as absent. Former people
already in the recording can stay. While active, everyone invited starts as
there except whoever declined, who is included only once marked as there or as
a player; left out, they keep their invitation and their answer. Saying "Can't make it"
on a night going on undoes being marked as there, unless they played. Marking a
game played offers the same people as its players. Changing active
invitations is restricted to the organizer; any player can record that
someone who declined came after all. Another edit, results save, or lifecycle change invalidates
a stale form: saving answers 409 and asks to reload, without overwriting it.
Any group member can save results separately for each play. On a completed
night, open Record results and choose individual wins and scores, a team
win or loss, or No score kept. Saving a shared outcome replaces individual
results for that play. It still counts as a play for each player. Only
individual wins affect the ranking. A blank form clears the result, so the
night can prompt again. The quick editor during live play still records
individual scores for a single play.

Start the night live, offered on the Record flow's first step, uses the who
step and creates an active night using the current server time, without requiring games or an earlier planned session.
If the group already has a night under way, the flow links to it instead of
starting a second one. People and games can then be added as the afternoon
unfolds. Planning retains
its existing ownership and shortlist rules.

## Ownership

My Games links to catalogue browsing. Adding a game to My Games (from Browse,
the game page, the wishlist, or a night's ownership follow-up) asks "Which
language is your copy in?" when the game has several editions, preselecting
the one in the page's language, else the original; one edition asks nothing,
and "I’m not sure" leaves it unsaid. Each language is named as the box says it
("Español", "Deutsch"), with the title the copy will show (ADR-0025, #412).

The game page shows the game's titles in its other languages under the
heading as one row of "Also known as" chips (`Ciudadelas · ES`), each with its
`lang` and the language's full name for screen readers and on hover; a game
known by one title has no row. If you own a game that has several editions,
"Your copy is in:" offers its languages as toggle chips, with yours chosen
and none chosen while it is unsaid. One tap saves it; tapping the chosen one
again clears it. The toast offers Undo, and a failed save is said under the
chips. The chips stay focusable but locked while it saves. The interface says
"language", never "edition", which is Administration's word. A person without an account has Add a
game for [name] on their group page; it searches the catalogue and explicitly
names the owner before saving. This is a group-scoped ownership statement,
visible and editable by the group's members, never another account's private
collection. Session ownership follow-up is optional and independent of the
already-saved play history.

A game missing from the catalogue is proposed on one page, opened from
Browse's empty search ("Propose this game", the search as the title) or from
My submissions; its back link and Cancel return to where it came from (#345).
While the title is typed, up to three catalogue games that match it show
under it as "Already in Board Vault?", each linking to its page; Submit stays
available. A title the catalogue already has exactly is refused next to the
field, with a link to that game. The form asks only what the
proposer knows: the title as on the box, optional notes that help find the
exact game, and whether it goes to their shelf, their wishlist, or neither.
The title follows the rules for names (#350): no lines, block characters or
invisible characters. The title's language is the page's. Editions, artwork,
players, length, and tags are the admin's at review (#325). The page then
says what happens next instead of a toast, and My submissions counts the new
proposal at once (#326).

A game proposed for the shelf or the wishlist is there at once (#385,
ADR-0031): My Games or the Wishlist shows it under "Waiting for review",
newest first, with its title, the placeholder cover (an image is never shown
before review) and a "Waiting for review" chip; each card opens My
submissions. It is the proposal itself, so only the proposer sees it: it is
not in the catalogue, Browse, search or any group, it doesn't count among
your games, and it has no "I bought it". With nothing else on the list it
replaces the empty state. Review decides what becomes of it, and the
notification says so:

- **Approved:** the new game takes its place on the shelf or wishlist.
- **Duplicate:** the existing game takes its place ("It's on your shelf
  now."). A game on the shelf leaves the wishlist; a game already owned is
  not wished for as well, and the notification then names no place.
- **Rejected:** it leaves, and the notification gives the reason and says it
  is no longer on the shelf or wishlist.

When the inbox brings a review, your proposals, shelf and wishlist are read
again together, so the entry and the game never show at once. An account has
at most 20 proposals waiting for review; the 21st is refused above Submit,
with a link to My submissions, until one is reviewed (besides the 30
proposals an hour any account may send).

## Help and feedback

`/help` is open to everyone, signed in or not (#377). It offers two emails to
`contact@kois.app`, each with its own fixed English subject so the inbox can
sort them ([handle-contact-email.md](how-to/handle-contact-email.md)):
**Report a problem** fills in two questions and the page the person came
from (a route template), the build, the language and the browser family,
which they see and can delete before sending; **Ask a question or share an
idea** opens a blank email. The address is shown with Copy address, for
people without a mail app. Privacy requests point to `/privacy`, whose links
use their own subject; developers to GitHub issues.

It is reached from the avatar menu's **Help and feedback** (next to
Settings), both footers, the landing page's last question, and "Tell us" on
the 404 page and on the can't-reach notice.

## Browser coverage

Browser coverage should use disposable local databases and synthetic provider
identities. It must not depend on production data, personal accounts, or
committed browser storage state.
