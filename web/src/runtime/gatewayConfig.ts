/**
 * Where the M-Pesa gateways are and the keys this static page uses. A static page cannot keep a
 * secret: these are the gateways' PUBLISHABLE demo keys, public by design. They can only create
 * capped payments for the demo merchant and read them. Override at build time with VITE_GATEWAY_URL,
 * VITE_SANDBOX_URL and VITE_GATEWAY_KEY.
 */
const env = import.meta.env as Record<string, string | undefined>;

export const GATEWAY_URL = (
  env.VITE_GATEWAY_URL || 'https://mpesa-gateway.victorwambua004.workers.dev'
).replace(/\/+$/, '');
export const SANDBOX_URL = (
  env.VITE_SANDBOX_URL || 'https://gateway-sbx.victorwambua004.workers.dev'
).replace(/\/+$/, '');
export const GATEWAY_KEY = env.VITE_GATEWAY_KEY || 'pk_sandbox_duka_demo_4f9c2a7e';
