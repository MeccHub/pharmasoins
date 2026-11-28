// Local phone-screen check only. It does not call, text, or open an account.
export function pharmacyPhone(value) {
  const digits = String(value ?? '').replace(/\D/g, '');
  if (digits === '5141111111') return '';
  return /^[2-9]\d{9}$/.test(digits) ? digits : '';
}
