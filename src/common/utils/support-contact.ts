import { getRuntimeOverride } from './runtime-config';
import { getSupportWhatsapp } from '../../modules/customer/orders/orders.constants';

/** Support contact details safe to show on a pre-login screen (e.g. the suspended-account page). */
export function getSupportContact() {
  const whatsapp = getSupportWhatsapp();
  return {
    email: getRuntimeOverride<string>('support.email') || process.env.SUPPORT_EMAIL || 'support@freshbhoj.com',
    phone: getRuntimeOverride<string>('support.phone') || process.env.SUPPORT_PHONE || whatsapp || null,
    whatsapp: whatsapp || null,
  };
}
