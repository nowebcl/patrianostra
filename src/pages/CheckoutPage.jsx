import React, { useState, useEffect } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ShieldCheck, CheckCircle2, Truck, ArrowLeft, Download, ShoppingBag, Sparkles, Check, Mail, Loader2, AlertCircle, Tag } from 'lucide-react';
import { useCart } from '../context/CartContext';
import { useStore } from '../context/StoreContext';
import { formatCLP } from '../utils/currency';
import { getThumbUrl } from '../lib/pocketbase';
import { initFlowPayment, checkFlowPaymentStatus, redirectToFlow } from '../services/paymentService';
import { generateOrderPdf } from '../utils/orderReceiptPdf';
import { validateCoupon } from '../utils/coupons';

const CHILE_REGIONS = [
  'Región Metropolitana de Santiago',
  'Región de Valparaíso',
  'Región del Biobío',
  'Región de Antofagasta',
  'Región de Coquimbo',
  'Región de La Araucanía',
  'Región de Los Lagos',
  'Región de Tarapacá',
  'Región de Atacama',
  'Región de O’Higgins',
  'Región del Maule',
  'Región de Los Ríos',
  'Región de Arica y Parinacota',
  'Región de Magallanes'
];

const FlowErrorBanner = ({ title, message, className = '' }) => (
  <div className={`bg-[#C52222]/10 border border-[#C52222]/70 p-4 rounded text-left flex items-start gap-3 ${className}`}>
    <AlertCircle className="w-5 h-5 text-[#C52222] shrink-0 mt-0.5" />
    <div className="text-xs text-neutral-200 leading-relaxed flex-1">
      <strong className="font-condensed uppercase tracking-wider text-white block mb-1">
        {title}
      </strong>
      <span>{message}</span>
    </div>
  </div>
);

export const CheckoutPage = () => {
  const navigate = useNavigate();
  const { createOrder } = useStore();
  const { 
    cart, 
    subtotal, 
    discountAmount, 
    appliedCoupon, 
    couponDiscountPercent,
    applyCoupon,
    removeCoupon,
    freeShippingThreshold,
    hasFreeShipping,
    shippingCost, 
    finalTotal, 
    totalItems,
    clearCart,
    restoreCart,
    lastOrder,
    setLastOrder,
    showToast
  } = useCart();

  const [searchParams, setSearchParams] = useSearchParams();
  const flowStatus = searchParams.get('status');
  const flowToken = searchParams.get('token');

  const [step, setStep] = useState(1); // 1: Shipping, 2: Payment, 3: Success Confirmation
  const [isProcessing, setIsProcessing] = useState(false);
  const [isVerifyingFlow, setIsVerifyingFlow] = useState(Boolean(flowStatus === 'flow_return' && flowToken));
  const [flowErrorMessage, setFlowErrorMessage] = useState(null);
  const [couponInput, setCouponInput] = useState('');

  const [formData, setFormData] = useState({
    email: '',
    firstName: '',
    lastName: '',
    rut: '',
    phone: '',
    address: '',
    region: 'Región Metropolitana de Santiago',
    city: '',
    postalCode: '7500000',
    shippingMethod: 'coordinar',
    paymentMethod: 'flow'
  });

  const loadPendingOrder = () => {
    try {
      return JSON.parse(localStorage.getItem('pending_patria_order') || 'null');
    } catch {
      return null;
    }
  };

  const restoreOrderDraft = (orderDraft) => {
    if (!orderDraft) return;
    if (orderDraft.customer) {
      setFormData(prev => ({
        ...prev,
        ...orderDraft.customer,
        paymentMethod: 'flow'
      }));
    }
    if (Array.isArray(orderDraft.items) && orderDraft.items.length > 0) {
      restoreCart(orderDraft.items, orderDraft.appliedCoupon || null);
    }
  };

  // Efecto para verificar retorno automático o error desde Flow / Webpay
  useEffect(() => {
    if (flowStatus === 'error') {
      const pendingOrder = loadPendingOrder();
      restoreOrderDraft(pendingOrder);
      const errMsg = 'No se recibió confirmación válida desde Webpay / Flow. Si el pago no se completó, puedes reintentarlo aquí.';
      setFlowErrorMessage(errMsg);
      setIsVerifyingFlow(false);
      setStep(pendingOrder?.customer?.email ? 2 : 1);
      showToast(errMsg);
      setSearchParams({}, { replace: true });
      return;
    }

    if (flowStatus === 'flow_return' && flowToken) {
      const confirmedKey = `pn_flow_confirmed_${flowToken}`;
      if (sessionStorage.getItem(confirmedKey) || lastOrder?.paymentDetails?.token === flowToken) {
        setIsVerifyingFlow(false);
        setStep(3);
        setSearchParams({}, { replace: true });
        return;
      }

      let isMounted = true;

      const verifyPayment = async () => {
        setIsVerifyingFlow(true);
        setFlowErrorMessage(null);

        try {
          const result = await checkFlowPaymentStatus(flowToken);
          if (!isMounted) return;

          if (result.isPaid) {
            const serverOrder = result.savedOrder;
            const localDraft = loadPendingOrder();
            const fallbackSubtotal = subtotal || Number(result.flowData?.amount) || finalTotal;
            const fallbackHasFreeShipping = fallbackSubtotal >= freeShippingThreshold;

            const serverHasFullDetails = Boolean(
              serverOrder?.id &&
              Array.isArray(serverOrder?.items) &&
              serverOrder.items.length > 0 &&
              serverOrder?.customer?.firstName
            );

            const baseOrder = serverHasFullDetails
              ? serverOrder
              : (localDraft || serverOrder || {
                  orderNumber: result.flowData?.commerceOrder || `PN-CL-${Math.floor(100000 + Math.random() * 900000)}`,
                  items: [...cart],
                  subtotal: fallbackSubtotal,
                  discountAmount: 0,
                  shippingCost: 0,
                  hasFreeShipping: fallbackHasFreeShipping,
                  finalTotal: Number(result.flowData?.amount) || finalTotal,
                  customer: {
                    ...formData,
                    shippingMethod: fallbackHasFreeShipping ? 'gratis' : 'coordinar',
                    email: result.flowData?.payer || formData.email
                  },
                  date: new Date().toLocaleDateString('es-CL', {
                    year: 'numeric',
                    month: 'long',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit'
                  })
                });

            const confirmedOrder = {
              ...baseOrder,
              ...(serverOrder?.id ? { id: serverOrder.id } : {}),
              orderNumber: serverOrder?.orderNumber || baseOrder.orderNumber || result.flowData?.commerceOrder,
              status: 'En Preparación',
              paymentStatus: 'authorized',
              paymentDetails: {
                ...(baseOrder.paymentDetails || {}),
                ...(serverOrder?.paymentDetails || {}),
                flowOrder: result.flowData?.flowOrder,
                token: flowToken,
                status: 'APROBADO'
              },
              flowOrder: result.flowData?.flowOrder,
              paymentMethod: baseOrder.paymentMethod || 'Flow (Webpay Plus / Tarjetas)',
              _syncedFromServer: serverHasFullDetails
            };

            sessionStorage.setItem(confirmedKey, confirmedOrder.orderNumber);
            const savedFinalOrder = await createOrder(confirmedOrder);
            setLastOrder(savedFinalOrder);
            clearCart();
            localStorage.removeItem('pending_patria_order');

            // DESCARGA AUTOMÁTICA DEL PDF CON LA ORDEN DE COMPRA
            try {
              generateOrderPdf(savedFinalOrder, { autoDownload: true });
            } catch (pdfErr) {
              console.error('Error generando PDF de orden:', pdfErr);
            }

            setStep(3);
            setSearchParams({}, { replace: true });
            showToast('¡Pago exitoso con Flow! Se ha descargado tu orden en PDF.');
          } else {
            const pendingOrder = result.savedOrder || loadPendingOrder();
            restoreOrderDraft(pendingOrder);
            const statusNames = { 1: 'Pendiente de pago', 3: 'Rechazado', 4: 'Anulado' };
            const msg = `El pago en Flow/Webpay quedó como: ${statusNames[result.status] || 'No completado'}. Puedes reintentar.`;
            setFlowErrorMessage(msg);
            showToast(msg);
            setStep(pendingOrder?.customer?.email ? 2 : 1);
            setSearchParams({}, { replace: true });
          }
        } catch (err) {
          console.error('Error verificando pago en Flow:', err);
          const pendingOrder = loadPendingOrder();
          restoreOrderDraft(pendingOrder);
          const detail = err?.message ? ` (${err.message})` : '';
          const errMsg = `No se pudo verificar el estado del pago en Flow${detail}. Si realizaste el pago, contáctanos con tu comprobante.`;
          setFlowErrorMessage(errMsg);
          showToast(errMsg);
          setStep(pendingOrder?.customer?.email ? 2 : 1);
          setSearchParams({}, { replace: true });
        } finally {
          if (isMounted) setIsVerifyingFlow(false);
        }
      };

      verifyPayment();

      return () => {
        isMounted = false;
      };
    }
  }, [flowStatus, flowToken]);

  const handleInputChange = (e) => {
    const { name, value } = e.target;
    setFormData(prev => ({ ...prev, [name]: value }));
  };

  const handleGoToPayment = (e) => {
    e.preventDefault();

    const cleanEmail = (formData.email || '').trim();
    const cleanPhone = (formData.phone || '').trim();

    if (!cleanEmail) {
      showToast('⚠️ El correo electrónico es OBLIGATORIO para enviar tu confirmación');
      return;
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(cleanEmail)) {
      showToast('⚠️ Por favor ingresa un correo electrónico válido (ej: nombre@gmail.com)');
      return;
    }

    if (!cleanPhone) {
      showToast('⚠️ El número de WhatsApp o llamado es OBLIGATORIO para coordinar el despacho');
      return;
    }

    if (cleanPhone.replace(/[^0-9]/g, '').length < 8) {
      showToast('⚠️ Por favor ingresa un número de teléfono/WhatsApp válido (+56 9 ...)');
      return;
    }

    setStep(2);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleConfirmOrder = async (e) => {
    e.preventDefault();
    if (appliedCoupon) {
      const couponCheck = validateCoupon(appliedCoupon);
      if (!couponCheck.valid) {
        removeCoupon();
        showToast(couponCheck.message);
        return;
      }
    }
    setIsProcessing(true);
    setFlowErrorMessage(null);

    const orderNumber = `PN-CL-${Math.floor(100000 + Math.random() * 900000)}`;

    try {
      if (formData.paymentMethod === 'flow' || formData.paymentMethod === 'webpay') {
        const orderDetails = {
          orderNumber,
          status: 'Pendiente',
          paymentStatus: 'pending_flow',
          paymentMethod: 'Flow (Webpay Plus / Tarjetas)',
          appliedCoupon: appliedCoupon || null,
          items: [...cart],
          subtotal,
          discountAmount,
          shippingCost,
          hasFreeShipping,
          finalTotal,
          customer: {
            ...formData,
            shippingMethod: hasFreeShipping ? 'gratis' : 'coordinar'
          },
          date: new Date().toLocaleDateString('es-CL', {
            year: 'numeric',
            month: 'long',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit'
          })
        };

        // Guardar respaldo local del pedido antes de redirigir a Flow
        localStorage.setItem('pending_patria_order', JSON.stringify(orderDetails));

        // Iniciar transacción en Flow a través de nuestro endpoint seguro
        const tx = await initFlowPayment({
          commerceOrder: orderNumber,
          subject: `Orden Patria Nostra ${orderNumber}`,
          amount: finalTotal,
          email: formData.email,
          orderDetails
        });

        if (tx && tx.redirectUrl) {
          showToast('Redirigiendo a pasarela Flow segura...');
          redirectToFlow(tx.redirectUrl);
          return;
        }
      }

      // Otros métodos de pago (Transferencia o tarjeta simulada)
      const orderDetails = {
        orderNumber,
        status: formData.paymentMethod === 'transfer' ? 'Pendiente' : 'En Preparación',
        paymentStatus: formData.paymentMethod === 'transfer' ? 'pending_transfer' : 'authorized',
        paymentMethod: formData.paymentMethod === 'transfer' ? 'Transferencia Bancaria' : 'Tarjeta de Crédito',
        items: [...cart],
        subtotal,
        discountAmount,
        shippingCost,
        hasFreeShipping,
        finalTotal,
        customer: {
          ...formData,
          shippingMethod: hasFreeShipping ? 'gratis' : 'coordinar'
        },
        date: new Date().toLocaleDateString('es-CL', {
          year: 'numeric',
          month: 'long',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit'
        })
      };

      await createOrder(orderDetails);
      setLastOrder(orderDetails);
      clearCart();
      setIsProcessing(false);

      // DESCARGA AUTOMÁTICA DEL PDF
      try {
        generateOrderPdf(orderDetails, { autoDownload: true });
      } catch (pdfErr) {
        console.error('Error generando PDF de orden:', pdfErr);
      }

      setStep(3);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      showToast('¡Pedido confirmado! Se ha descargado tu orden en PDF.');
    } catch (err) {
      console.error('Error procesando pago:', err);
      const errMsg = `Error al conectar con la pasarela: ${err.message || 'Intenta nuevamente'}`;
      setIsProcessing(false);
      setFlowErrorMessage(errMsg);
      showToast(errMsg);
    }
  };

  if (
    cart.length === 0 &&
    step !== 3 &&
    !lastOrder &&
    !isVerifyingFlow &&
    !flowErrorMessage &&
    flowStatus !== 'flow_return' &&
    flowStatus !== 'error'
  ) {
    return (
      <div className="min-h-[70vh] bg-black text-neutral-300 flex flex-col items-center justify-center p-6 text-center">
        <ShoppingBag className="w-16 h-16 text-neutral-700 mb-4" />
        <h2 className="font-condensed text-2xl font-bold uppercase tracking-wider mb-2">TU CARRITO ESTÁ VACÍO</h2>
        <p className="text-xs text-neutral-500 mb-6">Añade prendas de nuestra colección antes de pasar por caja.</p>
        <Link to="/catalogo" className="btn-crimson font-condensed font-bold text-xs uppercase px-8 py-3.5 tracking-widest">
          EXPLORAR CATÁLOGO →
        </Link>
      </div>
    );
  }

  const currentOrder = step === 3 ? lastOrder : null;
  const orderHasFreeShipping = currentOrder
    ? (currentOrder.hasFreeShipping ?? ((Number(currentOrder.subtotal) || 0) >= freeShippingThreshold))
    : false;

  return (
    <div className="min-h-screen bg-black text-[#E5E5E5] pt-6 pb-24">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8">
        
        {/* Checkout Top Bar */}
        <div className="flex items-center justify-between pb-6 mb-8 border-b border-neutral-900">
          <Link to="/" className="flex items-center gap-2 text-neutral-400 hover:text-white text-xs font-condensed tracking-widest uppercase">
            <ArrowLeft className="w-4 h-4" />
            <span>PATRIA NOSTRA • CHILE 🇨🇱</span>
          </Link>
        </div>

        {/* ========================================================================= */}
        {/* STEP 3: ORDER CONFIRMED RECEIPT SCREEN                                    */}
        {/* ========================================================================= */}
        {isVerifyingFlow ? (
          <div className="max-w-xl mx-auto text-center py-16 px-6 bg-[#080808] border border-neutral-900 my-8 hard-box shadow-2xl">
            <Loader2 className="w-12 h-12 text-[#C52222] animate-spin mx-auto mb-4" />
            <span className="text-[#C52222] font-condensed font-bold text-xs tracking-[0.25em] uppercase block mb-1">
              CONEXIÓN CON FLOW EN CURSO
            </span>
            <h2 className="font-condensed text-2xl sm:text-3xl font-extrabold uppercase text-white mb-3">
              CONFIRMANDO TU PAGO CON FLOW...
            </h2>
            <p className="text-xs text-neutral-400 max-w-md mx-auto leading-relaxed">
              Estamos verificando criptográficamente tu transacción con los servidores de Flow. En unos segundos se confirmará tu pedido y se descargará automáticamente tu orden de compra en PDF.
            </p>
          </div>
        ) : step === 3 && currentOrder ? (
          <div className="max-w-3xl mx-auto animate-in fade-in slide-in-from-bottom-4 duration-300">
            
            {/* Success Hero Badge */}
            <div className="bg-[#090909] border border-neutral-800 p-8 sm:p-10 text-center mb-8 hard-box shadow-2xl relative overflow-hidden">
              <div className="w-16 h-16 bg-[#C52222]/10 border border-[#C52222] rounded-full flex items-center justify-center mx-auto mb-5 text-[#C52222]">
                <CheckCircle2 className="w-9 h-9" />
              </div>
              
              <span className="text-[#C52222] font-condensed font-bold text-xs tracking-[0.25em] uppercase block mb-1">
                COMPRA PROCESADA CON ÉXITO • FLOW
              </span>
              <h1 className="font-condensed text-3xl sm:text-4xl font-extrabold uppercase text-white mb-2">
                ¡GRACIAS POR TU COMPRA!
              </h1>
              <p className="text-xs sm:text-sm text-neutral-400 font-mono mb-4">
                Nº de Orden: <strong className="text-white text-base">{currentOrder.orderNumber}</strong>
              </p>
              <p className="text-xs text-neutral-500 max-w-md mx-auto">
                Tu transacción ha sido confirmada. El comprobante y la orden de compra han sido generados exitosamente.
              </p>
            </div>

            {/* Aviso de Descarga Automática de PDF */}
            <div className="bg-[#08120a] border border-emerald-900/80 p-4 mb-8 flex items-center gap-3 text-xs text-emerald-300">
              <Check className="w-5 h-5 text-emerald-400 shrink-0" />
              <div className="leading-relaxed">
                <strong className="text-white font-bold block sm:inline mr-1">¡Comprobante PDF descargado automáticamente!</strong>
                Tu orden de compra oficial se ha guardado en tus descargas con el número de orden y los datos de envío.
              </div>
            </div>

            {/* Coordinación de Despacho */}
            <div className="bg-[#0c0c0c] border border-[#C52222] p-5 mb-8 hard-box shadow-2xl">
              <div className="flex items-center gap-2.5 text-[#C52222] mb-2">
                <Truck className="w-5 h-5 shrink-0" />
                <h3 className="font-condensed font-extrabold text-base tracking-wider uppercase text-white">
                  DESPACHO Y COORDINACIÓN DE ENVÍO
                </h3>
              </div>
              
              <p className="text-xs sm:text-sm text-neutral-300 font-sans leading-relaxed mb-3">
                Todos los pedidos se despachan después de 24/48 horas laborales. Agencia a convenir por el comprador. Para coordinar el envío te enviaremos un correo. También puedes escribirnos a:
              </p>

              <div className="bg-black border border-neutral-800 p-3 rounded flex items-center gap-3">
                <Mail className="w-4 h-4 text-[#C52222] shrink-0" />
                <a 
                  href="mailto:contacto@patrianostradistro.cl" 
                  className="text-sm font-mono font-bold text-white hover:text-[#C52222] transition-colors select-all"
                >
                  contacto@patrianostradistro.cl
                </a>
              </div>
            </div>

            {/* Tracking Progress Timeline */}
            <div className="bg-[#080808] border border-neutral-900 p-6 mb-8">
              <h3 className="font-condensed text-xs font-bold tracking-[0.2em] uppercase text-neutral-300 mb-6">
                ESTADO DEL DESPACHO
              </h3>

              <div className="grid grid-cols-4 gap-2 relative">
                <div className="flex flex-col items-center text-center">
                  <div className="w-8 h-8 rounded-full bg-[#C52222] text-white flex items-center justify-center text-xs font-bold mb-2">✓</div>
                  <span className="text-[11px] font-condensed font-bold text-white uppercase">PAGO WEBPAY</span>
                  <span className="text-[9px] text-neutral-500 mt-0.5">Aprobado</span>
                </div>
                <div className="flex flex-col items-center text-center">
                  <div className="w-8 h-8 rounded-full bg-[#C52222] text-white flex items-center justify-center text-xs font-bold mb-2 animate-pulse">2</div>
                  <span className="text-[11px] font-condensed font-bold text-white uppercase">EN PREPARACIÓN</span>
                  <span className="text-[9px] text-[#C52222] mt-0.5">Bodega Central</span>
                </div>
                <div className="flex flex-col items-center text-center">
                  <div className="w-8 h-8 rounded-full bg-neutral-900 border border-neutral-800 text-neutral-500 flex items-center justify-center text-xs font-bold mb-2">3</div>
                  <span className="text-[11px] font-condensed font-bold text-neutral-500 uppercase">
                    {orderHasFreeShipping ? 'ENVÍO GRATIS' : 'COORDINAR ENVÍO'}
                  </span>
                  <span className="text-[9px] text-neutral-600 mt-0.5">{orderHasFreeShipping ? 'Desbloqueado' : 'Por coordinar'}</span>
                </div>
                <div className="flex flex-col items-center text-center">
                  <div className="w-8 h-8 rounded-full bg-neutral-900 border border-neutral-800 text-neutral-500 flex items-center justify-center text-xs font-bold mb-2">4</div>
                  <span className="text-[11px] font-condensed font-bold text-neutral-500 uppercase">ENTREGADO</span>
                  <span className="text-[9px] text-neutral-600 mt-0.5">Finalizado</span>
                </div>
              </div>
            </div>

            {/* Order Breakdown & Customer Information */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-8">
              
              {/* Shipping Address Summary */}
              <div className="bg-[#080808] border border-neutral-900 p-5 text-xs font-sans space-y-2">
                <h4 className="font-condensed font-bold text-neutral-200 tracking-wider uppercase mb-3 pb-2 border-b border-neutral-900">
                  DATOS DE CONTACTO & ENTREGA 🇨🇱
                </h4>
                <p className="text-white font-medium">{currentOrder.customer.firstName} {currentOrder.customer.lastName}</p>
                <p className="text-neutral-400">RUT: <span className="text-neutral-300 font-mono">{currentOrder.customer.rut}</span></p>
                <p className="text-neutral-400">Correo: <strong className="text-white font-mono">{currentOrder.customer.email}</strong></p>
                <p className="text-neutral-400">WhatsApp / Teléfono: <strong className="text-emerald-400 font-mono">{currentOrder.customer.phone}</strong></p>
                <p className="text-neutral-400 pt-1 border-t border-neutral-900">{currentOrder.customer.address}</p>
                <p className="text-neutral-400">{currentOrder.customer.city}, {currentOrder.customer.region}</p>
              </div>

              {/* Payment Summary */}
              <div className="bg-[#080808] border border-neutral-900 p-5 text-xs font-sans space-y-2">
                <h4 className="font-condensed font-bold text-neutral-200 tracking-wider uppercase mb-3 pb-2 border-b border-neutral-900">
                  DETALLES DEL PAGO
                </h4>
                <p className="text-neutral-400">Método: <strong className="text-white uppercase">{currentOrder.paymentMethod || 'Flow (Webpay Plus)'}</strong></p>
                <p className="text-neutral-400">Fecha: <span className="text-neutral-300">{currentOrder.date}</span></p>
                <p className="text-neutral-400">Subtotal: <span className="text-neutral-300">{formatCLP(currentOrder.subtotal)}</span></p>
                {currentOrder.discountAmount > 0 && (
                  <p className="text-[#C52222]">Descuento: -{formatCLP(currentOrder.discountAmount)}</p>
                )}
                <p className="text-neutral-400">
                  Envío:{' '}
                  {orderHasFreeShipping ? (
                    <strong className="text-emerald-400">GRATIS</strong>
                  ) : (
                    <strong className="text-white">COORDINAR ENVÍO</strong>
                  )}
                </p>
                <p className="text-white text-sm font-bold pt-2 border-t border-neutral-800">
                  Total Pagado: <span className="text-[#C52222] text-base">{formatCLP(currentOrder.finalTotal)}</span>
                </p>
              </div>

            </div>

            {/* Action Buttons */}
            <div className="flex flex-col sm:flex-row gap-4">
              <button
                onClick={() => {
                  generateOrderPdf(currentOrder, { autoDownload: true });
                  showToast('Descargando comprobante en PDF...');
                }}
                className="flex-1 bg-[#141414] hover:bg-neutral-800 text-white border border-[#C52222] py-4 text-xs font-condensed font-bold tracking-widest uppercase transition-colors flex items-center justify-center gap-2 cursor-pointer shadow-lg active:scale-98"
              >
                <Download className="w-4 h-4 text-[#C52222]" />
                <span>VOLVER A DESCARGAR FACTURA / ORDEN EN PDF</span>
              </button>
              <Link
                to="/catalogo"
                className="flex-1 btn-crimson py-4 text-xs font-condensed font-bold tracking-widest uppercase text-center flex items-center justify-center gap-2"
              >
                <span>SEGUIR COMPRANDO</span>
                <span>→</span>
              </Link>
            </div>

          </div>
        ) : cart.length === 0 ? (
          <div className="max-w-xl mx-auto text-center py-12 px-6 bg-[#080808] border border-neutral-900 my-8 hard-box shadow-2xl space-y-5">
            {flowErrorMessage ? (
              <FlowErrorBanner
                title="NO SE PUDO COMPLETAR EL PAGO EN WEBPAY / FLOW"
                message={flowErrorMessage}
              />
            ) : (
              <ShoppingBag className="w-14 h-14 text-neutral-700 mx-auto" />
            )}
            <p className="text-xs text-neutral-400">
              Vuelve al catálogo para seleccionar tus prendas e intentar el pago nuevamente.
            </p>
            <Link to="/catalogo" className="btn-crimson inline-flex items-center justify-center font-condensed font-bold text-xs uppercase px-8 py-3.5 tracking-widest">
              EXPLORAR CATÁLOGO →
            </Link>
          </div>
        ) : (
          /* ========================================================================= */
          /* STEP 1 & 2: MULTI-STEP CHECKOUT FORM                                     */
          /* ========================================================================= */
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-start">
            
            {/* Left: Form Steps */}
            <div className="lg:col-span-7">
              
              {/* Stepper Indicator */}
              <div className="flex items-center gap-3 mb-8 text-xs font-condensed font-bold tracking-widest uppercase">
                <span className={`flex items-center gap-1.5 ${step >= 1 ? 'text-white' : 'text-neutral-600'}`}>
                  <span className="w-5 h-5 rounded-full bg-[#C52222] text-white flex items-center justify-center text-[10px]">1</span>
                  DATOS DE ENVÍO
                </span>
                <span className="text-neutral-700">──</span>
                <span className={`flex items-center gap-1.5 ${step >= 2 ? 'text-white' : 'text-neutral-600'}`}>
                  <span className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] ${step >= 2 ? 'bg-[#C52222] text-white' : 'bg-neutral-900 text-neutral-600'}`}>2</span>
                  PAGO & CONFIRMACIÓN
                </span>
              </div>

              {flowErrorMessage && (
                <FlowErrorBanner
                  title="PROBLEMA CON LA PASARELA DE PAGO (FLOW / WEBPAY)"
                  message={flowErrorMessage}
                  className="mb-6"
                />
              )}

              {/* STEP 1: SHIPPING FORM */}
              {step === 1 && (
                <form onSubmit={handleGoToPayment} className="space-y-6">
                  
                  {/* Contact Info */}
                  <div className="bg-[#080808] border border-neutral-900 p-6 space-y-4">
                    <h3 className="font-condensed text-sm font-bold tracking-wider uppercase text-neutral-200 mb-4 pb-2 border-b border-neutral-900 flex items-center justify-between">
                      <span>1. INFORMACIÓN DE CONTACTO</span>
                      <span className="text-[10px] text-neutral-500 font-sans font-normal">* Campos obligatorios</span>
                    </h3>

                    <div>
                      <label className="text-[11px] font-condensed tracking-wider text-white uppercase block mb-1.5 flex items-center justify-between">
                        <span>CORREO ELECTRÓNICO * <span className="text-neutral-400 font-normal normal-case">(Para confirmación de compra y orden)</span></span>
                        <span className="text-[10px] text-[#C52222] font-sans font-bold tracking-wider">OBLIGATORIO</span>
                      </label>
                      <input 
                        required
                        type="email"
                        name="email"
                        value={formData.email}
                        onChange={handleInputChange}
                        placeholder="tu-correo@ejemplo.cl"
                        className="w-full bg-black border border-neutral-800 text-xs font-sans text-white p-3 focus:outline-none focus:border-[#C52222]"
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="text-[11px] font-condensed tracking-wider text-neutral-400 uppercase block mb-1.5">NOMBRE *</label>
                        <input 
                          required
                          type="text"
                          name="firstName"
                          value={formData.firstName}
                          onChange={handleInputChange}
                          placeholder="Nombre"
                          className="w-full bg-black border border-neutral-800 text-xs font-sans text-white p-3 focus:outline-none focus:border-[#C52222]"
                        />
                      </div>
                      <div>
                        <label className="text-[11px] font-condensed tracking-wider text-neutral-400 uppercase block mb-1.5">APELLIDOS *</label>
                        <input 
                          required
                          type="text"
                          name="lastName"
                          value={formData.lastName}
                          onChange={handleInputChange}
                          placeholder="Apellidos"
                          className="w-full bg-black border border-neutral-800 text-xs font-sans text-white p-3 focus:outline-none focus:border-[#C52222]"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="text-[11px] font-condensed tracking-wider text-neutral-400 uppercase block mb-1.5">RUT / DNI *</label>
                        <input 
                          required
                          type="text"
                          name="rut"
                          value={formData.rut}
                          onChange={handleInputChange}
                          placeholder="12.345.678-9"
                          className="w-full bg-black border border-neutral-800 text-xs font-sans text-white p-3 focus:outline-none focus:border-[#C52222]"
                        />
                      </div>
                      <div>
                        <label className="text-[11px] font-condensed tracking-wider text-white uppercase block mb-1.5 flex items-center justify-between">
                          <span>Nº WHATSAPP O LLAMADO *</span>
                          <span className="text-[10px] text-emerald-400 font-sans font-bold tracking-wider">OBLIGATORIO</span>
                        </label>
                        <input 
                          required
                          type="tel"
                          name="phone"
                          value={formData.phone}
                          onChange={handleInputChange}
                          placeholder="+56 9 1234 5678"
                          className="w-full bg-black border border-neutral-800 text-xs font-sans text-white p-3 focus:outline-none focus:border-[#C52222]"
                        />
                        <span className="text-[10px] text-neutral-400 mt-1 block">
                          Para coordinar la entrega a tu dirección.
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Shipping Address */}
                  <div className="bg-neutral-950/90 border border-neutral-800 p-3.5 mb-4 rounded text-xs text-neutral-300 flex items-start gap-2.5">
                    <Truck className="w-4 h-4 text-[#C52222] shrink-0 mt-0.5" />
                    <span>Todos los pedidos se despachan después de 24/48 horas laborales. Agencia a convenir por el comprador.</span>
                  </div>
                  <div className="bg-[#080808] border border-neutral-900 p-6 space-y-4">
                    <h3 className="font-condensed text-sm font-bold tracking-wider uppercase text-neutral-200 mb-4 pb-2 border-b border-neutral-900">
                      2. DIRECCIÓN DE DESPACHO EN CHILE 🇨🇱
                    </h3>

                    <div>
                      <label className="text-[11px] font-condensed tracking-wider text-neutral-400 uppercase block mb-1.5">REGIÓN *</label>
                      <select
                        name="region"
                        value={formData.region}
                        onChange={handleInputChange}
                        className="w-full bg-black border border-neutral-800 text-xs font-sans text-white p-3 focus:outline-none focus:border-[#C52222] cursor-pointer"
                      >
                        {CHILE_REGIONS.map(reg => (
                          <option key={reg} value={reg}>{reg}</option>
                        ))}
                      </select>
                    </div>

                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="text-[11px] font-condensed tracking-wider text-neutral-400 uppercase block mb-1.5">CIUDAD / COMUNA *</label>
                        <input 
                          required
                          type="text"
                          name="city"
                          value={formData.city}
                          onChange={handleInputChange}
                          placeholder="Ej: Providencia, Concepción..."
                          className="w-full bg-black border border-neutral-800 text-xs font-sans text-white p-3 focus:outline-none focus:border-[#C52222]"
                        />
                      </div>
                      <div>
                        <label className="text-[11px] font-condensed tracking-wider text-neutral-400 uppercase block mb-1.5">CÓDIGO POSTAL</label>
                        <input 
                          type="text"
                          name="postalCode"
                          value={formData.postalCode}
                          onChange={handleInputChange}
                          placeholder="7500000"
                          className="w-full bg-black border border-neutral-800 text-xs font-sans text-white p-3 focus:outline-none focus:border-[#C52222]"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="text-[11px] font-condensed tracking-wider text-neutral-400 uppercase block mb-1.5">DIRECCIÓN (CALLE, NÚMERO, DEPTO/CASA) *</label>
                      <input 
                        required
                        type="text"
                        name="address"
                        value={formData.address}
                        onChange={handleInputChange}
                        placeholder="Av. Libertador 1234, Depto 4B"
                        className="w-full bg-black border border-neutral-800 text-xs font-sans text-white p-3 focus:outline-none focus:border-[#C52222]"
                      />
                    </div>
                  </div>

                  <button 
                    type="submit"
                    className="btn-crimson w-full font-condensed font-bold text-xs tracking-[0.2em] uppercase py-4 cursor-pointer shadow-xl flex items-center justify-center gap-2 active:scale-98"
                  >
                    <span>CONTINUAR AL PAGO</span>
                    <span>→</span>
                  </button>
                </form>
              )}

              {/* STEP 2: PAYMENT METHOD */}
              {step === 2 && (
                <form onSubmit={handleConfirmOrder} className="space-y-6">
                  
                  <div className="bg-[#080808] border border-neutral-900 p-6 space-y-5">
                    <h3 className="font-condensed text-sm font-bold tracking-wider uppercase text-neutral-200 pb-2 border-b border-neutral-900 flex items-center justify-between">
                      <span>MÉTODO DE PAGO</span>
                      <ShieldCheck className="w-4 h-4 text-[#C52222]" />
                    </h3>

                    {/* Pago Seguro con Webpay Plus Exclusivo */}
                    <div className="border border-[#C52222] bg-[#C52222]/10 p-5 rounded space-y-2">
                      <div className="flex items-center gap-2.5 text-white">
                        <ShieldCheck className="w-5 h-5 text-[#C52222] shrink-0" />
                        <span className="font-condensed font-extrabold text-sm tracking-wider uppercase">
                          PAGO SEGURO CON WEBPAY PLUS
                        </span>
                      </div>
                      <p className="text-xs text-neutral-300 leading-relaxed">
                        Paga de manera 100% segura con tus tarjetas de débito (Redcompra), crédito o prepago a través de Webpay Plus.
                      </p>
                    </div>

                    {/* Summary of Shipping Data */}
                    <div className="bg-black border border-neutral-900 p-4 text-xs font-sans flex items-center justify-between">
                      <div className="space-y-0.5">
                        <span className="text-[10px] font-condensed text-neutral-500 uppercase tracking-wider block">
                          {hasFreeShipping ? 'ENVÍO GRATIS A DIRECCIÓN:' : 'COORDINAR ENVÍO A DIRECCIÓN:'}
                        </span>
                        <p className="text-neutral-200 font-medium">{formData.firstName} {formData.lastName} — {formData.address}, {formData.city}</p>
                        <p className="text-neutral-400 font-mono text-[11px]">
                          Email: <span className="text-white">{formData.email}</span> • Tel/WhatsApp: <span className="text-emerald-400">{formData.phone}</span>
                        </p>
                      </div>
                      <button 
                        type="button" 
                        onClick={() => setStep(1)}
                        className="text-[#C52222] font-condensed uppercase font-bold text-xs hover:underline cursor-pointer"
                      >
                        EDITAR
                      </button>
                    </div>

                  </div>

                  {/* Buttons */}
                  <div className="flex gap-4">
                    <button 
                      type="button"
                      onClick={() => setStep(1)}
                      className="px-6 py-4 bg-[#121212] hover:bg-neutral-800 text-neutral-300 text-xs font-condensed uppercase tracking-widest border border-neutral-700 cursor-pointer"
                    >
                      ← VOLVER
                    </button>
                    <button 
                      type="submit"
                      disabled={isProcessing}
                      className="btn-crimson flex-1 font-condensed font-bold text-xs tracking-[0.2em] uppercase py-4 cursor-pointer shadow-xl flex items-center justify-center gap-2 active:scale-98"
                    >
                      {isProcessing ? (
                        <span>CONECTANDO CON WEBPAY PLUS...</span>
                      ) : (
                        <span>PAGAR CON WEBPAY PLUS ({formatCLP(finalTotal)}) →</span>
                      )}
                    </button>
                  </div>

                </form>
              )}

            </div>

            {/* Right: Order Summary Sidebar */}
            <div className="lg:col-span-5 bg-[#080808] border border-neutral-900 p-6 sticky top-24">
              <h3 className="font-condensed text-base font-bold tracking-wider uppercase text-neutral-200 mb-4 pb-2 border-b border-neutral-900 flex items-center justify-between">
                <span>RESUMEN DEL PEDIDO ({totalItems})</span>
                <span className="text-[11px] text-neutral-500 font-sans">IVA Incluido</span>
              </h3>

              {/* Items List */}
              <div className="divide-y divide-neutral-900 max-h-72 overflow-y-auto mb-4">
                {cart.map((item, idx) => (
                  <div key={idx} className="py-3 flex items-center justify-between gap-3 text-xs">
                    <div className="w-14 h-14 bg-black border border-neutral-900 p-1 shrink-0 overflow-hidden">
                      <img 
                        src={getThumbUrl(item.colorImage || item.product?.image, '100x100')} 
                        alt={item.product?.name || 'Prenda'} 
                        onError={(e) => { e.currentTarget.onerror = null; e.currentTarget.src = '/producto.webp'; }}
                        className="w-full h-full object-contain" 
                      />
                    </div>
                    <div className="flex-1 min-w-0">
                      <h4 className="font-condensed font-bold uppercase text-neutral-200 truncate">{item.product.name}</h4>
                      <p className="text-[11px] text-neutral-400 font-sans">
                        Talla: <span className="text-white font-semibold">{item.size}</span>
                        {item.color && (
                          <span> • Color: <span className="text-[#C52222] font-semibold">{item.color}</span></span>
                        )}
                        <span> • Cant: <span className="text-white font-semibold">{item.quantity}</span></span>
                      </p>
                    </div>
                    <span className="font-condensed font-bold text-white">{formatCLP(item.product.price * item.quantity)}</span>
                  </div>
                ))}
              </div>

              {/* Coupon Box */}
              <div className="border-t border-neutral-900 pt-4 mb-4">
                {!appliedCoupon ? (
                  <div className="flex gap-2">
                    <div className="relative flex-1">
                      <Tag className="w-3.5 h-3.5 text-[#C52222] absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={couponInput}
                        onChange={(e) => setCouponInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            if (couponInput.trim()) {
                              const res = applyCoupon(couponInput);
                              if (res.success) setCouponInput('');
                            }
                          }
                        }}
                        placeholder="CÓDIGO DE DESCUENTO"
                        className="w-full bg-black border border-neutral-800 text-xs font-condensed tracking-wider text-white pl-8 pr-3 py-2 uppercase focus:outline-none focus:border-[#C52222]"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        if (couponInput.trim()) {
                          const res = applyCoupon(couponInput);
                          if (res.success) setCouponInput('');
                        }
                      }}
                      className="bg-neutral-900 hover:bg-[#C52222] text-white text-xs font-condensed px-3.5 py-2 uppercase font-bold tracking-wider border border-neutral-700 cursor-pointer transition-colors"
                    >
                      APLICAR
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center justify-between bg-[#110808] border border-[#C52222]/40 px-3 py-2 text-xs">
                    <span className="text-[#C52222] font-condensed font-bold uppercase tracking-wider">
                      CUPÓN ACTIVO: {appliedCoupon} (-{couponDiscountPercent}%)
                    </span>
                    <button
                      type="button"
                      onClick={removeCoupon}
                      className="text-neutral-400 hover:text-white text-sm font-bold px-1 cursor-pointer"
                      title="Quitar cupón"
                    >
                      ×
                    </button>
                  </div>
                )}
              </div>

              {/* Price Calculations */}
              <div className="border-t border-neutral-900 pt-4 space-y-2 text-xs font-condensed tracking-wider uppercase">
                <div className="flex justify-between text-neutral-400">
                  <span>SUBTOTAL</span>
                  <span>{formatCLP(subtotal)}</span>
                </div>
                {discountAmount > 0 && (
                  <div className="flex justify-between text-[#C52222]">
                    <span>DESCUENTO ({couponDiscountPercent}%)</span>
                    <span>-{formatCLP(discountAmount)}</span>
                  </div>
                )}
                <div className="flex justify-between text-neutral-400">
                  <span>ENVÍO</span>
                  {hasFreeShipping ? (
                    <strong className="text-emerald-400">GRATIS</strong>
                  ) : (
                    <span className="text-white font-semibold">COORDINAR ENVÍO</span>
                  )}
                </div>
                <div className="flex justify-between text-base font-bold text-white pt-3 border-t border-neutral-800">
                  <span>TOTAL FINAL</span>
                  <span className="text-[#C52222] text-lg font-bold">{formatCLP(finalTotal)}</span>
                </div>
              </div>

            </div>

          </div>
        )}

      </div>
    </div>
  );
};
