/** `+91 98765 43210` / `9876543210` -> `******3210` (last 4 digits only). */
export function maskPhone(phone: string | null | undefined): string {
  if (!phone) return '';
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 5) return '****';
  return `******${digits.slice(-4)}`;
}

const PHONEISH = /(?<![\d])(?:\+?\d[\d\s().-]{8,16}\d)(?![\d])/g;

/** Masks anything that looks like a phone number (10+ digits, optional +, spaces, dashes) inside free text. */
export function maskPhonesInText(text: string | null | undefined): string | null {
  if (text == null) return null;
  return text.replace(PHONEISH, (m) => {
    const digits = m.replace(/\D/g, '');
    return digits.length >= 10 && digits.length <= 15 ? `******${digits.slice(-4)}` : m;
  });
}

/** Deep-copy of any JSON value with every string passed through maskPhonesInText (depth/size bounded). */
export function maskPhonesDeep(value: unknown, depth = 0): unknown {
  if (value == null || depth > 8) return value ?? null;
  if (typeof value === 'string') return maskPhonesInText(value);
  if (Array.isArray(value)) return value.slice(0, 100).map((v) => maskPhonesDeep(v, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      // thoughtSignature is an opaque model blob, not useful to a human and large.
      if (k === 'thoughtSignature') continue;
      out[k] = /^(phone|mobile|contact|whatsapp)/i.test(k) && typeof v === 'string' ? maskPhone(v) : maskPhonesDeep(v, depth + 1);
    }
    return out;
  }
  return value;
}
