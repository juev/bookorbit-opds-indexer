// BookOrbit Plugin API v1. Dependency-free OPDS 1.x indexer.
// Use only with a catalog and books you are authorized to access.
// Network I/O is exclusively through the host's checked fetch interface.
const ATOM = 'http://www.w3.org/2005/Atom';
const ACQ = 'http://opds-spec.org/acquisition';
const FORMATS = new Map([
  ['application/epub+zip', 'epub'],
  ['application/x-fictionbook+xml', 'fb2'],
  ['application/x-mobipocket-ebook', 'mobi'],
  ['application/pdf', 'pdf'],
]);
const MAX_XML_CHARS = 2_000_000;
const MAX_PAGES = 3;
const MAX_RESULTS = 50;

function decode(s) {
  return s.replace(/&(?:#x([0-9a-f]+)|#([0-9]+)|([a-z]+));/gi, (whole, hex, dec, name) => {
    if (hex || dec) {
      const n = hex ? parseInt(hex, 16) : Number(dec);
      return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff)
        ? String.fromCodePoint(n) : '\uFFFD';
    }
    const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
    return Object.hasOwn(entities, name) ? entities[name] : whole;
  });
}

// Small non-validating XML reader for Atom. No DTD, external entities or network.
function parseAtom(xml) {
  if (typeof xml !== 'string' || xml.length > MAX_XML_CHARS) throw new Error('OPDS response too large');
  const root = { children: [], ns: Object.create(null) };
  const stack = [root];
  const tokens = /<!--[^]*?-->|<\!\[CDATA\[[^]*?\]\]>|<\?[^]*?\?>|<(?:[^<>"']|"[^"]*"|'[^']*')+>|[^<]+/gy;
  let pos = 0, count = 0;
  while (pos < xml.length) {
    tokens.lastIndex = pos;
    const token = tokens.exec(xml);
    if (!token) throw new Error('Malformed OPDS XML');
    pos = tokens.lastIndex;
    const s = token[0], parent = stack.at(-1);
    if (s.startsWith('<!--') || s.startsWith('<?')) continue;
    if (s.startsWith('<![CDATA[')) {
      if (parent === root) throw new Error('Malformed OPDS XML');
      parent.children.push(s.slice(9, -3)); continue;
    }
    if (s.startsWith('<!')) throw new Error('Unsupported XML declaration');
    if (!s.startsWith('<')) {
      if (parent === root && s.trim()) throw new Error('Malformed OPDS XML');
      parent.children.push(decode(s)); continue;
    }
    if (s.startsWith('</')) {
      if (stack.length === 1 || s.slice(2, -1).trim() !== parent.qname) throw new Error('Malformed OPDS XML');
      stack.pop(); continue;
    }
    const match = /^<([\w:.-]+)([\s\S]*?)(\/?)>$/.exec(s);
    if (!match) throw new Error('Malformed OPDS XML');
    if (++count > 30000 || stack.length > 64) throw new Error('OPDS XML too complex');
    const [, qname, attrText, closed] = match;
    const attrs = Object.create(null);
    const ns = Object.assign(Object.create(null), parent.ns);
    const attrPattern = /\s+([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gy;
    let at = 0;
    while (at < attrText.length && attrText.slice(at).trim()) {
      attrPattern.lastIndex = at;
      const a = attrPattern.exec(attrText);
      if (!a || Object.hasOwn(attrs, a[1])) throw new Error('Malformed OPDS attribute');
      const value = decode(a[2] ?? a[3]);
      attrs[a[1]] = value;
      if (a[1] === 'xmlns') ns[''] = value;
      else if (a[1].startsWith('xmlns:')) ns[a[1].slice(6)] = value;
      at = attrPattern.lastIndex;
    }
    const parts = qname.split(':');
    if (parts.length > 2) throw new Error('Malformed OPDS element name');
    const prefix = parts.length === 2 ? parts[0] : '';
    const n = { qname, name: parts.at(-1), uri: ns[prefix] ?? '', ns, attrs, children: [] };
    parent.children.push(n);
    if (!closed) stack.push(n);
  }
  if (stack.length !== 1) throw new Error('Malformed OPDS XML');
  const roots = root.children.filter(x => typeof x !== 'string');
  if (roots.length !== 1 || roots[0].name !== 'feed' || roots[0].uri !== ATOM)
    throw new Error('Expected an Atom OPDS feed, not an HTML page or other response');
  return roots[0];
}

function children(node, name, uri) {
  return node.children.filter(x => typeof x !== 'string' && x.name === name && (uri === undefined || x.uri === uri));
}
function content(node) {
  return node?.children.map(x => typeof x === 'string' ? x : content(x)).join('') ?? '';
}
function field(node, name, uri) {
  return content(children(node, name, uri)[0]).trim();
}
function base(config) {
  const b = new URL(config.baseUrl);
  if (!['https:', 'http:'].includes(b.protocol) || b.username || b.password || b.search || b.hash)
    throw new Error('Base URL must be a plain HTTP(S) URL');
  return b;
}
function withinOrigin(href, context, origin) {
  if (typeof href !== 'string' || !href.trim()) return null;
  try {
    const u = new URL(href, context);
    if (u.origin !== origin || u.username || u.password || u.hash) return null;
    return u.href;
  } catch { return null; }
}
function queryUrl(config, text) {
  const b = base(config);
  const path = config.settings?.searchPath || '/opds/search';
  const u = new URL(path, b);
  if (u.origin !== b.origin || u.username || u.password || u.hash)
    throw new Error('Search path must stay on the configured origin');
  const param = config.settings?.queryParameter || 'searchTerm';
  if (!/^[\w.-]{1,64}$/.test(param)) throw new Error('Invalid search parameter');
  u.searchParams.set(param, text);
  if (config.settings?.flibustaStyle !== false) {
    u.searchParams.set('searchType', 'books');
    u.searchParams.set('pageNumber', '0');
  }
  return u.href;
}
async function fetchFeed(url, host) {
  let res;
  try {
    res = await host.fetch(url, { headers: { Accept: 'application/atom+xml, application/xml;q=0.9' }, redirect: 'manual' });
  } catch (e) {
    if (e?.name === 'AbortError' || e?.name === 'TimeoutError') throw host.fail('timeout', 'OPDS request timed out');
    throw host.fail('unreachable', 'OPDS catalog could not be reached');
  }
  if (res.status === 401 || res.status === 403) throw host.fail('unauthorized', 'OPDS catalog refused access');
  if (res.status === 429) throw host.fail('throttled', 'OPDS catalog rate limit');
  if (res.status >= 300 && res.status < 400) throw host.fail('error', 'OPDS redirect: configure the final catalog URL');
  if (!res.ok) throw host.fail('error', 'OPDS catalog returned HTTP ' + res.status);
  try { return parseAtom(await res.text()); }
  catch (e) { throw host.fail('error', e.message); }
}

function candidates(feed, url, origin) {
  const items = [];
  for (const entry of children(feed, 'entry', ATOM)) {
    const id = field(entry, 'id', ATOM);
    const title = field(entry, 'title', ATOM);
    if (!id || !title) continue;
    const author = children(entry, 'author', ATOM).map(a => field(a, 'name', ATOM)).filter(Boolean).join(', ');
    const language = field(entry, 'language', 'http://purl.org/dc/terms/') || field(entry, 'language', 'http://purl.org/dc/elements/1.1/');
    const links = children(entry, 'link', ATOM).map(n => n.attrs);
    const alternate = links.find(l => l.rel === 'alternate' && l.href);
    const infoUrl = alternate ? withinOrigin(alternate.href, url, origin) : null;
    const cover = links.find(l => ['http://opds-spec.org/image/thumbnail', 'http://opds-spec.org/image'].includes(l.rel) && l.href);
    const coverUrl = cover ? withinOrigin(cover.href, url, origin) : null;
    for (const link of links) {
      // Only explicit acquisition links; do not treat samples, borrow, or purchase links as files.
      if (![ACQ, ACQ + '/open-access'].includes(link.rel) || !link.href) continue;
      const mime = (link.type || '').split(';')[0].trim().toLowerCase();
      const format = FORMATS.get(mime);
      const downloadUrl = format && withinOrigin(link.href, url, origin);
      if (!downloadUrl) continue;
      const size = Number(link.length);
      const sizeBytes = Number.isSafeInteger(size) && size > 0 ? size : null;
      items.push({
        guid: JSON.stringify([id, format, downloadUrl]), title: title + ' [' + format.toUpperCase() + ']',
        bookTitle: title, downloadUrl, format, sizeBytes, seeders: null, leechers: null,
        primaryFileCount: 1,
        ...(author ? { author } : {}), ...(language ? { language } : {}),
        ...(infoUrl ? { infoUrl } : {}), ...(coverUrl ? { coverUrl } : {}),
      });
    }
  }
  return items;
}

async function search(query, config, host, signal) {
  if (query.mediaKind !== 'ebook') throw host.fail('unsupportedMedium', 'OPDS indexer supports ebooks only');
  if (signal?.aborted) throw host.fail('timeout', 'Search cancelled');
  const text = config.settings?.titleAndAuthor ? host.buildSearchText(query) : (query.title || query.author || '').trim();
  if (!text) return [];
  const limit = Math.max(0, Math.min(MAX_RESULTS, Number.isFinite(query.limit) ? Math.floor(query.limit) : 20));
  const origin = base(config).origin;
  let url = queryUrl(config, text);
  const seenPages = new Set(), seenItems = new Set(), results = [];
  while (url && results.length < limit && seenPages.size < MAX_PAGES && !seenPages.has(url)) {
    if (signal?.aborted) throw host.fail('timeout', 'Search cancelled');
    seenPages.add(url);
    const feed = await fetchFeed(url, host);
    for (const item of candidates(feed, url, origin)) {
      if (seenItems.has(item.guid)) continue;
      seenItems.add(item.guid);
      results.push(item);
      if (results.length >= limit) break;
    }
    const next = children(feed, 'link', ATOM).find(n => n.attrs.rel === 'next' && n.attrs.href);
    url = next ? withinOrigin(next.attrs.href, url, origin) : null;
  }
  return results;
}

function safeFilename(title, format) {
  let clean = title.replace(/[^\p{L}\p{N}\s._-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
  clean = clean.replace(/^[. ]+|[. ]+$/g, '') || 'book';
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(clean)) clean = 'book-' + clean;
  return clean + '.' + format;
}

export default {
  apiVersion: 1,
  version: '0.1.0',
  type: 'opds-ebook',
  label: 'OPDS ebook catalog',
  requiresCredential: false,
  credentialKind: null,
  mediaKinds: ['ebook'],
  supportsIsbnSearch: false,
  usesCategories: false,
  seedsBack: false,
  baseUrlHint: 'Base URL of an authorized OPDS catalog. Use the final HTTP(S) origin, without credentials.',
  settingsFields: [
    { key: 'searchPath', type: 'string', label: 'Search path', default: '/opds/search' },
    { key: 'queryParameter', type: 'string', label: 'Query parameter', default: 'searchTerm' },
    { key: 'flibustaStyle', type: 'boolean', label: 'Flibusta-style book search parameters', default: true },
    { key: 'titleAndAuthor', type: 'boolean', label: 'Search title and author together', default: false },
  ],
  search,
  async test(config, host) {
    try {
      await fetchFeed(queryUrl(config, 'Пушкин'), host);
      return { success: true, indexerName: 'OPDS ebook catalog' };
    } catch (e) { return { success: false, error: e?.message ?? 'OPDS connection failed' }; }
  },
  async resolveFile(release, config, host, signal) {
    if (signal?.aborted) throw host.fail('timeout', 'Download cancelled');
    const b = base(config);
    const url = withinOrigin(release.downloadUrl, b, b.origin);
    if (!url || ![...FORMATS.values()].includes(release.format)) throw host.fail('error', 'Unsupported file or origin');
    const name = release.bookTitle || release.title || 'book';
    return { url, fileName: safeFilename(name, release.format), sizeBytes: release.sizeBytes ?? null, format: release.format };
  },
};
