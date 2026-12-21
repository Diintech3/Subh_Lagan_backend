/**
 * Cashfree Payment Gateway REST Client (v2023-08-01)
 * Supports instant Sandbox -> Live switching strictly via backend .env:
 *   CASHFREE_APP_ID=...
 *   CASHFREE_SECRET_KEY=...
 *   CASHFREE_ENV=sandbox   (change to "production" for live payments)
 */

const getCashfreeConfig = () => {
  const appId = (process.env.CASHFREE_APP_ID || '').trim();
  const secretKey = (process.env.CASHFREE_SECRET_KEY || '').trim();
  const env = (process.env.CASHFREE_ENV || 'sandbox').trim().toLowerCase() === 'production'
    ? 'production'
    : 'sandbox';
  const apiVersion = (process.env.CASHFREE_API_VERSION || '2023-08-01').trim();
  const baseUrl = env === 'production'
    ? 'https://api.cashfree.com/pg'
    : 'https://sandbox.cashfree.com/pg';

  return {
    appId,
    secretKey,
    env,
    apiVersion,
    baseUrl,
    configured: Boolean(appId && secretKey),
  };
};

export const isCashfreeConfigured = () => getCashfreeConfig().configured;
export const getCashfreeMode = () => getCashfreeConfig().env;

const cashfreeHeaders = (cfg) => ({
  'Content-Type': 'application/json',
  'x-client-id': cfg.appId,
  'x-client-secret': cfg.secretKey,
  'x-api-version': cfg.apiVersion,
});

export const createCashfreeOrder = async ({ orderId, amountInr, customer, returnUrl, note }) => {
  const cfg = getCashfreeConfig();
  if (!cfg.configured) {
    const err = new Error('Cashfree credentials are not configured in backend/.env yet.');
    err.statusCode = 503;
    err.code = 'CASHFREE_NOT_CONFIGURED';
    throw err;
  }

  const rawPhone = String(customer.phone || '').replace(/\D/g, '').slice(-10);
  const safePhone = rawPhone.length === 10 ? rawPhone : '9999999999';

  const payload = {
    order_id: orderId,
    order_amount: Number(amountInr.toFixed(2)),
    order_currency: 'INR',
    customer_details: {
      customer_id: String(customer.id),
      customer_name: customer.name || 'Subh Lagan Customer',
      customer_email: customer.email || 'customer@subhlagansarees.com',
      customer_phone: safePhone,
    },
    order_meta: {
      return_url: returnUrl,
    },
    order_note: note || 'Subh Lagan Try-On Credits',
  };

  const res = await fetch(`${cfg.baseUrl}/orders`, {
    method: 'POST',
    headers: cashfreeHeaders(cfg),
    body: JSON.stringify(payload),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.message || `Cashfree order error (${res.status})`);
    err.statusCode = 502;
    throw err;
  }

  return {
    orderId: data.order_id,
    paymentSessionId: data.payment_session_id,
    orderStatus: data.order_status,
    mode: cfg.env,
  };
};

export const fetchCashfreeOrderStatus = async (orderId) => {
  const cfg = getCashfreeConfig();
  if (!cfg.configured) {
    const err = new Error('Cashfree credentials are not configured in backend/.env yet.');
    err.statusCode = 503;
    err.code = 'CASHFREE_NOT_CONFIGURED';
    throw err;
  }

  const res = await fetch(`${cfg.baseUrl}/orders/${encodeURIComponent(orderId)}`, {
    method: 'GET',
    headers: cashfreeHeaders(cfg),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.message || `Cashfree verification error (${res.status})`);
    err.statusCode = 502;
    throw err;
  }

  return {
    orderId: data.order_id,
    orderStatus: data.order_status,
    orderAmount: Number(data.order_amount) || 0,
    orderCurrency: data.order_currency,
    orderNote: data.order_note || '',
    customerId: data.customer_details?.customer_id || '',
    mode: cfg.env,
  };
};
