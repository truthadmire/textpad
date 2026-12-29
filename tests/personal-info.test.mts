import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  enabledPersonalInfoKinds,
  findPersonalInfo,
  hasEmailAddress,
  hasPhoneNumber,
  hasPostalAddress,
} from '../src/lib/utils/personalInfo.ts';

test('email addresses', () => {
  for (const text of ['Contact: taro.yamada+memo@example.co.jp', 'mail me at a_b@sub.example.com.', '連絡先はhanako@example.org です']) {
    assert.equal(hasEmailAddress(text), true, text);
  }
  for (const text of ['@mention in Slack', 'user@localhost', 'git@github', 'price: 3@100', 'a@example.com123']) {
    assert.equal(hasEmailAddress(text), false, text);
  }
});

test('phone numbers', () => {
  for (const text of [
    'TEL 03-1234-5678',
    '携帯 090-1234-5678',
    '09012345678',
    '(03)1234-5678',
    'フリーダイヤル 0120-123-456',
    '0466 12 3456',
    '+81 90-1234-5678',
    'Call +1 (415) 555-0100',
  ]) {
    assert.equal(hasPhoneNumber(text), true, text);
  }
  for (const text of [
    '2026-12-29',
    'version 1.0.2',
    'order 0123456789',
    'id 1234-5678-9012',
    '12:30-13:45',
    'uuid 0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b',
    'total 10,000 yen',
    '03-1234',
    'line 0912\n345\n6789',
  ]) {
    assert.equal(hasPhoneNumber(text), false, text);
  }
});

test('postal addresses', () => {
  for (const text of [
    '東京都渋谷区神南1-2-3',
    '住所: 大阪府大阪市北区',
    '〒150-0041',
    '港区六本木6丁目10',
    '1600 Amphitheatre Parkway, Mountain View',
    '221B Baker Street',
  ]) {
    assert.equal(hasPostalAddress(text), true, text);
  }
  for (const text of ['東京都の天気', '東京都の市民', 'Meeting on Main topics', '大阪で会議', '3 Things To Do']) {
    assert.equal(hasPostalAddress(text), false, text);
  }
});

test('findPersonalInfo respects the enabled kinds and keeps a fixed order', () => {
  const text = '東京都渋谷区 / 090-1234-5678 / a@example.com';
  assert.deepEqual(findPersonalInfo(text, ['address', 'phone', 'email']), ['email', 'phone', 'address']);
  assert.deepEqual(findPersonalInfo(text, ['phone']), ['phone']);
  assert.deepEqual(findPersonalInfo(text, []), []);
  assert.deepEqual(findPersonalInfo('nothing here', ['email', 'phone', 'address']), []);
});

test('enabledPersonalInfoKinds treats unset as on', () => {
  assert.deepEqual(enabledPersonalInfoKinds({}), ['email', 'phone', 'address']);
  assert.deepEqual(
    enabledPersonalInfoKinds({ personal_info_email: true, personal_info_phone: false, personal_info_address: false }),
    ['email'],
  );
});

test('full-width digits are folded before matching', () => {
  assert.deepEqual(findPersonalInfo('電話 ０９０－１２３４－５６７８', ['phone']), ['phone']);
  assert.deepEqual(findPersonalInfo('千代田区丸の内１丁目', ['address']), ['address']);
  assert.deepEqual(findPersonalInfo('ｔａｒｏ＠ｅｘａｍｐｌｅ．ｃｏｍ', ['email']), ['email']);
});

test('email detection stays linear on long text without @', () => {
  const text = 'a'.repeat(200_000) + ' end';
  const started = performance.now();
  assert.equal(hasEmailAddress(text), false);
  assert.equal(hasEmailAddress('x@' + text), false);
  assert.ok(performance.now() - started < 200, 'took too long');
});
