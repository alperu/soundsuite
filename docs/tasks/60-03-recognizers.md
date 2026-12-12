# Task 60-03 — Recognizers: SSN, TC Kimlik, phones, addresses, case entities

**Parent:** [60-pii-masking.md](60-pii-masking.md) · **Status:** planned · **Size:** M ·
**Needs:** 60-02

All recognizers live in `src/lib/privacy/recognizers/`, one file each, each with its own test
file of synthetic examples: true matches, near misses, and text that must not match.

## 1. US Social Security Number — `ssn.ts`

- Shapes: `AAA-GG-SSSS`, `AAA GG SSSS`, `AAAGGSSSS`.
- Reject: area `000`, `666`, `900–999`; group `00`; serial `0000`. Confirm these rules against
  the SSA randomization notice (ssa.gov) and link the page in the file header.
- The dashed and spaced shapes match anywhere. The bare 9-digit shape matches only within
  40 characters of a context word: `SSN`, `S.S.N.`, `Social Security`, `SS#`, `last four`.
- "Last four" (`xxx-xx-1234`, `SSN ending 1234`) → mask the four digits too.
- Type: `NATIONAL_ID`, subtype `us-ssn`.

Tests must include: a 9-digit invoice number with no context word (no match), a ZIP+4
(`62701-1234`, no match), a phone number (no match), `078-05-1120` (match).

## 2. TC Kimlik No — `tc-kimlik.ts`

- 11 digits, first digit not 0.
- `d10 = ((d1+d3+d5+d7+d9) × 7 − (d2+d4+d6+d8)) mod 10`; `d11 = (d1+…+d10) mod 10`.
  Source: <https://www.tcknvkn.com/nasil-calisir> (opened 2026-12-12).
- Match only when both check digits hold. Context words raise confidence:
  `T.C.`, `TC Kimlik`, `Kimlik No`, `TCKN`, `T.C. No`.
- Type: `NATIONAL_ID`, subtype `tr-tckn`.
- Optional, same file: VKN (10-digit tax number) with its check digit from the same source,
  only next to `VKN`, `Vergi No`, `Vergi Kimlik`.

Tests: `10000000146` (valid), `12345678901` (fails check), an 11-digit number starting with 0
(no match), a valid number inside a longer digit run (no match).

## 3. Phones — `phone-us.ts`, `phone-tr.ts`

First run the built-in `phoneRecognizer` on the test set and record what it misses. Add only
what is missing.

- US: `(555) 555-0100`, `555-555-0100`, `555.555.0100`, `+1 555 555 0100`, with `ext. 12`.
  Area and exchange do not start with 0 or 1.
- TR: `+90 5xx xxx xx xx`, `0 5xx xxx xx xx`, `05xxxxxxxxx`, landlines `+90 312 xxx xx xx`,
  `(0312) xxx xx xx`.
- Must not match: dates (`2026-01-05`), cause numbers, page ranges, money.

## 4. Addresses — `address-us.ts`, `address-tr.ts`

Regex finds the shape; NER `LOCATION` alone is not enough (it also finds counties and courts,
which we keep).

- US: house number + street name + suffix (`St`, `Street`, `Ave`, `Rd`, `Blvd`, `Dr`, `Ln`,
  `Ct`, `Way`, `Hwy`, …) + optional unit (`Apt`, `Suite`, `#`) + optional
  `City, ST 00000(-0000)`. Also `P.O. Box 123`. A multi-line block is one `ADDRESS`.
- TR: `Mah.`/`Mahallesi`, `Cad.`/`Caddesi`, `Sok.`/`Sokak`, `Bulvarı`, `No:`, `Kat:`,
  `D:`/`Daire`, `Apt.`, 5-digit postal code, `İlçe/İl` (for example `Çankaya/Ankara`).
  Turkish letters (`ç ğ ı İ ö ş ü`) and upper case (`ÇANKAYA`) must work: use Unicode-aware
  regex (`/u`) and `toLocaleUpperCase('tr')` when normalising.
- Keep: a city, county or state alone; a court's address in a caption when the court is on
  the allow list (decide in tests).

## 5. Date of birth — `dob.ts`

A date within 30 characters of `DOB`, `D.O.B.`, `date of birth`, `born`, `doğum tarihi`,
`d.t.` is masked as `DATE_OF_BIRTH`. Other dates are kept.

## 6. Case entities from the database — `case-entities.ts`

- Input: the scope's case IDs. Query (Kysely or Prisma, active profile):
  - `Case.name`, `Case.caseNumber`;
  - `Person.displayName`, `Person.email`, `Person.barNumber` for persons with a `PersonRole`
    whose `scopeKind/scopeId` is one of the cases or their motions.
- Build exact-match patterns for each value:
  - case-insensitive, and the ALL-CAPS form;
  - persons: full name, "Last, First", surname alone when the surname is 4+ letters and not
    a common word list hit;
  - cause numbers: with and without spaces, dashes, and the "No." / "Cause No." prefix.
- Longest match wins, so "Jane Q. Roe" beats "Roe".
- Judges (`Person.tags.judge`) follow `privacy.judges`.
- Cache per scope for 60 s; bust on Person/Case writes.

## 7. Protected spans — `protected-spans.ts`

Spans that must never be masked, found first and masked out of the detector's view:

- our citation markers and document/chunk IDs (read the exact formats from
  `src/lib/search/deep-search.ts` and the MCP evidence formatter);
- case-law citations (`<Name> v. <Name>, <vol> <reporter> <page>`), statute cites
  (`§`, `<State> … Code`), court names on the allow list;
- `privacy.allowList` entries.

## Done when

Each recognizer has 15+ synthetic tests including negatives. A combined fixture of 2 pages of
synthetic legal text (US and Turkish) masks every planted value and keeps every planted
citation, court and statute.
