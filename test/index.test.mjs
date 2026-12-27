import test from 'node:test';
import assert from 'node:assert/strict';
import plugin from '../index.mjs';

const config = { baseUrl: 'https://catalog.example', settings: {} };
const query = { title: 'Война и мир & ё', author: 'Толстой', mediaKind: 'ebook', limit: 30 };
const feed = entries => `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/terms/">${entries}</feed>`;
const entry = (id, links) => `<entry><id>urn:book:${id}</id><title>Война &amp; мир &#x451;</title><author><name>Лев Толстой</name></author><dc:language>ru</dc:language>${links}</entry>`;
const epub = '<link rel="http://opds-spec.org/acquisition/open-access" type="application/epub+zip" href="/files/1.epub?x=1&amp;y=2" length="12345"/>';
const fb2 = "<link rel='http://opds-spec.org/acquisition' type='application/x-fictionbook+xml' href='/files/1.fb2' />";
const mock = (...responses) => {
  const calls = [];
  return {
    calls,
    buildSearchText: q => q.title + ' ' + q.author,
    fail: (kind, msg) => Object.assign(new Error(msg), { kind }),
    async fetch(url, options) {
      calls.push({url, options});
      assert.ok(responses.length, 'unexpected network call');
      const v = responses.shift();
      if (v instanceof Error) throw v;
      return typeof v === 'string' ? new Response(v) : v;
    },
  };
};
const signal = () => new AbortController().signal;
test('exports API v1 and source metadata', () => {
  assert.equal(plugin.apiVersion, 1);
  assert.equal(plugin.requiresCredential, false);
  assert.deepEqual(plugin.mediaKinds, ['ebook']);
});
test('Cyrillic and entities, two formats, non-acquisition links omitted', async () => {
  const h = mock(feed(entry(1, epub + fb2 +
    '<link rel="http://opds-spec.org/acquisition/sample" type="application/epub+zip" href="/sample"/>' +
    '<link rel="http://opds-spec.org/acquisition" type="application/zip" href="/zip"/>' +
    '<link rel="alternate" href="/book/1"/>' +
    '<link rel="http://opds-spec.org/image/thumbnail" href="/cover/1"/>')));
  const result = await plugin.search(query, config, h, signal());
  assert.equal(result.length, 2);
  assert.equal(result[0].bookTitle, 'Война & мир ё');
  assert.equal(result[0].author, 'Лев Толстой');
  assert.equal(result[0].language, 'ru');
  assert.equal(result[0].sizeBytes, 12345);
  assert.equal(result[0].seeders, null);
  assert.equal(result[0].downloadUrl, 'https://catalog.example/files/1.epub?x=1&y=2');
  assert.equal(result[0].coverUrl, 'https://catalog.example/cover/1');
  assert.equal(result[1].sizeBytes, null);
  const u = new URL(h.calls[0].url);
  assert.equal(u.pathname, '/opds/search');
  assert.equal(u.searchParams.get('searchTerm'), query.title);
  assert.equal(u.searchParams.get('searchType'), 'books');
  assert.equal(h.calls[0].options.redirect, 'manual');
  const file = await plugin.resolveFile(result[0], config, h, signal());
  assert.equal(file.url, result[0].downloadUrl);
  assert.equal(file.format, 'epub');
  assert.equal(file.fileName, 'Война мир ё.epub');
  assert.equal(h.calls.length, 1);
});
test('follows same-origin next links only, deduplicates items, obeys limit', async () => {
  const next = '<link rel="next" href="?pageNumber=1"/>';
  const h = mock(feed(entry(1, epub) + next), feed(entry(1, epub) + entry(2, fb2)));
  const result = await plugin.search({...query, limit: 2}, config, h, signal());
  assert.equal(result.length, 2);
  assert.equal(h.calls.length, 2);
  assert.equal(new URL(h.calls[1].url).searchParams.get('pageNumber'), '1');
});
test('rejects non-origin links and navigation entries', async () => {
  const h = mock(feed(entry(1, '<link rel="http://opds-spec.org/acquisition" href="https://elsewhere.example/book.epub" type="application/epub+zip"/>') +
    '<entry><id>urn:nav</id><title>Authors</title><link rel="subsection" href="/authors"/></entry>' +
    '<link rel="next" href="//elsewhere.example/next"/>'));
  assert.deepEqual(await plugin.search(query, config, h, signal()), []);
  assert.equal(h.calls.length, 1);
  await assert.rejects(plugin.resolveFile({format: 'epub', downloadUrl: 'file:///etc/passwd'}, config, h, signal()));
  await assert.rejects(plugin.resolveFile({format: 'epub'}, config, h, signal()));
});
test('alternate OPDS query configuration and prefixed XML', async () => {
  const h = mock('<a:feed xmlns:a="http://www.w3.org/2005/Atom"><a:entry><a:id>abc</a:id><a:title><![CDATA[Тест & книга]]></a:title><a:link rel="http://opds-spec.org/acquisition" href="/a.pdf" type="application/pdf"/></a:entry></a:feed>');
  const c = {...config, settings: {searchPath: '/search?mode=all', queryParameter: 'q', flibustaStyle: false, titleAndAuthor: true}};
  const r = await plugin.search(query, c, h, signal());
  assert.equal(r[0].bookTitle, 'Тест & книга');
  const u = new URL(h.calls[0].url);
  assert.equal(u.searchParams.get('q'), query.title + ' ' + query.author);
  assert.equal(u.searchParams.get('mode'), 'all');
  assert.equal(u.searchParams.has('searchType'), false);
});
test('HTTP errors distinguish unavailable, refusal, throttling and empty feed', async () => {
  for (const [status, kind] of [[401,'unauthorized'], [403,'unauthorized'], [429,'throttled'], [302,'error'], [500,'error']]) {
    const h = mock(new Response(null, {status}));
    await assert.rejects(plugin.search(query, config, h, signal()), {kind});
  }
  await assert.rejects(plugin.search(query, config, mock(new Error('connect')), signal()), {kind:'unreachable'});
  assert.deepEqual(await plugin.search(query, config, mock(feed('')), signal()), []);
});
test('does not process DTD or masquerading HTML and rejects malformed XML', async () => {
  for (const xml of ['<html><body>retry</body></html>', '<!DOCTYPE feed SYSTEM "https://example.com/a">' + feed(''), feed('<entry></feed>')]) {
    const h = mock(xml);
    assert.equal((await plugin.test(config, h)).success, false);
  }
  assert.equal((await plugin.test(config, mock(feed('')))).success, true);
});
test('no requests for cancelled, zero-limit or unsupported medium', async () => {
  const h = mock();
  const controller = new AbortController(); controller.abort();
  await assert.rejects(plugin.search(query, config, h, controller.signal), {kind:'timeout'});
  await assert.rejects(plugin.search({...query, mediaKind:'audiobook'}, config, h, signal()), {kind:'unsupportedMedium'});
  assert.deepEqual(await plugin.search({...query, limit:0}, config, h, signal()), []);
  assert.equal(h.calls.length, 0);
});
test('rejects configured cross-origin search and duplicate next loops', async () => {
  const h = mock();
  await assert.rejects(plugin.search(query, {...config, settings: {searchPath: 'https://other.example/search'}}, h, signal()));
  assert.equal(h.calls.length, 0);
  const repeat = mock(feed('<link rel="next" href="/opds/search?searchTerm=%D0%92%D0%BE%D0%B9%D0%BD%D0%B0+%D0%B8+%D0%BC%D0%B8%D1%80+%26+%D1%91&amp;searchType=books&amp;pageNumber=0"/>'));
  assert.deepEqual(await plugin.search(query, config, repeat, signal()), []);
  assert.equal(repeat.calls.length, 1);
});
