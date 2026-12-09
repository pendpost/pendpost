#!/usr/bin/env node
// test/linkedin-scope-override.test.mjs - LINKEDIN_SCOPE_OVERRIDE lets the auth
// ceremony request a custom scope list for LinkedIn apps that do not hold the
// Community Management API product (member-only posting). Unset keeps the
// default derivation untouched. Zero-dep node:assert; authScopes takes an
// injected getter, so no filesystem and no network. Importing the engine is
// safe - its CLI entry point is guarded by the main check.
import assert from 'node:assert';
import { authScopes, scopeErrorHint } from '../scripts/linkedin-social.mjs';

let pass = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); console.log(`  ok - ${msg}`); pass += 1; };

// 1) override wins when set (and is trimmed)
const o = authScopes((k) => (k === 'LINKEDIN_SCOPE_OVERRIDE' ? ' w_member_social openid profile ' : null));
ok(o === 'w_member_social openid profile', 'override value is used and trimmed');
ok(!o.includes('w_organization_social'), 'no org scopes requested under a member-only override');

// 2) empty/unset = upstream default (live, non-CMA)
ok(authScopes((k) => (k === 'LINKEDIN_SCOPE_OVERRIDE' ? '' : null)) === 'w_organization_social r_organization_social w_member_social openid profile', 'empty override falls back to default SCOPES');
ok(authScopes(() => null) === 'w_organization_social r_organization_social w_member_social openid profile', 'unset override falls back to default SCOPES');

// 3) CMA mode still honored when the override is unset
const cma = (k) => (k === 'LINKEDIN_SCOPE_OVERRIDE' ? null : (k === 'LINKEDIN_CMA' ? '1' : null));
ok(authScopes(cma).includes('rw_organization_admin'), 'LINKEDIN_CMA=1 still adds the feed scopes when unset override');

// 4) the refused-scope error names the override; other errors stay unchanged
ok(scopeErrorHint('unauthorized_scope_error').includes('LINKEDIN_SCOPE_OVERRIDE'), 'unauthorized_scope_error hint names the override');
ok(scopeErrorHint('user_cancelled_login') === '', 'other errors get no hint');

console.log(`\n${pass} assertions passed.`);
