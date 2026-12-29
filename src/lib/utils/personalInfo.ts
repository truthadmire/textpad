// Personal information filter for the Files sidebar (CYBERNEURA-DEV-1720).
// Pure functions so tests/personal-info.test.mts can call them directly.
//
// The patterns are heuristics for finding notes worth reviewing, not a data-loss-prevention
// scanner: they favour catching likely matches (Japanese and common international formats)
// over completeness, and they run only on the user's own device.

export type PersonalInfoKind = 'email' | 'phone' | 'address';

export const PERSONAL_INFO_KINDS: readonly { kind: PersonalInfoKind; label: string }[] = [
  { kind: 'email', label: 'Email' },
  { kind: 'phone', label: 'Phone' },
  { kind: 'address', label: 'Address' },
];

// Matched at each "@" (see hasEmailAddress) instead of scanning the text with one regex:
// an unanchored local-part pattern rescans the rest of the text from every start position,
// which is quadratic on long runs of letters without "@".
const EMAIL_LOCAL_CHAR = /[A-Za-z0-9._%+-]/;
const EMAIL_DOMAIN = /[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,8}\.[A-Za-z]{2,24}(?![A-Za-z0-9-])/y;

// Domestic numbers start with 0 (03-1234-5678, 090 1234 5678, (03)1234-5678, 0120-123-456,
// 09012345678); international ones with + (+81 90-1234-5678, +1 (415) 555-0100).
// Digits and hyphens around the match are excluded so dates, versions and IDs such as
// 2026-12-29 or 1.0.2 do not match. The digit count is checked in hasPhoneNumber.
// Separators are spaces, tabs, dots and hyphens only, so numbers on separate lines are not
// joined into one.
const PHONE =
  /(?<![\d\-+.])(?:\+\d{1,3}[ \t.-]?)?\(?0?\d{1,4}\)?[ \t.-]?\d{1,4}[ \t.-]?\d{3,4}(?![\d-])/g;

const PREFECTURES =
  '北海道|青森県|岩手県|宮城県|秋田県|山形県|福島県|茨城県|栃木県|群馬県|埼玉県|千葉県|東京都|神奈川県|' +
  '新潟県|富山県|石川県|福井県|山梨県|長野県|岐阜県|静岡県|愛知県|三重県|滋賀県|京都府|大阪府|兵庫県|' +
  '奈良県|和歌山県|鳥取県|島根県|岡山県|広島県|山口県|徳島県|香川県|愛媛県|高知県|福岡県|佐賀県|' +
  '長崎県|熊本県|大分県|宮崎県|鹿児島県|沖縄県';

const ADDRESS_PATTERNS = [
  // Prefecture followed by a city, ward, town, village or district: 東京都渋谷区, 大阪府大阪市
  // ("東京都の市民" is excluded by not allowing の right after the prefecture)
  new RegExp(`(?:${PREFECTURES})[ \\t]?(?!の)[^\\s、。,.]{1,10}?[市区町村郡]`),
  // A city, ward or town name followed by a block number: 渋谷区神南1-2-3, 港区六本木6丁目
  /[一-龥ぁ-んァ-ヶ]{1,8}[市区町村][一-龥ぁ-んァ-ヶ]{0,10}\d{1,4}(?:丁目|番地?|-\d)/,
  // Postal code with the postal mark: 〒150-0041
  /〒\s?\d{3}-?\d{4}/,
  // Street address in English: 1600 Amphitheatre Parkway, 221B Baker Street
  /\b\d{1,6}[A-Za-z]?[ \t]{1,3}(?:[A-Z][A-Za-z.'-]{0,30}[ \t]{1,3}){1,4}(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Court|Ct|Way|Parkway|Pkwy|Place|Pl|Square|Sq)\b\.?/,
];

export function hasEmailAddress(text: string): boolean {
  for (let at = text.indexOf('@'); at !== -1; at = text.indexOf('@', at + 1)) {
    if (at === 0 || !EMAIL_LOCAL_CHAR.test(text[at - 1])) continue;
    EMAIL_DOMAIN.lastIndex = at + 1;
    if (EMAIL_DOMAIN.test(text)) return true;
  }
  return false;
}

export function hasPhoneNumber(text: string): boolean {
  for (const match of text.matchAll(PHONE)) {
    const value = match[0];
    const digits = value.replace(/\D/g, '');
    if (value.startsWith('+')) {
      // Country code plus a subscriber number
      if (digits.length >= 8 && digits.length <= 15) return true;
    } else if (/^\(?0/.test(value)) {
      // Japanese domestic numbers have 10 or 11 digits including the leading 0.
      // Require a separator unless it is a mobile/IP/free-dial number (070/080/090/050/0120/0800),
      // so long plain digit runs such as order numbers are less likely to match
      const separated = /[\s.()-]/.test(value);
      if ((digits.length === 10 || digits.length === 11) && (separated || /^0(?:[5789]0|120|800)/.test(digits))) {
        return true;
      }
    }
  }
  return false;
}

export function hasPostalAddress(text: string): boolean {
  return ADDRESS_PATTERNS.some((pattern) => pattern.test(text));
}

const DETECTORS: Record<PersonalInfoKind, (text: string) => boolean> = {
  email: hasEmailAddress,
  phone: hasPhoneNumber,
  address: hasPostalAddress,
};

/// The kinds of personal information found in `text`, limited to `enabled`, in the order of
/// PERSONAL_INFO_KINDS. Full-width digits and symbols (０９０－１２３４－５６７８) are folded
/// with NFKC first.
export function findPersonalInfo(text: string, enabled: readonly PersonalInfoKind[]): PersonalInfoKind[] {
  if (enabled.length === 0) return [];
  const normalized = text.normalize('NFKC');
  return PERSONAL_INFO_KINDS.map(({ kind }) => kind).filter(
    (kind) => enabled.includes(kind) && DETECTORS[kind](normalized),
  );
}

/// Kinds enabled by config.yaml. Unset means on.
export function enabledPersonalInfoKinds(config: {
  personal_info_email?: boolean;
  personal_info_phone?: boolean;
  personal_info_address?: boolean;
}): PersonalInfoKind[] {
  const kinds: PersonalInfoKind[] = [];
  if (config.personal_info_email !== false) kinds.push('email');
  if (config.personal_info_phone !== false) kinds.push('phone');
  if (config.personal_info_address !== false) kinds.push('address');
  return kinds;
}
