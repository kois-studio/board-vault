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
| `Board Vault · game image` | Help → Game images (`/help#game-images`, also linked from the public footer) | A rights holder asking to change or remove a game's box art. `/help` promises it is removed within two working days. |

An email with another subject was written by hand: sort it into one of the
four. A publisher may write without the subject, so read hand-written
emails for a game name and the words image, artwork, box art or copyright.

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

## A game image

Box art is the publisher's work, and Board Vault keeps a copy of it
([ADR-0015](../adr/0015-own-game-artwork.md)). `/help` promises a rights
holder that an image they object to is removed **within two working days, no
questions asked** (#386). Don't ask for proof of the rights, and don't argue
the case: remove first.

1. Note the date it arrived. Both the removal and the reply are due within two
   working days.
2. Find the game in Administration → Games, by the name they gave. If the
   email names no game you can find, ask which one at once: the two days run
   from their answer.
3. Remove the artwork. Open the game, empty **Artwork address**, and press
   **Save changes**. This deletes the stored copy (`GameArtwork`) and empties
   `Game.imageUrl` together, so the game shows its placeholder cover and the
   image's address answers `404`. Search Administration → Games for the title
   again: if the same game is in the catalogue twice (an approved proposal
   always makes a new game), remove the image from each. If you keep an
   artwork manifest for `backend/scripts/import-artwork.mjs`, delete the
   game's entry (by game id and by Wikidata id): the script fills games
   without artwork from it, and would put the image back.
4. Remove the copy Vercel's CDN keeps. Each image is cached for a year under
   the tags `artwork` and `artwork-<gameId>`; the game id is in the
   Administration address (`/admin/games/<gameId>`) and in the image's
   address (`/artwork/<gameId>-<hash>.webp`):

   ```powershell
   vercel cache dangerously-delete --tag artwork-<gameId> --project board-vault-back --yes
   ```

   `dangerously-delete` drops the copy at once. `invalidate` would serve it
   once more while fetching the new answer, so don't use it here. Open the old
   image address afterwards: it must answer `404`. If it still shows the
   image (a copy cached before the tags existed), purge the API's whole CDN
   cache with `vercel cache purge --type cdn --project board-vault-back --yes`:
   the next requests are slower until the cache fills again, nothing else.
   Without the CLI, the dashboard does the same: the `board-vault-back`
   project → **CDN** → **Caches** → **Purge cache**, choose **Delete** and
   **Cache Tag**, and enter `artwork-<gameId>` (or `*` for everything).
   Browsers that already showed the image may keep their own copy; that
   cannot be reached from here.
5. If they asked for a change rather than a removal, set the image they send
   or point to (an address or an upload in the same form), never another copy
   of the one they objected to.
6. Record it in the contact log: the mailbox thread is the log, so the email
   and who sent it never leave it. Label the thread `Board Vault · takedown`
   (a Proton label; it is the only record), and reply to yourself in it with
   the game's title and id, and the date it was removed. Before giving a game artwork later (Administration, or
   approving a proposal with an image), search that label for the game, and
   don't put back an image someone asked to remove.
7. Reply: the image is removed, and when.
