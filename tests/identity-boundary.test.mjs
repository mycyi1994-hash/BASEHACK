import assert from 'node:assert/strict';
import test from 'node:test';
import { env } from 'cloudflare:workers';
import { operatorIdentity } from '../lib/engine/api-helpers.ts';

test('public headers cannot impersonate an operator; explicit trusted edges and bearer tokens still work', async () => {
  const request = new Request('https://example.test', {headers: {'oai-authenticated-user-email':'operator@example.test'}});
  try {
    env.OPERATIONS_ALLOW_EMAILS = 'operator@example.test';
    for (const flag of [undefined, 'false', '0']) {
      env.IDENTITY_HEADER_TRUSTED = flag;
      assert.equal(await operatorIdentity(request), null);
    }
    env.IDENTITY_HEADER_TRUSTED = 'true';
    assert.equal(await operatorIdentity(request), 'operator:operator@example.test');
    env.OPERATIONS_ALLOW_EMAILS = '';
    assert.equal(await operatorIdentity(request), null);
    env.IDENTITY_HEADER_TRUSTED = 'false';
    env.OPERATOR_TOKEN = 'test-only-token';
    assert.equal(await operatorIdentity(new Request('https://example.test', {headers:{authorization:'Bearer test-only-token'}})), 'operator:token');
    assert.equal(await operatorIdentity(new Request('https://example.test', {headers:{authorization:'Bearer wrong'}})), null);
  } finally { for(const key of ['OPERATIONS_ALLOW_EMAILS','IDENTITY_HEADER_TRUSTED','OPERATOR_TOKEN']) delete env[key]; }
});
