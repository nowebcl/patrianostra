/**
 * Configuración y validación centralizada de cupones de descuento (frontend + servidor).
 * Todas las fechas de vigencia usan horario oficial de Chile (-03:00).
 */

export const COUPONS = {
  PATRIA10: { percent: 10 },
  CHILE10: { percent: 10 },
  DESCUENTO: { percent: 10 },
  PATRIA20: { percent: 20 },
  VIP: { percent: 20 },
  AHTR: {
    percent: 20,
    // Desde el viernes 4 de diciembre de 2026 a las 00:00 hrs hasta el domingo 6 de diciembre a las 23:59:59 hrs (Chile)
    startsAt: Date.parse('2026-12-04T00:00:00-03:00'),
    endsAt: Date.parse('2026-12-07T00:00:00-03:00'),
    scheduleLabel: 'viernes 4 (00:00 hrs) al domingo 6 de diciembre (23:59 hrs)'
  }
};

export function validateCoupon(rawCode, nowMs = Date.now()) {
  const code = String(rawCode || '').trim().toUpperCase();
  if (!code) {
    return { valid: false, code: '', percent: 0, reason: 'empty', message: 'Ingresa un código de descuento' };
  }

  const entry = COUPONS[code];
  if (!entry) {
    return { valid: false, code, percent: 0, reason: 'not_found', message: 'Cupón no válido o expirado' };
  }

  if (typeof entry.startsAt === 'number' && nowMs < entry.startsAt) {
    return {
      valid: false,
      code,
      percent: 0,
      reason: 'not_started',
      message: `El código ${code} estará disponible del ${entry.scheduleLabel}`
    };
  }

  if (typeof entry.endsAt === 'number' && nowMs >= entry.endsAt) {
    return {
      valid: false,
      code,
      percent: 0,
      reason: 'expired',
      message: `El código ${code} expiró (fue válido del ${entry.scheduleLabel})`
    };
  }

  return {
    valid: true,
    code,
    percent: entry.percent,
    entry,
    message: entry.percent === 20
      ? `¡Cupón ${code} del 20% aplicado!`
      : `¡Cupón del ${entry.percent}% aplicado con éxito!`
  };
}
