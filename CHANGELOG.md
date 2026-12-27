# Changelog

All notable changes to Cleep are documented here. This project adheres to
[Semantic Versioning](https://semver.org/).

## Unreleased

### Added

- Cleep can be deployed on Cloudflare's free plan (Workers, D1, Durable Objects; R2 optional) as
  well as Docker, without a payment method on the account. See [docs/cloudflare.md](docs/cloudflare.md).
- `ATTACHMENT_MAX_MB` lowers the upload cap (25 MB on Cloudflare without R2).
- `PASSWORD_HASH=pbkdf2` hashes passwords and derives note-lock keys with PBKDF2-SHA256
  (the Cloudflare default). Stored hashes record their scheme, and logins re-hash to the
  configured one.

### Changed

- Export and Google Keep import now run in the browser: it builds or reads the `.zip` and talks
  to two small JSON endpoints (`GET /api/export/data`, `POST /api/import/notes`), so large
  libraries no longer have to fit in one server request.
- Attachment uploads send the file as the raw request body (with `X-Filename`) instead of
  multipart form data, and are streamed straight to storage. Downloads support HTTP range
  requests, so videos and recordings can seek.
- Label filters, paging and bulk deletes run in SQL without long parameter lists, and new
  indexes speed up per-user queries (migration 0011).
- The support links in the top bar and Settings point to GitHub Sponsors instead of Vipps.

### Removed

- The `archiver`, `unzipper` and `multer` dependencies.

## v0.4.4 — 2026-10-02

### Security

- Link previews could be pointed at internal addresses through IPv6 spellings
  the SSRF guard didn't recognise (`[::ffff:7f00:1]`, NAT64 `64:ff9b::/96`,
  `::127.0.0.1`) and a few unfiltered IPv4 ranges (`198.18.0.0/15`, multicast,
  reserved). The guard now matches on parsed address ranges, so alternate
  spellings can't slip past it.
- The SVG attachment block compared the MIME type as an exact string, so
  `IMAGE/SVG+XML` or `image/svg+xml;charset=utf-8` in a Google Keep import
  was accepted. MIME types are now normalised before the check, and stored
  normalised.
- Attachment uploads now go through the upload rate limiter (it was only
  applied to export/import).
- Updated dependencies to clear advisories in `multer` (several DoS issues,
  including an upload size-limit bypass), `qs`/`express`/`body-parser`, and
  `brace-expansion`.

## v0.4.3 — 2026-09-19

### Fixed

- The numbered-list icon's "2" no longer reads as a stray zigzag — redrawn as
  a proper seven-segment-style "2" (still straight lines, for crispness at
  icon size).

## v0.4.2 — 2026-09-19

### Fixed

- The numbered-list button on the formatting toolbar looked blurry — its "2"
  glyph was drawn with tiny Bezier curves that anti-aliased heavily at icon
  size. Replaced it with straight line segments to match the rest of the
  toolbar's icons.

## v0.4.1 — 2026-09-18

### Fixed

- Adding a checklist section under a short paragraph left a large empty gap
  between them — every text section reserved a 200px floor meant for a note's
  only section, not each one individually.
- The "add text" / "add checklist" buttons moved from their own row under the
  note into the formatting toolbar, alongside bold/italic/lists — one toolbar
  action instead of a separate type picker before you have anything to put in
  it.

## v0.4.0 — 2026-09-18

### Added

- **Mixed notes.** A note is no longer locked into being either plain text or a
  checklist for its whole life — add text and checklist sections side by side in
  the same note, and remove either one independently.
- **Find in note.** `Cmd/Ctrl+F` (or the new search icon) while a note is open
  searches its own text and checklist items, with a match count and next/previous
  navigation.
- **Lock a note with its own password.** Any note can be password-protected
  independently of your account login. A locked note's content and attachments
  are encrypted at rest — the server never stores the password or the derived
  key, so there is no reset: losing a note's password permanently loses its
  content.

### Changed

- Whole-library search now matches a note's rendered text instead of its raw
  HTML, fixing a miss where a search term only matched because it happened to
  appear inside a formatting tag.

### Notes for self-hosters

- New Postgres columns (`notes.blocks` and friends) are added automatically by
  the usual migration step. Existing notes keep working immediately — their
  content is derived on the fly from the old columns until you optionally run
  `npm run db:backfill-blocks` once to populate the new column directly.

## v0.3.2 — 2026-09-09

### Fixed

- The GIF button on the formatting toolbar drew its letters as scrambled,
  overlapping strokes. It's now a clean "GIF" label in a rounded frame.

## v0.3.1 — 2026-09-09

### Fixed

- The heading button on the formatting toolbar showed a cramped, malformed glyph
  with a stray vertical stroke. It's now a clean "H".

## v0.3.0 — 2026-09-09

### Added

- **Turn a note into a checklist (or back) from the open note.** The list-vs-text
  choice is no longer fixed at creation — the open note has a "Show checkboxes" /
  "Hide checkboxes" toggle, like Google Keep. Conversion is line-based and
  lossless: every non-empty line becomes an item, hiding the checkboxes joins the
  items back into text one per line, and ticked items keep their text.

## v0.2.0 — 2026-09-08

First tagged release. Earlier `:latest` images already shipped the core feature
set — notes, checklists, photo/video/audio attachments, labels and collections,
search, multi-user accounts, Google Keep import/export, and PWA install.
Highlights since then:

### Added

- **Checklists: bring back a completed item instead of duplicating it.** Start
  typing an item that matches something you've already ticked off — e.g. `toma`
  in a grocery list — and Cleep offers to un-check "tomatoes 🍅 8x" and slide it
  back into place rather than adding a second copy. Keyboard: up/down to choose,
  Enter to accept, Esc to dismiss.
- **Link preview cards.** Every URL in a note gets a card in the grid and the
  open note — the OpenGraph image, the page's most prominent image when there's
  no OG tag, then the favicon, then a plain domain tile. Images and favicons are
  fetched and re-served by Cleep, so cards render behind a strict
  `img-src 'self'` CSP and off-site hosts never see the reader's IP.
- **Checked checklist items float to the bottom** with an animated reorder, and
  return to their original slot when un-checked.
- `dev:demo` script and remote-backend dev support, for working on the frontend
  against a live server.

### Changed

- Note-card action buttons reveal on hover, matching Google Keep, instead of
  always showing.

### Fixed

- Notes not opening under React StrictMode.
- Link-preview fetch edge cases: gzip/brotli/deflate decompression, a
  browser-shaped User-Agent, connecting directly by IP, and tolerating odd DNS
  resolvers.

## v0.1.0

Initial public build (untagged).
