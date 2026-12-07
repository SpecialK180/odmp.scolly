'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', 'extension');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

test('manifest, content and background have the same version', () => {
  const manifest = JSON.parse(read('manifest.json')).version;
  const content = /CONTENT_VERSION\s*=\s*'([^']+)'/.exec(read('content.js'));
  const background = /BACKGROUND_VERSION\s*=\s*'([^']+)'/.exec(read('background.js'));
  assert.ok(content, 'CONTENT_VERSION not found');
  assert.ok(background, 'BACKGROUND_VERSION not found');
  assert.strictEqual(content[1], manifest);
  assert.strictEqual(background[1], manifest);
});
