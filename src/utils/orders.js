/**
 * Helpers compartidos para clasificación y visualización de pedidos en el panel admin
 */

export function getOrderPaymentStatus(order) {
  return order?.paymentStatus || order?.customer?.paymentStatus || '';
}

export function isOrderUnpaidOrCancelled(order) {
  if (!order) return true;
  if (order.status === 'Cancelado') return true;
  const pStatus = getOrderPaymentStatus(order);
  return pStatus === 'pending_flow' || pStatus === 'rejected' || pStatus === 'cancelled';
}

export function isOrderConfirmed(order) {
  return !isOrderUnpaidOrCancelled(order);
}

export function getOrderPaymentMethodLabel(order) {
  return (
    order?.paymentMethod ||
    order?.customer?.paymentMethod ||
    (order?.paymentDetails?.media ? `Flow (${order.paymentDetails.media})` : 'Webpay / Flow')
  );
}
