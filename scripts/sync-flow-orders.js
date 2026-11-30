import fs from 'node:fs';
import path from 'node:path';
import {
  findPocketBaseOrderByNumber,
  formatOrderDateCL,
  getFlowConfig,
  signFlowParams,
  upsertPocketBaseOrder
} from '../server/flowService.js';

function loadDotEnv() {
  const envPath = path.resolve(process.cwd(), '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim();
    if (key && !(key in process.env)) {
      process.env[key] = val;
    }
  }
}

async function fetchFlowDayPayments(apiUrl, apiKey, secretKey, dateStr) {
  const results = [];
  let start = 0;
  const limit = 50;

  while (true) {
    const params = { apiKey, date: dateStr, start, limit };
    const s = signFlowParams(params, secretKey);
    const query = new URLSearchParams({ ...params, s }).toString();
    const res = await fetch(`${apiUrl}/payment/getPayments?${query}`);
    if (!res.ok) break;
    const json = await res.json();
    const items = Array.isArray(json.data) ? json.data : [];
    results.push(...items);
    if (!json.hasMore || items.length === 0) break;
    start += limit;
  }

  return results;
}

async function fetchFlowOrderDetail(apiUrl, apiKey, secretKey, flowOrder) {
  const params = { apiKey, flowOrder };
  const s = signFlowParams(params, secretKey);
  const query = new URLSearchParams({ ...params, s }).toString();
  const res = await fetch(`${apiUrl}/payment/getStatusByFlowOrder?${query}`);
  if (!res.ok) return null;
  return await res.json();
}

async function main() {
  loadDotEnv();
  const args = process.argv.slice(2);
  const daysArg = args.find(a => a.startsWith('--days='));
  const days = daysArg ? Math.max(1, parseInt(daysArg.split('=')[1], 10) || 30) : 30;
  const includeTests = args.includes('--include-tests');
  const minAmount = includeTests ? 350 : 1000;

  const { apiKey, secretKey, apiUrl } = getFlowConfig();

  let synced = 0;
  let skippedExisting = 0;
  let skippedTests = 0;

  for (let offset = 0; offset < days; offset++) {
    const d = new Date(Date.now() - offset * 24 * 60 * 60 * 1000);
    const dateStr = d.toISOString().slice(0, 10);
    const payments = await fetchFlowDayPayments(apiUrl, apiKey, secretKey, dateStr);

    for (const p of payments) {
      if (p.status !== 2) continue;
      const amount = Number(p.amount) || 0;
      if (amount < minAmount) {
        skippedTests++;
        continue;
      }

      const existing = await findPocketBaseOrderByNumber(p.commerceOrder);
      if (existing && existing.paymentStatus === 'authorized') {
        skippedExisting++;
        continue;
      }

      const detail = await fetchFlowOrderDetail(apiUrl, apiKey, secretKey, p.flowOrder);
      const media = detail?.paymentData?.media || p.paymentData?.media || 'Flow';
      const paidDate = detail?.paymentData?.date || p.paymentData?.date || p.requestDate;
      const payerEmail = detail?.payer || '';

      const saved = await upsertPocketBaseOrder({
        ...(existing || {}),
        orderNumber: p.commerceOrder,
        status: existing?.status && ['Enviado', 'Entregado'].includes(existing.status)
          ? existing.status
          : 'En Preparación',
        paymentStatus: 'authorized',
        paymentMethod: `Flow (${media})`,
        date: existing?.date || formatOrderDateCL(paidDate),
        subtotal: existing?.subtotal || amount,
        discountAmount: existing?.discountAmount || 0,
        shippingCost: existing?.shippingCost || 0,
        finalTotal: existing?.finalTotal || amount,
        customer: {
          ...(existing?.customer || {}),
          email: existing?.customer?.email || payerEmail,
          paymentMethod: `Flow (${media})`
        },
        paymentDetails: {
          ...(existing?.paymentDetails || {}),
          flowOrder: p.flowOrder,
          status: 'APROBADO',
          media,
          paidAt: paidDate,
          recoveredFromFlow: true
        }
      });

      if (saved?.alreadyExisted) {
        skippedExisting++;
      } else if (saved?.id) {
        synced++;
        console.log(`Synced Flow order ${p.commerceOrder} ($${amount} via ${media}) -> PB ID ${saved.id}`);
      }
    }
  }

  console.log(`Done. Synced: ${synced}, Already in PB: ${skippedExisting}, Skipped <$${minAmount}: ${skippedTests}`);
}

main().catch(err => {
  console.error('Sync failed:', err);
  process.exit(1);
});
