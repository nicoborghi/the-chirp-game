import test from 'node:test';
import assert from 'node:assert/strict';
import { strings } from '../i18n.mjs';

test('every language translates the same keys and placeholders', () => {
  const keys = Object.keys(strings.it).sort();
  for (const [language, table] of Object.entries(strings)) {
    assert.deepEqual(Object.keys(table).sort(), keys, language);
    for (const key of keys) {
      assert.ok(table[key].trim(), language + '.' + key);
      assert.deepEqual(table[key].match(/\{\w+\}/g)?.sort(), strings.it[key].match(/\{\w+\}/g)?.sort(), language + '.' + key);
    }
  }
});
