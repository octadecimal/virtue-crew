# Upcoming meetups in roundup cards

**Status:** complete

Planned and approved on Dec 18, 2026, and delivered in one pull request
before the repository adopted plans. Recorded here as the first plan.

[Planning index](../plans.md)

**Goal** Members reading today's Crew Chat daily roundup see the next few
days of meetups and quick invites, not only what happens today.

## Why

Daily roundup cards listed only today's plans, so a quiet day showed an empty
card even when meetups were coming up in the next few days.

## Decisions

1. Upcoming entries are captured into the roundup snapshot when the roundup
   is posted, and read back with the same filters as today's entries:
   proposal visibility, active organizer, cancellation, blocked members, and
   expired quick-invite redaction (user, Dec 18, 2026).
2. The window is the next three Pacific calendar days, from tomorrow at
   midnight to day four at midnight, capped at three entries after the
   viewer's filters. Overflow from today never spills into it (user, Dec 18,
   2026).
3. The section appears only on today's card, right after "Happening today",
   as compact rows with day, type tag, title, and time and location, never
   the organizer. It is omitted when empty or on past cards (user, Dec 18,
   2026).

## Slices

### Slice 1: Upcoming meetups section

- **Status:** merged in #252
- **Merge:** after testing

Today's roundup card shows an "Upcoming meetups" section with up to three
confirmed meetups, proposed meetups, and active quick invites from the next
three Pacific days. Snapshots store them under `upcoming`, and migration
`ChatRoundupUpcoming1760000000050` adds delete triggers that scrub removed
meetups and quick invites from it.

Rules:

- Roundup snapshots hold `timed`, `upcoming`, and `idea`. Snapshots without
  `upcoming`, and legacy rows without a snapshot, read with the section
  omitted.
- Any new read-time filter on `timed` entries applies to `upcoming` too
  (Decision 1).
- Deleting a meetup or quick invite must remove it from every snapshot list,
  through triggers like `ChatRoundupSnapshots1760000000048` and
  `ChatRoundupUpcoming1760000000050`.
- "Times in Pacific" sits on the first list heading that has entries, and
  "Happening today" reads "Nothing planned for today." when only upcoming
  entries exist.
