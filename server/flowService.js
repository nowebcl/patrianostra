import crypto from 'crypto';

// In-memory cache for orders created in this session (fast fallback)
const pendingOrders = new Map();
let cachedPbAuth = { token: '', expiresAt: 0 };

/**
 * Obtiene la URL base de PocketBase desde variables de entorno
 */
export function getPocketBaseUrl() {
  return (
    process.env.VITE_POCKETBASE_URL ||
    process.env.POCKETBASE_URL ||
    'https://patrianostradistropb.noweb.cl'
  ).trim().replace(/\/+$/, '');
}

/**
 * Deriva un ID determinístico válido de PocketBase (15 caracteres [a-z0-9]) desde orderNumber.
 * Esto impide duplicados incluso cuando la colección orders no permite list/update públicos.
 */
export function deriveDeterministicOrderId(orderNumber) {
  const hex = crypto.createHash('sha256').update(String(orderNumber || '')).digest('hex');
  return `pn${hex}`.slice(0, 15);
}

/**
 * Obtiene un token de superusuario/admin de PocketBase si hay credenciales configuradas en el servidor
 */
async function getPocketBaseAuthHeaders() {
  const email = (process.env.POCKETBASE_SUPERUSER_EMAIL || '').trim();
  const password = (process.env.POCKETBASE_SUPERUSER_PASS || '').trim();
  if (!email || !password) return {};

  if (cachedPbAuth.token && cachedPbAuth.expiresAt > Date.now()) {
    return { Authorization: cachedPbAuth.token };
  }

  const pbUrl = getPocketBaseUrl();
  for (const endpoint of ['/api/collections/_superusers/auth-with-password', '/api/admins/auth-with-password']) {
    try {
      const res = await fetch(`${pbUrl}${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identity: email, password })
      });
      if (res.ok) {
        const data = await res.json();
        if (data?.token) {
          cachedPbAuth = { token: data.token, expiresAt: Date.now() + 30 * 60 * 1000 };
          return { Authorization: data.token };
        }
      }
    } catch {
      // Intentar siguiente endpoint
    }
  }
  return {};
}

/**
 * Formatea fecha en español de Chile para consistencia en órdenes
 */
export function formatOrderDateCL(dateInput = new Date()) {
  const dateObj = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(dateObj.getTime())) {
    return String(dateInput || '');
  }
  return dateObj.toLocaleDateString('es-CL', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

/**
 * Normaliza los ítems del pedido para almacenamiento compacto en PocketBase
 */
export function sanitizeOrderItems(items) {
  if (!Array.isArray(items)) return [];
  return items
    .filter(it => it && (it.product || it.name))
    .map(it => ({
      product: {
        id: it.product?.id || it.id || '',
        name: it.product?.name || it.name || 'Prenda Patria Nostra',
        price: Number(it.product?.price ?? it.price) || 0,
        image: it.colorImage || it.product?.image || it.image || '/producto.webp'
      },
      size: it.size || 'Única',
      color: it.color || it.product?.defaultColor || 'Negro',
      colorImage: it.colorImage || it.product?.image || it.image || '/producto.webp',
      quantity: Math.max(1, Math.round(Number(it.quantity) || 1))
    }));
}

function hasCustomerDetails(customer) {
  return Boolean(
    customer &&
    typeof customer === 'object' &&
    (customer.firstName || customer.lastName || customer.address || customer.phone || customer.email)
  );
}

function buildCompactFlowOptional(orderDetails) {
  if (!orderDetails) return null;
  try {
    const c = orderDetails.customer || {};
    const compact = {
      o: orderDetails.orderNumber,
      s: Number(orderDetails.subtotal) || 0,
      d: Number(orderDetails.discountAmount) || 0,
      t: Number(orderDetails.finalTotal) || 0,
      c: {
        fn: (c.firstName || '').slice(0, 40),
        ln: (c.lastName || '').slice(0, 40),
        r: (c.rut || '').slice(0, 20),
        e: (c.email || '').slice(0, 80),
        p: (c.phone || '').slice(0, 25),
        a: (c.address || '').slice(0, 100),
        rg: (c.region || '').slice(0, 50),
        ct: (c.city || '').slice(0, 40),
        pc: (c.postalCode || '').slice(0, 15),
        sm: c.shippingMethod || 'coordinar'
      },
      i: sanitizeOrderItems(orderDetails.items).slice(0, 12).map(it => ({
        id: it.product.id,
        n: (it.product.name || '').slice(0, 50),
        p: it.product.price,
        s: it.size,
        c: it.color,
        q: it.quantity
      }))
    };
    const json = JSON.stringify(compact);
    if (json.length <= 1900) return json;
    // Si supera el límite con ítems, priorizar al menos datos de contacto y dirección
    compact.i = compact.i.map(it => ({ id: it.id, n: it.n.slice(0, 25), p: it.p, s: it.s, q: it.q }));
    const shorter = JSON.stringify(compact);
    return shorter.length <= 1900 ? shorter : null;
  } catch {
    return null;
  }
}

function parseFlowOptionalOrder(optionalRaw, flowData = {}) {
  if (!optionalRaw) return null;
  try {
    const parsed = typeof optionalRaw === 'string' ? JSON.parse(optionalRaw) : optionalRaw;
    if (!parsed || typeof parsed !== 'object' || !parsed.c) return null;
    const c = parsed.c;
    const items = Array.isArray(parsed.i)
      ? parsed.i.map(it => ({
          product: { id: it.id || '', name: it.n || 'Prenda Patria Nostra', price: Number(it.p) || 0, image: '/producto.webp' },
          size: it.s || 'Única',
          color: it.c || 'Negro',
          colorImage: '/producto.webp',
          quantity: Number(it.q) || 1
        }))
      : [];

    return {
      orderNumber: parsed.o || flowData.commerceOrder,
      subtotal: Number(parsed.s) || Number(flowData.amount) || 0,
      discountAmount: Number(parsed.d) || 0,
      shippingCost: 0,
      finalTotal: Number(parsed.t) || Number(flowData.amount) || 0,
      customer: {
        firstName: c.fn || '',
        lastName: c.ln || '',
        rut: c.r || '',
        email: c.e || flowData.payer || '',
        phone: c.p || '',
        address: c.a || '',
        region: c.rg || '',
        city: c.ct || '',
        postalCode: c.pc || '',
        shippingMethod: c.sm || 'coordinar'
      },
      items
    };
  } catch {
    return null;
  }
}

/**
 * Busca un pedido existente en PocketBase por su orderNumber (requiere auth de admin)
 */
export async function findPocketBaseOrderByNumber(orderNumber) {
  if (!orderNumber) return null;
  const authHeaders = await getPocketBaseAuthHeaders();
  if (!authHeaders.Authorization) return null;

  const pbUrl = getPocketBaseUrl();
  const safeNum = String(orderNumber).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const filter = encodeURIComponent(`orderNumber='${safeNum}'`);

  try {
    const res = await fetch(`${pbUrl}/api/collections/orders/records?filter=${filter}&perPage=1`, {
      headers: authHeaders
    });
    if (!res.ok) return null;
    const json = await res.json();
    return Array.isArray(json.items) && json.items.length > 0 ? json.items[0] : null;
  } catch (err) {
    console.warn('Error buscando pedido en PocketBase:', err?.message || err);
    return null;
  }
}

/**
 * Crea o actualiza un pedido en PocketBase de forma idempotente usando ID determinístico
 */
export async function upsertPocketBaseOrder(orderData) {
  if (!orderData?.orderNumber) return null;
  const pbUrl = getPocketBaseUrl();
  const authHeaders = await getPocketBaseAuthHeaders();
  const existing = authHeaders.Authorization ? await findPocketBaseOrderByNumber(orderData.orderNumber) : null;
  const deterministicId = existing?.id || orderData.id || deriveDeterministicOrderId(orderData.orderNumber);

  const incomingItems = sanitizeOrderItems(orderData.items);
  const existingItems = Array.isArray(existing?.items) ? existing.items : [];
  const mergedItems = incomingItems.length > 0 ? incomingItems : existingItems;

  const existingCustomer = existing?.customer && typeof existing.customer === 'object' ? existing.customer : {};
  const incomingCustomer = orderData.customer && typeof orderData.customer === 'object' ? orderData.customer : {};

  const mergedPaymentStatus =
    orderData.paymentStatus ||
    existing?.paymentStatus ||
    existingCustomer.paymentStatus ||
    'pending_flow';

  const mergedPaymentDetails = {
    ...(existing?.paymentDetails && typeof existing.paymentDetails === 'object' ? existing.paymentDetails : {}),
    ...(orderData.paymentDetails && typeof orderData.paymentDetails === 'object' ? orderData.paymentDetails : {})
  };

  const mergedCustomer = {
    ...existingCustomer,
    ...(hasCustomerDetails(incomingCustomer) ? incomingCustomer : {}),
    email: incomingCustomer.email || existingCustomer.email || '',
    paymentMethod:
      orderData.paymentMethod ||
      incomingCustomer.paymentMethod ||
      existingCustomer.paymentMethod ||
      'Flow (Webpay Plus / Tarjetas)',
    paymentStatus: mergedPaymentStatus,
    ...(mergedPaymentDetails.flowOrder ? { flowOrder: mergedPaymentDetails.flowOrder } : {}),
    ...(mergedPaymentDetails.token ? { flowToken: mergedPaymentDetails.token } : {}),
    ...(mergedPaymentDetails.stockDeducted || existingCustomer.stockDeducted ? { stockDeducted: true } : {})
  };

  const payload = {
    ...(existing ? {} : { id: deterministicId }),
    orderNumber: String(orderData.orderNumber),
    status: orderData.status || existing?.status || 'Pendiente',
    date: existing?.date || orderData.date || formatOrderDateCL(),
    customer: mergedCustomer,
    items: mergedItems,
    subtotal: Number(orderData.subtotal ?? existing?.subtotal) || 0,
    discountAmount: Number(orderData.discountAmount ?? existing?.discountAmount) || 0,
    shippingCost: Number(orderData.shippingCost ?? existing?.shippingCost) || 0,
    finalTotal: Number(orderData.finalTotal ?? existing?.finalTotal) || 0,
    trackingNumber: orderData.trackingNumber ?? existing?.trackingNumber ?? '',
    paymentStatus: mergedPaymentStatus,
    paymentDetails: mergedPaymentDetails
  };

  try {
    const endpoint = existing
      ? `${pbUrl}/api/collections/orders/records/${existing.id}`
      : `${pbUrl}/api/collections/orders/records`;
    const method = existing ? 'PATCH' : 'POST';

    const res = await fetch(endpoint, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders
      },
      body: JSON.stringify(payload)
    });

    if (!res.ok) {
      const errText = await res.text();
      // Si el ID determinístico ya existía en PocketBase (creado por webhook o retorno concurrente), es idempotente
      if (!existing && res.status === 400 && errText.includes('validation_not_unique')) {
        return { ...payload, id: deterministicId, alreadyExisted: true };
      }
      console.error(`Error ${method} pedido ${orderData.orderNumber} en PocketBase (${res.status}):`, errText);
      return existing || null;
    }

    return await res.json();
  } catch (err) {
    console.error('Error persistiendo pedido en PocketBase:', err?.message || err);
    return existing || null;
  }
}

/**
 * Descuenta stock en PocketBase exactamente una vez por pedido pagado (cuando hay auth de servidor)
 */
export async function deductPocketBaseStockOnce(orderRecord) {
  if (!orderRecord?.id) return false;
  const authHeaders = await getPocketBaseAuthHeaders();
  if (!authHeaders.Authorization) return false;

  const alreadyDeducted = Boolean(
    orderRecord.paymentDetails?.stockDeducted ||
    orderRecord.customer?.stockDeducted
  );
  if (alreadyDeducted) return false;

  const pbUrl = getPocketBaseUrl();
  const nextPaymentDetails = {
    ...(orderRecord.paymentDetails && typeof orderRecord.paymentDetails === 'object' ? orderRecord.paymentDetails : {}),
    stockDeducted: true
  };
  const nextCustomer = {
    ...(orderRecord.customer && typeof orderRecord.customer === 'object' ? orderRecord.customer : {}),
    stockDeducted: true
  };

  try {
    await fetch(`${pbUrl}/api/collections/orders/records/${orderRecord.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders
      },
      body: JSON.stringify({
        paymentDetails: nextPaymentDetails,
        customer: nextCustomer
      })
    });
  } catch (err) {
    console.warn('No se pudo marcar stockDeducted en pedido:', err?.message || err);
  }

  const items = Array.isArray(orderRecord.items) ? orderRecord.items : [];
  for (const item of items) {
    const productId = item?.product?.id;
    if (!productId || productId.length !== 15) continue;

    const qty = Math.max(1, Math.round(Number(item.quantity) || 1));
    try {
      const prodRes = await fetch(`${pbUrl}/api/collections/products/records/${productId}`, {
        headers: authHeaders
      });
      if (!prodRes.ok) continue;
      const product = await prodRes.json();

      const updateBody = {};
      if (item.size && product.sizeStock && typeof product.sizeStock === 'object') {
        const currentSizeQty = Number(product.sizeStock[item.size]) || 0;
        const nextSizeStock = {
          ...product.sizeStock,
          [item.size]: Math.max(0, currentSizeQty - qty)
        };
        updateBody.sizeStock = nextSizeStock;
        updateBody.stock = Object.values(nextSizeStock).reduce((sum, n) => sum + (Number(n) || 0), 0);
      } else {
        updateBody.stock = Math.max(0, (Number(product.stock) || 0) - qty);
      }

      await fetch(`${pbUrl}/api/collections/products/records/${productId}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders
        },
        body: JSON.stringify(updateBody)
      });
    } catch (err) {
      console.warn(`Error descontando stock de producto ${productId}:`, err?.message || err);
    }
  }

  return true;
}

/**
 * Normaliza y obtiene las credenciales de Flow de manera segura
 */
export function getFlowConfig() {
  const apiKey = (process.env.FLOW_API_KEY || '').trim();
  const secretKey = (process.env.FLOW_SECRET_KEY || '').trim();
  const apiUrl = (process.env.FLOW_API_URL || 'https://www.flow.cl/api').trim().replace(/\/+$/, '');

  if (!apiKey || !secretKey) {
    throw new Error('Configuración de pasarela Flow incompleta: FLOW_API_KEY o FLOW_SECRET_KEY no configuradas en las variables de entorno.');
  }

  return { apiKey, secretKey, apiUrl };
}

/**
 * Parsea de forma segura cuerpos JSON o x-www-form-urlencoded (objetos, strings o streams)
 */
export async function parseFlowRequestBody(req) {
  const parseRawText = (raw) => {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return {};
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {}
    const params = new URLSearchParams(trimmed);
    return Object.fromEntries(params.entries());
  };

  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return req.body;
  }
  if (Buffer.isBuffer(req.body)) {
    return parseRawText(req.body.toString('utf8'));
  }
  if (typeof req.body === 'string') {
    return parseRawText(req.body);
  }

  try {
    const chunks = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return parseRawText(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return {};
  }
}

/**
 * Extrae el origen público (protocolo + host) respetando proxies inversos
 */
export function extractRequestOrigin(req) {
  const rawHost = req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000';
  const host = String(rawHost).split(',')[0].trim();
  const rawProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  const proto = rawProto || (/^(localhost|127\.0\.0\.1)(:|$)/i.test(host) ? 'http' : 'https');
  return `${proto}://${host}`;
}

/**
 * Valida la orden y previene manipulación del monto respecto a los ítems enviados
 */
export function validateFlowOrderPayload({ commerceOrder, amount, orderDetails }) {
  if (!commerceOrder || typeof commerceOrder !== 'string') {
    return { valid: false, error: 'Número de orden de comercio requerido' };
  }

  const numAmount = Number(amount);
  if (!Number.isFinite(numAmount) || numAmount < 350) {
    return { valid: false, error: 'Monto de orden inválido (mínimo $350 CLP)' };
  }

  if (orderDetails && Array.isArray(orderDetails.items) && orderDetails.items.length > 0) {
    const calculatedSubtotal = orderDetails.items.reduce((sum, item) => {
      const itemPrice = Number(item.product?.price || item.price || 0);
      const itemQty = Math.max(1, Math.round(Number(item.quantity) || 1));
      return sum + (itemPrice * itemQty);
    }, 0);

    const discount = Math.max(0, Number(orderDetails.discountAmount || 0));
    const expectedTotal = Math.max(350, calculatedSubtotal - discount);

    if (numAmount < expectedTotal) {
      console.warn(`[SECURITY ALERT] Intento de manipulación de precios detectado. Esperado: $${expectedTotal}, Recibido: $${numAmount}`);
      return {
        valid: false,
        error: 'Inconsistencia de precios detectada en la orden. Por favor vuelve a cargar el carrito.'
      };
    }
  }

  return { valid: true, numAmount };
}

/**
 * Valida y normaliza el correo para cumplir con la validación estricta de dominios de Flow
 */
export function sanitizeFlowEmail(email) {
  if (!email || typeof email !== 'string') return 'cliente@patrianostradistro.cl';
  const clean = email.trim().toLowerCase();
  // Flow rechaza dominios de prueba como ejemplo.cl o test.cl
  if (
    clean.includes('@ejemplo.') ||
    clean.includes('@test.') ||
    clean.includes('@example.') ||
    !clean.includes('@') ||
    clean.length < 5
  ) {
    return 'cliente@patrianostradistro.cl';
  }
  return clean;
}

/**
 * Genera la firma HMAC-SHA256 según especificación oficial de Flow
 * 1. Ordena alfabéticamente los nombres de los parámetros
 * 2. Concatena clave + valor
 * 3. Aplica HMAC-SHA256 con secretKey
 */
export function signFlowParams(params, secretKey) {
  const keys = Object.keys(params).sort();
  const toSign = keys.map(k => `${k}${params[k]}`).join('');
  return crypto.createHmac('sha256', secretKey).update(toSign).digest('hex');
}

/**
 * Inicia una orden de pago en Flow
 */
export async function createFlowPayment({
  commerceOrder,
  subject,
  amount,
  email,
  clientOrigin,
  orderDetails = null
}) {
  const { apiKey, secretKey, apiUrl } = getFlowConfig();

  // El monto mínimo que Flow permite en CLP es 350
  const cleanAmount = Math.max(350, Math.round(Number(amount) || 350));
  const baseUrl = clientOrigin || 'http://localhost:3000';
  const cleanEmail = sanitizeFlowEmail(email);

  const compactOptional = buildCompactFlowOptional(orderDetails);

  const params = {
    apiKey,
    commerceOrder: String(commerceOrder || `PN-${Date.now()}`),
    subject: subject ? String(subject).slice(0, 100) : `Orden ${commerceOrder}`,
    currency: 'CLP',
    amount: cleanAmount,
    email: cleanEmail,
    urlConfirmation: `${baseUrl}/api/flow/confirm`,
    urlReturn: `${baseUrl}/api/flow/return`,
    ...(compactOptional ? { optional: compactOptional } : {})
  };

  const s = signFlowParams(params, secretKey);
  const body = new URLSearchParams({ ...params, s }).toString();

  const response = await fetch(`${apiUrl}/payment/create`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body
  });

  const text = await response.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new Error(`Respuesta inválida de Flow (${response.status}): ${text}`);
  }

  if (!response.ok || !data.token) {
    const errorMsg = data.message || `Error al crear pago en Flow (código ${data.code || response.status})`;
    console.error('❌ Error Flow API:', data);
    throw new Error(errorMsg);
  }

  const orderPayload = orderDetails
    ? {
        ...orderDetails,
        orderNumber: orderDetails.orderNumber || params.commerceOrder,
        status: 'Pendiente',
        paymentStatus: 'pending_flow',
        paymentMethod: orderDetails.paymentMethod || 'Flow (Webpay Plus / Tarjetas)',
        paymentDetails: {
          ...(orderDetails.paymentDetails || {}),
          flowOrder: data.flowOrder,
          token: data.token,
          status: 'PENDIENTE_FLOW'
        }
      }
    : null;

  // Si el servidor tiene credenciales de admin de PocketBase, persistir estado pendiente (y actualizar luego con PATCH).
  // Sin credenciales de admin en servidor, guardamos en caché + Flow optional y creamos el registro en PocketBase al confirmarse el pago (status=2) usando ID determinístico.
  let pbOrder = null;
  if (orderPayload) {
    const serverAuth = await getPocketBaseAuthHeaders();
    if (serverAuth.Authorization) {
      pbOrder = await upsertPocketBaseOrder(orderPayload);
    }
    pendingOrders.set(data.token, {
      ...(pbOrder || orderPayload),
      flowToken: data.token,
      flowOrder: data.flowOrder,
      createdAt: Date.now()
    });
  }

  const separator = String(data.url).includes('?') ? '&' : '?';

  return {
    token: data.token,
    url: data.url,
    flowOrder: data.flowOrder,
    orderId: pbOrder?.id || deriveDeterministicOrderId(params.commerceOrder),
    redirectUrl: `${data.url}${separator}token=${data.token}`
  };
}

/**
 * Consulta el estado de una orden en Flow mediante getStatus y sincroniza PocketBase
 */
export async function getFlowPaymentStatus(token) {
  const { apiKey, secretKey, apiUrl } = getFlowConfig();

  if (!token) {
    throw new Error('Token de Flow no proporcionado');
  }

  const params = {
    apiKey,
    token: String(token)
  };

  const s = signFlowParams(params, secretKey);
  const query = new URLSearchParams({ ...params, s }).toString();

  const response = await fetch(`${apiUrl}/payment/getStatus?${query}`, {
    method: 'GET'
  });

  const text = await response.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new Error(`Respuesta inválida de Flow getStatus (${response.status}): ${text}`);
  }

  if (!response.ok) {
    throw new Error(data.message || `Error consultando estado en Flow (código ${data.code || response.status})`);
  }

  const memoryOrder = pendingOrders.get(token) || null;
  const optionalOrder = parseFlowOptionalOrder(data.optional, data);
  const commerceOrder = data.commerceOrder || memoryOrder?.orderNumber || optionalOrder?.orderNumber || null;
  const existingPbOrder = commerceOrder ? await findPocketBaseOrderByNumber(commerceOrder) : null;
  const baseOrder = existingPbOrder || memoryOrder || optionalOrder;

  let syncedOrder = baseOrder;

  if (data.status === 2 && commerceOrder) {
    const flowAmount = Number(data.amount) || Number(baseOrder?.finalTotal) || 0;
    const mediaLabel = data.paymentData?.media ? `Flow (${data.paymentData.media})` : 'Flow (Webpay Plus / Tarjetas)';

    syncedOrder = await upsertPocketBaseOrder({
      ...(baseOrder || {}),
      orderNumber: commerceOrder,
      status: existingPbOrder?.status && ['Enviado', 'Entregado'].includes(existingPbOrder.status)
        ? existingPbOrder.status
        : 'En Preparación',
      paymentStatus: 'authorized',
      paymentMethod: baseOrder?.paymentMethod || mediaLabel,
      date: baseOrder?.date || formatOrderDateCL(data.paymentData?.date || data.requestDate || new Date()),
      subtotal: Number(baseOrder?.subtotal) || flowAmount,
      discountAmount: Number(baseOrder?.discountAmount) || 0,
      shippingCost: Number(baseOrder?.shippingCost) || 0,
      finalTotal: Number(baseOrder?.finalTotal) || flowAmount,
      customer: {
        ...(baseOrder?.customer || {}),
        email: baseOrder?.customer?.email || data.payer || '',
        paymentMethod: baseOrder?.customer?.paymentMethod || mediaLabel
      },
      paymentDetails: {
        ...(baseOrder?.paymentDetails || {}),
        flowOrder: data.flowOrder,
        token: String(token),
        status: 'APROBADO',
        media: data.paymentData?.media || null,
        paidAt: data.paymentData?.date || null
      }
    });

    if (syncedOrder) {
      await deductPocketBaseStockOnce(syncedOrder);
      pendingOrders.set(token, syncedOrder);
    }
  } else if ((data.status === 3 || data.status === 4) && existingPbOrder && existingPbOrder.paymentStatus !== 'authorized') {
    const nextPaymentStatus = data.status === 3 ? 'rejected' : 'cancelled';
    syncedOrder = await upsertPocketBaseOrder({
      ...existingPbOrder,
      status: 'Cancelado',
      paymentStatus: nextPaymentStatus,
      paymentDetails: {
        ...(existingPbOrder.paymentDetails || {}),
        flowOrder: data.flowOrder,
        token: String(token),
        status: data.status === 3 ? 'RECHAZADO' : 'ANULADO'
      }
    });
  }

  return {
    flowData: data,
    status: data.status, // 1: pendiente, 2: pagada, 3: rechazada, 4: anulada
    isPaid: data.status === 2,
    savedOrder: syncedOrder
  };
}

/**
 * Guarda o actualiza los datos de un pedido asociado a un token
 */
export function savePendingOrder(token, order) {
  pendingOrders.set(token, {
    ...order,
    savedAt: Date.now()
  });
}

/**
 * Obtiene los datos de un pedido asociado a un token
 */
export function getSavedPendingOrder(token) {
  return pendingOrders.get(token) || null;
}
