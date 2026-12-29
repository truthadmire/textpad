import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPatch,
  initialValues,
  isEmptyPatch,
  isOverridden,
  validate,
  validateCommand,
  type LocalSettings,
} from '../src/lib/utils/settingsForm.ts';

const local = (over: Partial<LocalSettings> = {}): LocalSettings => ({
  llm_provider: null,
  auto_completion_enabled: null,
  show_invisibles: null,
  old_file_days: null,
  personal_info_email: null,
  personal_info_phone: null,
  personal_info_address: null,
  config_override_command: null,
  config_override_command_present: false,
  secrets_set: [],
  invalid: [],
  ...over,
});

test('an untouched form saves nothing', () => {
  const initial = initialValues(local({ llm_provider: 'gemini', show_invisibles: false, secrets_set: ['anthropic_api_key'] }));
  assert.ok(isEmptyPatch(buildPatch(structuredClone(initial), initial, [])));
});

test('changed fields become set, emptied fields become unset', () => {
  const initial = initialValues(local({ llm_provider: 'gemini', show_invisibles: false }));
  const values = structuredClone(initial);
  values.llmProvider = '';
  values.showInvisibles = '';
  values.autoCompletion = 'false';
  values.overrideCommand = ' op read "op://a/b/c" ';
  assert.deepEqual(buildPatch(values, initial, []), {
    llm_provider: { op: 'unset' },
    config_override_command: { op: 'set', value: 'op read "op://a/b/c"' },
    auto_completion_enabled: { op: 'set', value: false },
    show_invisibles: { op: 'unset' },
  });
});

test('secrets are only sent when typed or removed, and never when overridden', () => {
  const initial = initialValues(local({ secrets_set: ['openai_api_key'] }));
  assert.equal(initial.secretMode.openai_api_key, 'direct');
  assert.equal(initial.secretMode.anthropic_api_key, 'op');
  const values = structuredClone(initial);
  values.secretInput.openai_api_key = ' sk-2 ';
  values.secretInput.anthropic_api_key = 'typed-in-op-mode';
  values.removeSecret.d_ytyng_api_token = true;
  values.llmProvider = 'gemini';
  assert.deepEqual(buildPatch(values, initial, []), {
    llm_provider: { op: 'set', value: 'gemini' },
    openai_api_key: { op: 'set', value: 'sk-2' },
    d_ytyng_api_token: { op: 'unset' },
  });
  assert.deepEqual(buildPatch(values, initial, ['openai_api_key', 'd_ytyng_api_token', 'llm_provider']), {});
});

test('validation only judges changed fields', () => {
  assert.ok(validateCommand('op read "x'));
  assert.equal(validateCommand("op read 'x'"), null);
  const initial = initialValues(local({ config_override_command: 'op read "broken' }));
  assert.deepEqual(validate(structuredClone(initial), initial, []), {});
  const values = structuredClone(initial);
  values.secretMode.openai_api_key = 'direct';
  values.secretInput.openai_api_key = 'sk 1';
  assert.deepEqual(Object.keys(validate(values, initial, [])), ['openai_api_key']);
  assert.deepEqual(validate(values, initial, ['openai_api_key']), {});
});

test('override paths cover their children only', () => {
  assert.ok(isOverridden(['openai_api_key'], 'openai_api_key'));
  assert.ok(!isOverridden(['openai_api_key'], 'openai_api_key_extra'));
});

test('reset removes a command key that is present but empty or invalid', () => {
  const initial = initialValues(local({ config_override_command: null, config_override_command_present: true }));
  assert.ok(isEmptyPatch(buildPatch(structuredClone(initial), initial, [])));
  const values = structuredClone(initial);
  values.clearOverrideCommand = true;
  assert.deepEqual(buildPatch(values, initial, []), { config_override_command: { op: 'unset' } });
  const absent = initialValues(local());
  const cleared = structuredClone(absent);
  cleared.clearOverrideCommand = true;
  assert.ok(isEmptyPatch(buildPatch(cleared, absent, [])));
});

test('Files sidebar settings: days are validated and sent as a number', () => {
  const initial = initialValues(local({ old_file_days: 45, personal_info_phone: false }));
  assert.equal(initial.oldFileDays, '45');
  assert.equal(initial.personalInfoPhone, 'false');
  const values = structuredClone(initial);
  values.oldFileDays = ' 14 ';
  values.personalInfoPhone = '';
  values.personalInfoAddress = 'false';
  assert.deepEqual(buildPatch(values, initial, []), {
    old_file_days: { op: 'set', value: 14 },
    personal_info_phone: { op: 'unset' },
    personal_info_address: { op: 'set', value: false },
  });
  assert.deepEqual(validate(values, initial, []), {});

  for (const bad of ['0', '-1', '1.5', 'soon', '36501']) {
    values.oldFileDays = bad;
    assert.ok(validate(values, initial, [])['old_file_days'], bad);
    assert.equal(buildPatch(values, initial, []).old_file_days, undefined, bad);
  }
  values.oldFileDays = '';
  assert.deepEqual(buildPatch(values, initial, []).old_file_days, { op: 'unset' });
  // Local-only: still saved even if the override command claims the key
  values.oldFileDays = '7';
  assert.deepEqual(buildPatch(values, initial, ['old_file_days']).old_file_days, { op: 'set', value: 7 });
});
