import { createApp } from './server.js';
import { loadEnvFile } from './config.js';

loadEnvFile();
const server = await createApp();
const { port, host, shopifyToken, enableFulfillment } = server.appConfig;
server.listen(port, host, () => {
  const mode = shopifyToken ? 'Shopify orders' : 'demo orders';
  console.log(`Race E-Moto Dispatch on http://localhost:${port} (${mode})`);
  if (!process.env.SESSION_SECRET) {
    console.warn('SESSION_SECRET is not set. Using the demo secret until you set one.');
  }
  if (enableFulfillment) {
    console.warn('ENABLE_SHOPIFY_FULFILLMENT is true. Fulfilled orders will be written to Shopify.');
  }
});
