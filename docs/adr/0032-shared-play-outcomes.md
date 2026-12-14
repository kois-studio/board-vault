# ADR 0032 — Shared play outcomes

- **Status** Accepted
- **Date** 2026-12-14

## Context

An empty set of individual results cannot tell a cooperative loss from an
unscored game or a result the group still wants to enter. Assigning every
player a win would distort individual standings.

## Decision

Store an optional `outcome` in the existing `MeetPlay.details` JSON for each
play. A team win, team loss or deliberately unscored game replaces individual
results on that play. Existing plays retain their meaning. The server never
infers an outcome from scores, lack of scores or a catalogue tag.

## Consequences

Participation counts stay intact. Shared outcomes create no personal wins
and no rows in the legacy individual results projection. Corrections preserve
outcomes per play. Use the revision-checked recording or play endpoint when
a legacy edit would discard a shared outcome. No schema migration is required.
