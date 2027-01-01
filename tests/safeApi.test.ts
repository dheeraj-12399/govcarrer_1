import assert from 'node:assert/strict';
import { looksLikeHtml, safeParseJsonResponse } from '../src/lib/safeApi.ts';

async function runTests() {
  // 1. looksLikeHtml detection
  assert.equal(looksLikeHtml('<html> <head><title>504 Gateway Time-out</title></head></html>'), true);
  assert.equal(looksLikeHtml('  <!DOCTYPE html><html><body>SPA</body></html>'), true);
  assert.equal(looksLikeHtml('{"ok":true,"paths":[]}'), false);
  assert.equal(looksLikeHtml(''), false);

  // 2. HTML 504 Gateway Timeout
  {
    const res = new Response('<html> <head><title>504 Gateway Time-out</title></head><body><h1>504</h1></body></html>', {
      status: 504,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
    const parsed = await safeParseJsonResponse(res);
    assert.equal(parsed.ok, false);
    assert.equal(parsed.isHtml, true);
    assert.equal(parsed.isTimeout, true);
    assert.equal(parsed.code, 'gateway_timeout');
    assert.equal(parsed.error, 'Career discovery is temporarily unavailable. Please try again.');
    assert.equal(parsed.error?.includes('<html'), false);
  }

  // 3. HTML 200 SPA fallback (wrong endpoint or Vite fallback)
  {
    const res = new Response('<!doctype html><html><body><div id="root"></div></body></html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    });
    const parsed = await safeParseJsonResponse(res);
    assert.equal(parsed.ok, false);
    assert.equal(parsed.isHtml, true);
    assert.equal(parsed.isTimeout, false);
    assert.equal(parsed.code, 'unexpected_html_response');
    assert.equal(parsed.error, 'Career discovery is temporarily unavailable. Please try again.');
  }

  // 4. HTML mislabeled with application/json content-type
  {
    const res = new Response('<html><head><title>Error</title></head></html>', {
      status: 502,
      headers: { 'content-type': 'application/json' },
    });
    const parsed = await safeParseJsonResponse(res);
    assert.equal(parsed.ok, false);
    assert.equal(parsed.isHtml, true);
    assert.equal(parsed.isTimeout, true);
    assert.equal(parsed.code, 'gateway_timeout');
  }

  // 5. Empty body (200 and 502)
  {
    const res200 = new Response('', { status: 200, headers: { 'content-type': 'application/json' } });
    const parsed200 = await safeParseJsonResponse(res200);
    assert.equal(parsed200.ok, false);
    assert.equal(parsed200.code, 'empty_response');
    assert.equal(parsed200.isTimeout, false);

    const res504 = new Response('   ', { status: 504, headers: { 'content-type': 'text/plain' } });
    const parsed504 = await safeParseJsonResponse(res504);
    assert.equal(parsed504.ok, false);
    assert.equal(parsed504.code, 'empty_response');
    assert.equal(parsed504.isTimeout, true);
  }

  // 6. Malformed JSON
  {
    const res = new Response('{broken json', {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
    const parsed = await safeParseJsonResponse(res);
    assert.equal(parsed.ok, false);
    assert.equal(parsed.isHtml, false);
    assert.equal(parsed.code, 'invalid_json');
    assert.equal(parsed.error, 'Career discovery is temporarily unavailable. Please try again.');
  }

  // 7. Plain-text unexpected content type
  {
    const res = new Response('Internal Server Error', {
      status: 500,
      headers: { 'content-type': 'text/plain' },
    });
    const parsed = await safeParseJsonResponse(res);
    assert.equal(parsed.ok, false);
    assert.equal(parsed.code, 'unexpected_content_type');
    assert.equal(parsed.error, 'Career discovery is temporarily unavailable. Please try again.');
  }

  // 8. Valid JSON error (400)
  {
    const res = new Response(
      JSON.stringify({ ok: false, code: 'missing_education', error: 'Please select your highest education.' }),
      { status: 400, headers: { 'content-type': 'application/json; charset=utf-8' } }
    );
    const parsed = await safeParseJsonResponse(res);
    assert.equal(parsed.ok, false);
    assert.equal(parsed.status, 400);
    assert.equal(parsed.code, 'missing_education');
    assert.equal(parsed.error, 'Please select your highest education.');
  }

  // 9. Valid JSON success (200)
  {
    const payload = { ok: true, paths: [{ title: 'SSC CGL', sector: 'Central Government' }] };
    const res = new Response(JSON.stringify(payload), {
      status: 200,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
    const parsed = await safeParseJsonResponse<typeof payload>(res);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.status, 200);
    assert.equal(parsed.isHtml, false);
    assert.equal(parsed.error, null);
    assert.deepEqual(parsed.data, payload);
  }

  console.log('ALL safeApi tests passed (9/9)');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
