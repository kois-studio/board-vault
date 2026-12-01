# Handle the contact email

People reach Board Vault at `contact@kois.app` (set in
`frontend/src/app/core/contact.ts`), mostly from the Help page (`/help`,
#377). The inbox is shared by every Kois app, so each Board Vault email starts
with a fixed English subject. Filter on it:

| Subject | Sent from | What it is |
| --- | --- | --- |
| `Board Vault · problem` | Help → Report a problem | A bug report. The body ends with the page (a route template, no ids), build (short commit), language and browser family, unless the person deleted them. |
| `Board Vault · question` | Help → Ask a question or share an idea | A question or an idea. |
| `Board Vault · privacy` | Any link on `/privacy` | A data-protection request. `/privacy` promises an answer within a month. |

An email with another subject was written by hand: sort it into one of the
three, or into the fourth kind below, a game image request (from **Help →
Game images**, `/help#game-images`).

Never paste an email, its address, or the person's name into GitHub, a commit,
or a doc. The repository is public. Emails stay in the mailbox (see "Your
emails to us" on `/privacy`).

## A problem

1. Look for the same problem in Administration → Problems
   ([ADR-0028](../adr/0028-problem-reports-of-our-own.md)), on that page and
   build. The automatic report has the stack, and its `requestId` finds the
   API's log lines while Vercel keeps them (about an hour).
2. If you can reproduce it, or the report says enough, open a *Bug report*
   issue in your own words: what happens, where, the build, the browser
   family. Leave out who reported it and anything about their data.
3. Reply: thank them, say whether it is fixed or being looked at. When the
   fix ships, a short "fixed, thanks" is worth sending.

## A question or an idea

Answer it. When an idea is worth doing, or a question shows that something is
unclear, open a *Work item* issue in your own words, without the person.

## A privacy request

Rights requests (access, correction, deletion, objection) get an answer
within a month; a complex one can take two more months if you say why within
the first month. Note the date it arrived.

1. Make sure the request comes from the person: the sender's address should
   be the account's email (look it up in the production Clerk instance).
   Otherwise ask them to write from that address, or to sign in and use the
   app.
2. Do it by hand. There is no export button.
   - **A copy of their data:** read it from production with a read-only token
     (`turso db tokens create board-vault --read-only --expiration 1d`): the
     account, their shelf, wishlist, ratings, groups, nights and group
     persons, plus what `/privacy` lists. Send it as a file, and delete your
     local copy afterwards.
   - **A correction:** most fields can be changed by the person in Settings.
     Point them there, or make the change with the one-off data change steps
     in [add-migration.md](add-migration.md).
   - **Deletion:** Settings → Account → Delete account does it
     ([ADR-0018](../adr/0018-account-deletion-and-leaving-groups.md)). Never
     delete `Account` rows by hand. A person without an account is the group
     owner's to edit or archive; ask the owner first.
3. Reply with what was done.

## A game image request

A publisher, artist or other rights holder asks to change or remove a game's
box art (ADR-0015, #386). `/help#game-images` promises removal **within two
working days, no questions asked**.

1. Find the game in **Administration → Games** by the name in the email.
2. Remove its artwork: open the game, empty **Artwork address**, and save.
   That clears `Game.imageUrl` and deletes its `GameArtwork` row, and the
   game shows its title tile from then on (#387). If they sent a replacement
   they prefer, upload that instead. The old `/artwork/<id>-<hash>.webp`
   address can stay in the CDN cache for up to a year (ADR-0015), but nothing
   in the app links to it any more. If they point at that address itself,
   purge the CDN cache of the `board-vault-back` project in Vercel.
3. Note it in the contact log with the game, the date, and what was done.
   Don't record the sender's name or address, and never put any of it in
   GitHub. If the request covers a whole publisher's catalogue, list the
   games instead.
4. Don't source that game's artwork again. Add it to the exclusions of the
   artwork sourcing brief (#388).
5. Reply with what was done.

