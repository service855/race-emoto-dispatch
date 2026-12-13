import { createApp } from './server.js';
import { loadEnvFile, shopifyStartupLabel } from './config.js';

loadEnvFile();
const server = await createApp();
const { port, host, enableFulfillment } = server.appConfig;
server.listen(port, host, () => {
  console.log(`Race E-Moto Dispatch on http://localhost:${port} (${shopifyStartupLabel(server.appConfig)})`);
  if (!process.env.SESSION_SECRET) {
    console.warn('SESSION_SECRET is not set. Using the demo secret until you set one.');
  }
  if (enableFulfillment) {
    console.warn('ENABLE_SHOPIFY_FULFILLMENT is true. Fulfilled orders will be written to Shopify.');
  }
});
