'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {loginPreferences} = require('../pinterest-login');

test('Pinterest tabs use the popup fallback on desktop and regional hosts', () => {
  for (const host of ['pinterest.com', 'www.pinterest.com', 'ca.pinterest.com', 'www.pinterest.ca']) {
    assert.deepEqual(loginPreferences('https://' + host + '/login/'), {disableBlinkFeatures:'FedCm'});
  }
});

test('ordinary tabs, misleading URLs and invalid inputs retain default sign-in', () => {
  for (const url of ['https://accounts.google.com', 'https://notpinterest.com',
    'https://pinterest.com.example.org', 'https://pinterest.ca@example.org',
    'https://example.org/?to=pinterest.com', 'http://pinterest.com', 'invalid']) {
    assert.deepEqual(loginPreferences(url), {});
  }
});
