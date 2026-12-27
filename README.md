# BookOrbit OPDS indexer

A small, dependency-free BookOrbit Plugin API v1 indexer for Atom OPDS ebook catalogs.
It supports configurable title search (including the Flibusta-style query parameters),
and returns candidates through the existing Book Requests workflow. Use only a catalog
and publications you are authorized to access. It does not include mirror addresses,
authentication, anti-bot circumvention or automated bulk downloads.

## Installation

1. In BookOrbit open **Settings → Server → Requests → Sources → Install plugin**, and upload `index.mjs`.
2. Read and review the file in BookOrbit's installation dialog.
3. Add a source of type **OPDS ebook catalog**. Enter the final HTTP(S) base URL of your catalog.
4. For a Flibusta-style OPDS API, leave `/opds/search`, `searchTerm` and the
   Flibusta-style parameters enabled. For another OPDS server, configure the path
   and query parameter appropriate to its search interface; disable Flibusta-style
   parameters if not needed. Enable title + author only if the catalog supports
   that query. Keep automatic downloads disabled while evaluating.
5. Test the connection and use **Book Requests → Find a release** for a book
   found by BookOrbit's metadata providers, then select an authorized edition.
   BookOrbit manages the transfer and library import. No third-party download client is needed
   for plain HTTP acquisitions.

A manual install can also be made by placing the file at
`<APP_DATA_PATH>/plugins/indexers/opds-ebook/index.mjs` (usually under `/data`
in the container) and restarting BookOrbit.

## Scope

- OPDS 1.x Atom XML (not OPDS 2 JSON), title/author, Cyrillic, common XML entities,
  EPUB, raw FB2, MOBI and PDF acquisition links, optional covers, language and size.
- Up to 50 editions over at most three pages; never follows off-origin next or
  acquisition links. No DTD/external entity processing. All requests use BookOrbit's
  host fetch; a redirect is reported rather than silently followed. Use the
  actual catalog origin if a configured URL redirects.
- ZIP-wrapped FB2 (as distinct from EPUB), authentication and OPDS feeds requiring
  a secondary detail request are intentionally not implemented in this first version.
- Existing books in BookOrbit are separate from external search. The initial
  Request a book lookup uses metadata providers, not this indexer.
- BookOrbit plugins run in the server process, with its permissions. Review all
  code before installing and use least privilege. No update URL or signature is
  bundled; updates are manual.

## Tests

`node --test` (Node.js 22+). Tests use synthetic Atom documents and a mocked
BookOrbit host; no external catalog is contacted. Live compatibility and an
end-to-end import on your BookOrbit version still need a rehearsal with an
authorized public-domain title.

References: [BookOrbit Book Requests](https://bookorbit.app/book-requests/),
[Plugin API v1](https://github.com/bookorbit/bookorbit/blob/main/packages/plugin-api/src/index.ts),
[Open library indexer examples](https://github.com/orbit-plugins/bookorbit-open-plugins).
