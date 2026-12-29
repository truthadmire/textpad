import { invoke } from '@tauri-apps/api/core';

// ローカルの config.yaml のうち、フロントエンドで使う項目だけ。
// API キー等の機密は Rust 側だけで扱う。config_override_command は適用されない。
export interface Config {
  auto_completion_enabled?: boolean;
  show_invisibles?: boolean;
  old_file_days?: number;
  personal_info_email?: boolean;
  personal_info_phone?: boolean;
  personal_info_address?: boolean;
}

export async function loadConfig(): Promise<Config> {
  const config = await invoke<Config>('get_frontend_config');
  // Rust 側は未設定を null で返すので、undefined に揃える
  return {
    auto_completion_enabled: config.auto_completion_enabled ?? undefined,
    show_invisibles: config.show_invisibles ?? undefined,
    old_file_days: config.old_file_days ?? undefined,
    personal_info_email: config.personal_info_email ?? undefined,
    personal_info_phone: config.personal_info_phone ?? undefined,
    personal_info_address: config.personal_info_address ?? undefined
  };
}

/// Settings 画面で保存した時に window へ出すイベント。AceEditor が受けて表示設定を読み直す。
export const CONFIG_CHANGED_EVENT = 'textpad-config-changed';
